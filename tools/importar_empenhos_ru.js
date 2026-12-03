/*
Atualiza o sistema com a planilha de contratos e empenhos do restaurante ("EMPENHOS RESTAURANTE
ATUALIZADOS"): colunas Campus, Empresa, Contrato, Processo de contratacao, Valor contratual, Valor
utilizado, Saldo, Vigencia final, No NE e "Saldo do Empenho dd/mm/aaaa" (a ordem nao importa).
  - Contratos (Resumo Executivo / Inicio): substitui campus, contratos e empenhos dos contratos.
  - Controle Orcamentario RU: grava em cada empenho o saldo da planilha (com a data do cabecalho),
    a destinacao (campus e empresa), o contrato e o processo; quando o valor do empenho ainda nao foi
    informado, usa saldo da planilha + valor ja pago no sistema. Valor ja informado e mantido.
Pagamentos, previsoes, SIOP e auxilios nao sao alterados.

Conferir sem gravar nada:
  node tools/importar_empenhos_ru.js "C:\caminho\planilha.xlsx" --simular

Gravar (conta ADMIN; antes, salva ao lado da planilha uma copia dos dados atuais):
  RU_EMAIL=... RU_SENHA=... node tools/importar_empenhos_ru.js "C:\caminho\planilha.xlsx" --confirmar

Por padrao usa o gateway local. Para o Render, defina RU_AUTH_URL, RU_PAGAMENTOS_URL e RU_CONTRATOS_URL.
*/
const fs = require('fs');
const path = require('path');
const { dataExcel, lerAbas, numero, texto } = require('./xlsx');

const LOCAL = 'http://localhost:8080/api';
const URL = {
  auth: process.env.RU_AUTH_URL || `${LOCAL}/auth`,
  pagamentos: process.env.RU_PAGAMENTOS_URL || `${LOCAL}/pagamentos`,
  contratos: process.env.RU_CONTRATOS_URL || `${LOCAL}/contratos`
};

const semAcento = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const reais = (v) => (v ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const centavos = (v) => Math.round((v ?? 0) * 100);
const somar = (valores) => valores.reduce((s, v) => s + centavos(v), 0) / 100;
const chave = (n) => String(n).replace(/\s+/g, '').toUpperCase();
const problemas = [];

// Vigencia: numero de serie do Excel ou texto com uma ou mais datas ("23/07/2026 a 23/07/2027"):
// vale a ultima data. "(encerrado)" vira o status do contrato.
function vigencia(valor) {
  if (typeof valor === 'number') return { fim: dataExcel(valor).toISOString().slice(0, 10), status: null };
  const t = texto(valor) ?? '';
  const datas = [...t.matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)];
  const ultima = datas[datas.length - 1];
  const status = /encerrad/i.test(t) ? 'ENCERRADO' : ultima ? null : t || null;
  return { fim: ultima ? `${ultima[3]}-${ultima[2]}-${ultima[1]}` : null, status };
}

