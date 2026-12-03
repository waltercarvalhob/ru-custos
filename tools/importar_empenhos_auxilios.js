/*
Atualiza o "Controle Orcamentario Bolsas e Auxilios" com a planilha de controle de empenhos PNAES
(aba "EMPENHOS_AUXILIOS_PARA_<ano>": DESTINACAO DO EMPENHO, No EMPENHO, SALDO EM dd/mm/aaaa,
Processo SEI). Para cada empenho grava:
  - destinacao, processo SEI e o saldo da planilha (com a data do cabecalho), para conferencia;
  - o valor do empenho, quando ainda nao informado: saldo da planilha + valor ja pago no sistema,
    para que o saldo calculado bata com a planilha. Valor ja informado na tela e mantido.
Empenhos em par (mesma destinacao e mesmo saldo em linhas seguidas, ex.: 67/2026 e 268/2026) dividem
um saldo so: ele vai para o ultimo empenho do par, e os anteriores ficam com saldo zero.
Nao apaga nada: empenhos que nao estao na planilha ficam como estao.

Conferir sem gravar nada:
  node tools/importar_empenhos_auxilios.js "C:\caminho\planilha.xlsx" --simular

Gravar (conta ADMIN; antes, salva ao lado da planilha uma copia do Controle Orcamentario atual):
  RU_EMAIL=... RU_SENHA=... node tools/importar_empenhos_auxilios.js "C:\caminho\planilha.xlsx" --confirmar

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

const semAcento = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const reais = (v) => (v ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const centavos = (v) => Math.round((v ?? 0) * 100);
const linha = (v) => texto(v)?.replace(/\s+/g, ' ').trim() || null;
const chave = (n) => String(n).replace(/\s+/g, '').toUpperCase();
const problemas = [];

function lerEmpenhos(abas) {
  const aba = abas
    .filter((a) => semAcento(a.nome).startsWith('empenhos_auxilios_para'))
    .sort((a, b) => b.nome.localeCompare(a.nome))[0];
  if (!aba) throw new Error('a planilha não tem a aba "EMPENHOS_AUXÍLIOS_PARA_<ano>"');
  const linhas = [...aba.linhas];
  const [, cab] = linhas[0];
  const col = (inicio) => Object.keys(cab).find((k) => typeof cab[k] === 'string' && semAcento(cab[k]).startsWith(inicio));
  const c = { destinacao: col('destinacao'), numero: col('no empenho') ?? col('nº empenho'), saldo: col('saldo em'), processo: col('processo sei') };
  for (const [nome, letra] of Object.entries(c)) if (!letra) throw new Error(`coluna não encontrada na aba ${aba.nome}: ${nome}`);
  const d = String(cab[c.saldo]).match(/(\d{2})\/(\d{2})\/(\d{4})/);
  const dataSaldo = d ? `${d[3]}-${d[2]}-${d[1]}` : null;
  if (!dataSaldo) problemas.push(`não achei a data no cabeçalho "${cab[c.saldo]}"`);

  const empenhos = [];
  const vistos = new Set();
  for (const [n, l] of linhas.slice(1)) {
    const num = linha(l[c.numero]);
    if (!num || !/^\d+\/\d{4}$/.test(num.replace(/\s+/g, ''))) continue;
    if (vistos.has(chave(num))) {
      problemas.push(`linha ${n}: empenho ${num} repetido; usada a primeira linha`);
      continue;
    }
    vistos.add(chave(num));
    const saldo = numero(l[c.saldo]);
    if (saldo === null) problemas.push(`linha ${n}: saldo "${texto(l[c.saldo])}" do empenho ${num} não é um número`);
    empenhos.push({
      linha: n,
      numero: num.replace(/\s+/g, ''),
      ano: +num.slice(-4),
      destinacao: linha(l[c.destinacao]),
      processoSei: linha(l[c.processo]),
      saldoGrupo: saldo,
      grupo: [num.replace(/\s+/g, '')]
    });
  }

  // Pares: linhas seguidas com a mesma destinacao e o mesmo saldo dividem um saldo so.
  for (let i = 1; i < empenhos.length; i++) {
    const ant = empenhos[i - 1];
    const atual = empenhos[i];
    if (atual.linha === ant.linha + 1 && atual.destinacao === ant.destinacao && atual.saldoGrupo === ant.saldoGrupo && ant.saldoGrupo !== null) {
      atual.grupo = [...ant.grupo, atual.numero];
      ant.grupo = atual.grupo;
      ant.parDe = atual.numero;
    }
  }
  for (const e of empenhos) {
    e.saldoPlanilha = e.parDe ? 0 : e.saldoGrupo;
    if (e.parDe) e.observacao = `saldo da planilha informado junto com o empenho ${e.parDe}`;
  }
  return { aba: aba.nome, dataSaldo, empenhos };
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
    throw new Error('uso: node tools/importar_empenhos_auxilios.js <planilha.xlsx> --simular | --confirmar');
  }
  const { aba, dataSaldo, empenhos } = lerEmpenhos(lerAbas(caminho));
  const totalSaldo = empenhos.reduce((s, e) => s + centavos(e.saldoPlanilha), 0) / 100;
  console.log(`Aba "${aba}": ${empenhos.length} empenhos, saldo em ${dataSaldo?.split('-').reverse().join('/')} somando R$ ${reais(totalSaldo)}`);
  for (const e of empenhos) {
    const desc = (e.destinacao ?? '').replace(/empenho para atendimento de demandas do pnaes relativas? ao/i, '').trim().slice(0, 55);
    console.log(`  ${e.numero.padEnd(9)} saldo R$ ${reais(e.saldoPlanilha).padStart(12)}  ${desc}${e.parDe ? `  (par com ${e.parDe})` : ''}`);
  }
  if (problemas.length) {
    console.log('\nPontos de atenção:');
    problemas.forEach((p) => console.log(`  - ${p}`));
  }
  if (opcao === '--simular') return;

  const { RU_EMAIL: email, RU_SENHA: senha } = process.env;
  if (!email || !senha) throw new Error('defina RU_EMAIL e RU_SENHA');
  const { token, usuario } = await chamar('POST', `${URL.auth}/login`, { email, senha });
  if (usuario.perfil !== 'ADMIN') throw new Error('a conta precisa ser ADMIN; nada foi alterado');
  cabecalhos = { ...cabecalhos, Authorization: `Bearer ${token}` };

  console.log('\nLendo o Controle Orçamentário atual...');
  const atuais = await chamar('GET', `${URL.pagamentos}/empenhos?setor=AUXILIOS`);
  const copia = path.join(path.dirname(path.resolve(caminho)), `copia_empenhos_auxilios_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(copia, JSON.stringify(atuais, null, 1));
  console.log(`Cópia de ${atuais.length} linhas salva em ${copia}`);
  const porNumero = new Map(atuais.map((a) => [chave(a.numero), a]));
  const pago = (n) => porNumero.get(chave(n))?.valorPago ?? 0;

  let calculados = 0;
  let mantidos = 0;
  for (const e of empenhos) {
    const atual = porNumero.get(chave(e.numero));
    // Pares: o ultimo fica com o saldo do grupo; os anteriores, com saldo zero.
    const calculado = (centavos(e.saldoPlanilha) + centavos(pago(e.numero))) / 100;
    let valor = atual?.valorEmpenho ?? null;
    // Saldo zero sem pagamento no sistema daria "valor R$ 0,00", que nao e informacao real: fica em branco.
    if (valor === null && e.saldoGrupo !== null && calculado !== 0) {
      valor = calculado;
      calculados++;
    } else if (valor !== null) {
      mantidos++;
      if (!e.parDe && centavos(valor - pago(e.numero)) !== centavos(e.saldoPlanilha)) {
        problemas.push(`${e.numero}: valor já informado (R$ ${reais(valor)}) dá saldo R$ ${reais(valor - pago(e.numero))}, a planilha diz R$ ${reais(e.saldoPlanilha)}; mantido o valor informado`);
      }
    }
    const destinacao = [e.destinacao, e.observacao ? `(${e.observacao})` : null].filter(Boolean).join(' ');
    const corpo = {
      setor: 'AUXILIOS', numero: e.numero, ano: e.ano, numeroContrato: atual?.numeroContrato ?? null, valor,
      destinacao, processoSei: e.processoSei, saldoPlanilha: e.saldoPlanilha, dataSaldoPlanilha: dataSaldo
    };
    if (atual?.id) await chamar('PUT', `${URL.pagamentos}/empenhos/${atual.id}`, corpo);
    else await chamar('POST', `${URL.pagamentos}/empenhos`, corpo);
  }

  const depois = await chamar('GET', `${URL.pagamentos}/empenhos?setor=AUXILIOS`);
  const daPlanilha = depois.filter((d) => empenhos.some((e) => chave(e.numero) === chave(d.numero)));
  const soma = (campo) => daPlanilha.reduce((s, d) => s + centavos(d[campo]), 0) / 100;
  console.log(`\n${empenhos.length} empenhos gravados: valor calculado em ${calculados}, valor já informado mantido em ${mantidos}.`);
  console.log(`Empenhos da planilha no sistema: valor R$ ${reais(soma('valorEmpenho'))}, pago R$ ${reais(soma('valorPago'))}, saldo R$ ${reais(soma('saldo'))} (planilha: R$ ${reais(totalSaldo)})`);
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
