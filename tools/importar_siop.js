/*
Atualiza os planos orcamentarios da tela SIOP com a planilha exportada do Painel do Orcamento Federal
(Consulta Livre: filtros Ano, Unidade Orcamentaria 26272 e Acao 4002; campos Localizador e Plano
Orcamentario; valores Projeto de Lei, Dotacao Inicial, Dotacao Atual, Empenhado, Liquidado e Pago).
Substitui so os planos orcamentarios; as acoes orcamentarias (custeio/capital) ficam como estao.

Conferir sem gravar nada:
  node tools/importar_siop.js "C:\caminho\exportacao.xlsx" --simular

Gravar (conta ADMIN; antes de apagar, salva ao lado da planilha uma copia dos planos atuais):
  RU_EMAIL=... RU_SENHA=... node tools/importar_siop.js "C:\caminho\exportacao.xlsx" --confirmar

Por padrao usa o gateway local. Para o Render, defina RU_AUTH_URL e RU_SIOP_URL.
*/
const fs = require('fs');
const path = require('path');
const { lerAbas, numero, texto } = require('./xlsx');

const LOCAL = 'http://localhost:8080/api';
const URL = {
  auth: process.env.RU_AUTH_URL || `${LOCAL}/auth`,
  siop: process.env.RU_SIOP_URL || `${LOCAL}/siop`
};

const semAcento = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const reais = (v) => (v ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const somar = (valores) => valores.reduce((s, v) => s + Math.round((v ?? 0) * 100), 0) / 100;
const CAMPOS = {
  localizador: 'localizador', planoOrcamentario: 'plano orcamentario', projetoLei: 'projeto de lei',
  dotacaoInicial: 'dotacao inicial', dotacaoAtual: 'dotacao atual', empenhado: 'empenhado', liquidado: 'liquidado', pago: 'pago'
};

function lerPlanos(abas) {
  for (const aba of abas) {
    const linhas = [...aba.linhas];
    const indice = linhas.findIndex(([, l]) => Object.values(l).some((v) => semAcento(v ?? '') === 'plano orcamentario'));
    if (indice < 0) continue;
    const cab = Object.fromEntries(Object.entries(linhas[indice][1]).map(([col, v]) => [semAcento(v), col]));
    const c = {};
    for (const [campo, nome] of Object.entries(CAMPOS)) {
      if (!cab[nome]) throw new Error(`a exportação não tem a coluna "${nome}"; no Passo 2, ligue esse campo/valor`);
      c[campo] = cab[nome];
    }
    const filtros = linhas.map(([, l]) => texto(l.A) ?? '').filter((t) => /^(ano|unidade orcamentaria|acao):/i.test(semAcento(t)));
    const planos = [];
    let totalPainel = null;
    for (const [, l] of linhas.slice(indice + 1)) {
      if (semAcento(l.A ?? '') === 'total') {
        totalPainel = numero(l[c.dotacaoAtual]);
        continue;
      }
      const plano = texto(l[c.planoOrcamentario]);
      if (!plano) continue;
      const p = { localizador: texto(l[c.localizador]), planoOrcamentario: plano };
      for (const campo of ['projetoLei', 'dotacaoInicial', 'dotacaoAtual', 'empenhado', 'liquidado', 'pago']) p[campo] = numero(l[c[campo]]) ?? 0;
      planos.push(p);
    }
    return { planos, filtros, totalPainel };
  }
  throw new Error('nenhuma aba com a coluna "Plano Orçamentário"');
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
    throw new Error('uso: node tools/importar_siop.js <exportacao.xlsx> --simular | --confirmar');
  }
  const { planos, filtros, totalPainel } = lerPlanos(lerAbas(caminho));
  console.log('Filtros da exportação:');
  filtros.forEach((f) => console.log(`  ${f}`));
  const ok = (trecho) => filtros.some((f) => semAcento(f).includes(trecho));
  if (!ok('26272') || !ok('4002')) {
    throw new Error('a exportação não está filtrada pela Unidade Orçamentária 26272 e pela Ação 4002; nada foi alterado');
  }
  console.log(`\n${planos.length} planos orçamentários:`);
  for (const p of planos) {
    console.log(`  ${p.planoOrcamentario.slice(0, 60).padEnd(60)} dotação atual R$ ${reais(p.dotacaoAtual).padStart(14)}  pago R$ ${reais(p.pago).padStart(14)}`);
  }
  const total = (campo) => somar(planos.map((p) => p[campo]));
  console.log(`  ${'TOTAL'.padEnd(60)} dotação atual R$ ${reais(total('dotacaoAtual')).padStart(14)}  pago R$ ${reais(total('pago')).padStart(14)}`);
  console.log(`  (empenhado R$ ${reais(total('empenhado'))}, liquidado R$ ${reais(total('liquidado'))})`);
  if (totalPainel !== null && Math.round(totalPainel * 100) !== Math.round(total('dotacaoAtual') * 100)) {
    throw new Error(`a soma dos planos (R$ ${reais(total('dotacaoAtual'))}) não bate com o total do painel (R$ ${reais(totalPainel)}); nada foi alterado`);
  }
  if (opcao === '--simular') return;

  const { RU_EMAIL: email, RU_SENHA: senha } = process.env;
  if (!email || !senha) throw new Error('defina RU_EMAIL e RU_SENHA');
  const { token, usuario } = await chamar('POST', `${URL.auth}/login`, { email, senha });
  if (usuario.perfil !== 'ADMIN') throw new Error('a conta precisa ser ADMIN; nada foi alterado');
  cabecalhos = { ...cabecalhos, Authorization: `Bearer ${token}` };

  console.log('\nLendo os planos atuais...');
  const atuais = await chamar('GET', `${URL.siop}/planos-orcamentarios`);
  const copia = path.join(path.dirname(path.resolve(caminho)), `copia_planos_siop_${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(copia, JSON.stringify(atuais, null, 1));
  console.log(`Cópia de ${atuais.length} planos salva em ${copia}`);
  for (const p of atuais) await chamar('DELETE', `${URL.siop}/planos-orcamentarios/${p.id}`);
  for (const p of planos) await chamar('POST', `${URL.siop}/planos-orcamentarios`, p);
  const gravados = await chamar('GET', `${URL.siop}/planos-orcamentarios`);
  console.log(`${atuais.length} planos antigos removidos; ${gravados.length} gravados, dotação atual R$ ${reais(somar(gravados.map((p) => p.dotacaoAtual)))}`);
  console.log('\nAtualização concluída.');
}

principal().catch((erro) => {
  console.error(`\nErro: ${erro.message}`);
  process.exit(1);
});