function ler(abas) {
  for (const aba of abas) {
    const linhas = [...aba.linhas];
    const i = linhas.findIndex(([, l]) => Object.values(l).some((v) => semAcento(v ?? '').startsWith('valor contratual')));
    if (i < 0) continue;
    const cab = Object.fromEntries(Object.entries(linhas[i][1]).map(([col, v]) => [semAcento(v), col]));
    // "Nº NE" e "No NE" sao a mesma coluna; "Saldo" exato vem antes de "Saldo do Empenho".
    const nomes = Object.keys(cab).map((n) => [n.replace(/n[º°o]\s*/g, 'no '), n]);
    const col = (inicio) => {
      const achado = nomes.find(([n]) => n === inicio) ?? nomes.find(([n]) => n.startsWith(inicio));
      if (!achado) throw new Error(`coluna não encontrada: ${inicio}`);
      return cab[achado[1]];
    };
    const c = {
      campus: col('campus'), empresa: col('empresa'), contrato: col('contrato'), processo: col('processo de contratacao'),
      valor: col('valor contratual'), utilizado: col('valor utilizado'), saldo: col('saldo'), vigencia: col('vigencia'),
      ne: col('no ne'), saldoNe: col('saldo do empenho')
    };
    const d = String(linhas[i][1][c.saldoNe]).match(/(\d{2})\/(\d{2})\/(\d{4})/);
    const dataSaldo = d ? `${d[3]}-${d[2]}-${d[1]}` : null;
    if (!dataSaldo) problemas.push('não achei a data no cabeçalho do saldo do empenho');

    const itens = [];
    for (const [n, l] of linhas.slice(i + 1)) {
      const campus = texto(l[c.campus]);
      if (!campus || semAcento(campus).startsWith('total')) continue;
      const v = vigencia(l[c.vigencia]);
      const ne = texto(l[c.ne])?.replace(/\s+/g, '').toUpperCase() ?? null;
      itens.push({
        linha: n,
        campus,
        contrato: {
          empresa: texto(l[c.empresa]), numeroContrato: texto(l[c.contrato]), processoContratacao: texto(l[c.processo]),
          valorContratual: numero(l[c.valor]), valorUtilizado: numero(l[c.utilizado]), saldo: numero(l[c.saldo]),
          vigenciaFim: v.fim, status: v.status
        },
        ne,
        saldoNe: numero(l[c.saldoNe])
      });
      if (ne && !/^\d{4}NE\d+$/.test(ne)) problemas.push(`linha ${n}: empenho "${ne}" fora do padrão 2026NE123`);
      if (ne && numero(l[c.saldoNe]) === null) problemas.push(`linha ${n}: saldo do empenho ${ne} vazio`);
    }
    return { itens, dataSaldo };
  }
  throw new Error('nenhuma aba com a coluna "Valor contratual"');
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
    throw new Error('uso: node tools/importar_empenhos_ru.js <planilha.xlsx> --simular | --confirmar');
  }
  const { itens, dataSaldo } = ler(lerAbas(caminho));
  const dataBr = dataSaldo?.split('-').reverse().join('/');
  console.log(`${itens.length} contratos/empenhos (saldo dos empenhos em ${dataBr}):`);
  for (const it of itens) {
    const ct = it.contrato;
    const vig = ct.vigenciaFim ? ct.vigenciaFim.split('-').reverse().join('/') : '—';
    console.log(`  ${it.campus.padEnd(13)} ${(ct.empresa ?? '').slice(0, 28).padEnd(28)} ${(ct.numeroContrato ?? '—').padEnd(9)} contratual R$ ${reais(ct.valorContratual).padStart(14)}  vig. ${vig}${ct.status ? ' ' + ct.status : ''}  ${(it.ne ?? '').padEnd(10)} saldo NE R$ ${reais(it.saldoNe).padStart(13)}`);
  }
  console.log(`Total: valor contratual R$ ${reais(somar(itens.map((i) => i.contrato.valorContratual)))}, utilizado R$ ${reais(somar(itens.map((i) => i.contrato.valorUtilizado)))}, saldo dos empenhos R$ ${reais(somar(itens.map((i) => i.saldoNe)))}`);
  const repetidos = itens.map((i) => i.ne).filter((ne, k, todos) => ne && todos.indexOf(ne) !== k);
  if (repetidos.length) problemas.push(`empenhos repetidos: ${[...new Set(repetidos)].join(', ')}`);
  if (problemas.length) {
    console.log('\nPontos de atenção:');
    problemas.forEach((p) => console.log(`  - ${p}`));
  }
  if (opcao === '--simular') return;
  if (repetidos.length) throw new Error('corrija os empenhos repetidos antes de atualizar; nada foi alterado');

  const { RU_EMAIL: email, RU_SENHA: senha } = process.env;
  if (!email || !senha) throw new Error('defina RU_EMAIL e RU_SENHA');
  const { token, usuario } = await chamar('POST', `${URL.auth}/login`, { email, senha });
  if (usuario.perfil !== 'ADMIN') throw new Error('a conta precisa ser ADMIN; nada foi alterado');
  cabecalhos = { ...cabecalhos, Authorization: `Bearer ${token}` };

  console.log('\nLendo os dados atuais...');
  const atual = {
    contratosEmpenhos: await chamar('GET', `${URL.contratos}/empenhos`),
    contratos: await chamar('GET', URL.contratos),
    campus: await chamar('GET', `${URL.contratos}/campus`),
    empenhosRu: await chamar('GET', `${URL.pagamentos}/empenhos?setor=RU`)
  };
  const copia = path.join(path.dirname(path.resolve(caminho)), `copia_contratos_empenhos_RU_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(copia, JSON.stringify(atual, null, 1));
  console.log(`Cópia dos dados atuais salva em ${copia}`);

  console.log('Contratos:');
  for (const e of atual.contratosEmpenhos) await chamar('DELETE', `${URL.contratos}/empenhos/${e.id}`);
  for (const ct of atual.contratos) await chamar('DELETE', `${URL.contratos}/${ct.id}`);
  for (const cp of atual.campus) await chamar('DELETE', `${URL.contratos}/campus/${cp.id}`);
  const campusIds = new Map();
  for (const it of itens) {
    if (!campusIds.has(it.campus)) campusIds.set(it.campus, (await chamar('POST', `${URL.contratos}/campus`, { nome: it.campus })).id);
    const novo = await chamar('POST', URL.contratos, { ...it.contrato, campus: { id: campusIds.get(it.campus) } });
    if (it.ne || it.saldoNe !== null) {
      await chamar('POST', `${URL.contratos}/empenhos`, {
        numeroNe: it.ne, saldoEmpenho: it.saldoNe, ano: +((it.ne || '').match(/^(\d{4})/) || [])[1] || null, contrato: { id: novo.id }
      });
    }
  }
  console.log(`  ${atual.contratos.length} contratos antigos trocados por ${itens.length} (${campusIds.size} campus)`);

  console.log('Controle Orçamentário RU:');
  const porNumero = new Map(atual.empenhosRu.map((e) => [chave(e.numero), e]));
  let calculados = 0;
  let mantidos = 0;
  for (const it of itens.filter((i) => i.ne)) {
    const linha = porNumero.get(chave(it.ne));
    const pago = linha?.valorPago ?? 0;
    let valor = linha?.valorEmpenho ?? null;
    const calculado = (centavos(it.saldoNe) + centavos(pago)) / 100;
    if (valor === null && it.saldoNe !== null && calculado !== 0) {
      valor = calculado;
      calculados++;
    } else if (valor !== null) {
      mantidos++;
      if (it.saldoNe !== null && centavos(valor - pago) !== centavos(it.saldoNe)) {
        problemas.push(`${it.ne}: valor do empenho no sistema R$ ${reais(valor)} − pago R$ ${reais(pago)} = saldo R$ ${reais(valor - pago)}; a planilha diz R$ ${reais(it.saldoNe)} (mantido o valor do sistema)`);
      }
    }
    const corpo = {
      setor: 'RU', numero: it.ne, ano: +it.ne.slice(0, 4), numeroContrato: it.contrato.numeroContrato ?? linha?.numeroContrato ?? null, valor,
      destinacao: `${it.campus} – ${it.contrato.empresa ?? ''}`.trim(), processoSei: it.contrato.processoContratacao,
      saldoPlanilha: it.saldoNe, dataSaldoPlanilha: dataSaldo
    };
    if (linha?.id) await chamar('PUT', `${URL.pagamentos}/empenhos/${linha.id}`, corpo);
    else await chamar('POST', `${URL.pagamentos}/empenhos`, corpo);
  }
  console.log(`  ${itens.filter((i) => i.ne).length} empenhos gravados: valor calculado em ${calculados}, valor do sistema mantido em ${mantidos}`);
  if (problemas.length) {
    console.log('\nPontos de atenção:');
    problemas.forEach((p) => console.log(`  - ${p}`));
  }
  console.log('\nAtualização concluída.');
}

principal().catch((erro) => {
  console.error(`\nErro: ${erro.message}`);
  process.exit(1);
});
