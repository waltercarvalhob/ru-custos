/*
Substitui os lancamentos do "Controle Financeiro RU" pelos da planilha de pagamentos do RU
(uma aba com as colunas CAMPUS, MES DE REFERENCIA, EMPRESA, No CONTRATO, No PROCESSO CONTRATACAO,
MODALIDADE, No PROCESSO DE PAGAMENTO, RECURSO, NE, VALOR NE, NF e VALOR PAGO; a ordem nao importa).
So mexe nos pagamentos do RU: contratos, previsoes, SIOP e auxilios ficam como estao.

O ano de cada lancamento vem do numero do processo de pagamento (23115.xxxxxx/2026-xx). Valor NF,
glosa e observacao, que esta planilha nao tem, sao mantidos do lancamento atual com o mesmo campus,
mes e NF.

Conferir sem gravar nada:
  node tools/importar_pagamentos_ru.js "C:\caminho\planilha.xlsx" --simular

Substituir (conta ADMIN; antes de apagar, salva ao lado da planilha uma copia do que existe):
  RU_EMAIL=... RU_SENHA=... node tools/importar_pagamentos_ru.js "C:\caminho\planilha.xlsx" --confirmar

Por padrao usa o gateway local. Para o Render, defina RU_AUTH_URL e RU_PAGAMENTOS_URL.
*/
const fs = require('fs');
const path = require('path');
const { lerAbas, numero, texto } = require('./xlsx');

const LOCAL = 'http://localhost:8080/api';
const URL = {
  auth: process.env.RU_AUTH_URL || `${LOCAL}/auth`,
  pagamentos: process.env.RU_PAGAMENTOS_URL || `${LOCAL}/pagamentos`
};

const MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const MESES_NOME = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const semAcento = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const reais = (v) => (v ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const somar = (valores) => valores.reduce((s, v) => s + Math.round((v ?? 0) * 100), 0) / 100;
// Celulas com quebras de linha ("P.M COMERCIO\r\nEMPREENDIMENTOS...") viram uma linha so.
const linha = (v) => texto(v)?.replace(/\s+/g, ' ').trim() || null;
const problemas = [];

function colunas(cabecalho) {
  return Object.fromEntries(Object.entries(cabecalho).map(([col, v]) => [semAcento(v), col]));
}

function coluna(cab, ...nomes) {
  for (const n of nomes) {
    const achada = Object.keys(cab).find((k) => k === semAcento(n)) ?? Object.keys(cab).find((k) => k.startsWith(semAcento(n)));
    if (achada) return cab[achada];
  }
  throw new Error(`coluna não encontrada: ${nomes.join(' / ')}`);
}

function lerPagamentos(abas) {
  const aba = abas.find((a) => [...a.linhas].some(([, l]) => Object.values(l).some((v) => semAcento(v ?? '') === 'valor pago')));
  if (!aba) throw new Error('nenhuma aba com a coluna "VALOR PAGO"');
  const linhas = [...aba.linhas];
  const [nCab, lCab] = linhas.find(([, l]) => Object.values(l).some((v) => semAcento(v ?? '') === 'valor pago'));
  const cab = colunas(lCab);
  const c = {
    campus: coluna(cab, 'campus'), mes: coluna(cab, 'mes de referencia'), empresa: coluna(cab, 'empresa'),
    contrato: coluna(cab, 'no contrato', 'nº contrato'), processoContratacao: coluna(cab, 'no processo contratacao', 'nº processo contratacao'),
    modalidade: coluna(cab, 'modalidade'), processoPagamento: coluna(cab, 'no processo de pagamento', 'nº processo de pagamento'),
    recurso: coluna(cab, 'recurso'), ne: coluna(cab, 'ne'), valorNe: coluna(cab, 'valor ne'), nf: coluna(cab, 'nf'),
    pago: coluna(cab, 'valor pago')
  };

  const lista = [];
  for (const [n, l] of linhas) {
    if (n <= nCab) continue;
    const campus = linha(l[c.campus]);
    if (!campus || semAcento(campus).startsWith('total')) continue;

    // "Junho (15 a 30)" vira mes "Junho" e o periodo vai para a observacao.
    const mesTexto = linha(l[c.mes]) ?? '';
    const indice = MESES.findIndex((m) => semAcento(mesTexto).startsWith(m));
    const periodo = indice >= 0 ? mesTexto.slice(MESES[indice].length).trim() : '';
    if (indice < 0) problemas.push(`linha ${n}: mês "${mesTexto}" não reconhecido`);

    const processoPagamento = linha(l[c.processoPagamento]);
    const ano = +((processoPagamento ?? '').match(/\/(\d{4})-/) || [])[1] || null;
    if (!ano) problemas.push(`linha ${n}: ano não encontrado no processo de pagamento "${processoPagamento}"`);

    const valorPago = numero(l[c.pago]);
    if (valorPago === null) problemas.push(`linha ${n}: valor pago "${texto(l[c.pago])}" não é um número`);

    lista.push({
      linha: n,
      periodo,
      corpo: {
        campus, mesReferencia: indice >= 0 ? MESES_NOME[indice] : mesTexto, ano,
        empresa: linha(l[c.empresa]), numeroContrato: linha(l[c.contrato]),
        numeroProcessoContratacao: linha(l[c.processoContratacao]), modalidade: linha(l[c.modalidade]),
        numeroProcessoPagamento: processoPagamento, recurso: linha(l[c.recurso]),
        ne: linha(l[c.ne])?.replace(/\s+/g, '').toUpperCase() ?? null,
        valorNe: numero(l[c.valorNe]), numeroNf: linha(l[c.nf]),
        valorNf: null, glosa: null, valorPago, observacao: periodo || null
      }
    });
  }
  return lista;
}

// Valor NF, glosa e observacao do lancamento atual com mesmo campus, mes e NF.
function manterDoAtual(novos, atuais) {
  const chave = (p) => [semAcento(p.campus ?? ''), semAcento(p.mesReferencia ?? ''), String(p.numeroNf ?? '').trim()].join('|');
  const porChave = new Map(atuais.map((p) => [chave(p), p]));
  let mantidos = 0;
  for (const { corpo, periodo } of novos) {
    const atual = porChave.get(chave(corpo));
    if (!atual) continue;
    corpo.valorNf = atual.valorNf ?? null;
    corpo.glosa = atual.glosa ?? null;
    const obs = [periodo, atual.observacao].filter(Boolean);
    corpo.observacao = [...new Set(obs)].join(' - ') || null;
    mantidos++;
  }
  return mantidos;
}

let cabecalhos = { 'Content-Type': 'application/json' };

// Repete quando o servico do Render ainda esta acordando (rede ou 502/503/504).
async function chamar(metodo, url, corpo) {
  for (let tentativa = 1; ; tentativa++) {
    let resposta;
    try {
      resposta = await fetch(url, { method: metodo, headers: cabecalhos, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    } catch (erro) {
      if (tentativa < 4) { await new Promise((r) => setTimeout(r, 20000)); continue; }
      throw new Error(`${metodo} ${url}: ${erro.message}`);
    }
    if ([502, 503, 504].includes(resposta.status) && tentativa < 4) { await new Promise((r) => setTimeout(r, 20000)); continue; }
    if (!resposta.ok) throw new Error(`${metodo} ${url}: HTTP ${resposta.status} ${await resposta.text()}`);
    const t = await resposta.text();
    return t ? JSON.parse(t) : null;
  }
}

async function principal() {
  const [caminho, opcao] = process.argv.slice(2);
  if (!caminho || !['--simular', '--confirmar'].includes(opcao)) {
    throw new Error('uso: node tools/importar_pagamentos_ru.js <planilha.xlsx> --simular | --confirmar');
  }
  const pagamentos = lerPagamentos(lerAbas(caminho));

  console.log(`Planilha: ${pagamentos.length} lançamentos, valor pago R$ ${reais(somar(pagamentos.map((p) => p.corpo.valorPago)))}`);
  const porCampus = new Map();
  for (const { corpo } of pagamentos) porCampus.set(corpo.campus, (porCampus.get(corpo.campus) ?? []).concat(corpo.valorPago));
  for (const [campus, valores] of porCampus) console.log(`  ${campus.padEnd(14)} ${String(valores.length).padStart(3)} lançamentos  R$ ${reais(somar(valores)).padStart(14)}`);
  const porMes = new Map();
  for (const { corpo } of pagamentos) porMes.set(`${corpo.mesReferencia}/${corpo.ano}`, (porMes.get(`${corpo.mesReferencia}/${corpo.ano}`) ?? []).concat(corpo.valorPago));
  console.log('Por mês:');
  for (const [mes, valores] of porMes) console.log(`  ${mes.padEnd(16)} R$ ${reais(somar(valores)).padStart(14)}`);
  if (problemas.length) {
    console.log('\nPontos de atenção:');
    problemas.forEach((p) => console.log(`  - ${p}`));
  }
  if (opcao === '--simular') return;
  if (problemas.some((p) => p.includes('não é um número') || p.includes('ano não encontrado'))) {
    throw new Error('corrija os pontos de atenção na planilha antes de atualizar; nada foi alterado');
  }

  const { RU_EMAIL: email, RU_SENHA: senha } = process.env;
  if (!email || !senha) throw new Error('defina RU_EMAIL e RU_SENHA');
  const { token, usuario } = await chamar('POST', `${URL.auth}/login`, { email, senha });
  if (usuario.perfil !== 'ADMIN') throw new Error('a conta precisa ser ADMIN; nada foi alterado');
  cabecalhos = { ...cabecalhos, Authorization: `Bearer ${token}` };

  console.log('\nLendo os pagamentos atuais...');
  const atuais = await chamar('GET', URL.pagamentos);
  const copia = path.join(path.dirname(path.resolve(caminho)), `copia_pagamentos_RU_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(copia, JSON.stringify(atuais, null, 1));
  console.log(`Cópia dos ${atuais.length} lançamentos atuais (R$ ${reais(somar(atuais.map((p) => p.valorPago)))}) salva em ${copia}`);
  console.log(`Valor NF/glosa/observação mantidos em ${manterDoAtual(pagamentos, atuais)} lançamentos`);

  for (const p of atuais) await chamar('DELETE', `${URL.pagamentos}/${p.id}`);
  console.log(`${atuais.length} lançamentos antigos removidos`);
  for (const p of pagamentos) await chamar('POST', URL.pagamentos, p.corpo);
  const gravados = await chamar('GET', URL.pagamentos);
  console.log(`${gravados.length} lançamentos gravados, valor pago R$ ${reais(somar(gravados.map((p) => p.valorPago)))}`);
  console.log('\nAtualização concluída.');
}

principal().catch((erro) => {
  console.error(`\nErro: ${erro.message}`);
  process.exit(1);
});
