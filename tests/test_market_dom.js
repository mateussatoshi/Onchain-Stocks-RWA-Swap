/* Teste offline da aba Market com DOM simulado (jsdom): catálogo real (tokens3.js) + market-compare.js + market-premium.js,
   com as respostas dos servidores simuladas. Uso: node tests/test_market_dom.js  (precisa de `npm i jsdom` fora do repositório)
   Se o jsdom não estiver instalado, o teste é pulado (sai com 0) para não quebrar ./tests/run-all.sh em quem não o tem. */
const fs = require('fs'), path = require('path');
let JSDOM; try { ({ JSDOM } = require('jsdom')); } catch (e) { try { ({ JSDOM } = require('/tmp/node_modules/jsdom')); } catch (e2) { console.log('SKIP  market dom (jsdom não instalado)'); process.exit(0); } }
const root = path.join(__dirname, '..');
const dom = new JSDOM('<!doctype html><body><section id="viewMercado" class="view active"><div id="cmpRoot"></div></section></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window, now = Math.round(Date.now() / 1000);
let bad = 0; const ok = (c, m) => { if (!c) { bad++; console.log('FAIL  ' + m); } else console.log('PASS  ' + m); };

const A = {  // endereços reais do catálogo (NVDA)
  rhPool: '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC', aNVDA: '0x701193374879131f923532987c7ef363a91a80eb',
};
const RH = { ok: true, prices: {
  NVDA: { usd: 150.3, source: 'v4pool:USDG', t: now, stale: false, kind: 'stock_token', premium_pct: 0.2, pool: { venue: 'v4', quote: 'USDG', depth_usd: 30000, qv_usd: 50 }, ref: { usd: 150, source: 'stooq', t: now } },
  ANVDA: { usd: 151.2, source: 'cgaddr', t: now, stale: false, kind: 'stock_token', ref: { usd: 150, source: 'stooq', t: now } },
}, by_address: { [A.rhPool]: 'NVDA', [A.aNVDA]: 'ANVDA' } };
const GT = (key) => {
  const [ch, addr] = [key.split(':')[0], key.split(':')[1].toLowerCase()];
  if (ch === 'arbitrum' && addr === A.aNVDA) return { usd: 150.1, reserve_usd: 40000, vol24_usd: 900, chg24_pct: -1.5, t: now, stale: false, src: 'dexscreener', pools_n: 3 };
  if (ch === 'ethereum' && addr === A.aNVDA) return { usd: 150.5, reserve_usd: null, vol24_usd: 55, t: now - 30, stale: false, src: 'coingecko-simple' };
  if (ch === 'base' && addr === A.aNVDA) return { usd: null, why: 'sem pool negociando (coingecko, dexscreener, coingecko-simple)', t: now };
  return { usd: null, why: 'sem pool negociando (geckoterminal)', t: now };
};
w.fetch = async (url) => {
  url = String(url);
  if (url.indexOf('pricescall_multi.php') >= 0) { const items = {}; decodeURIComponent(url.split('?i=')[1]).split(',').forEach(k => { items[k] = GT(k); }); return { ok: true, json: async () => ({ ok: true, items }) }; }
  if (url.indexOf('pricescall.php') >= 0) return { ok: true, json: async () => RH };
  return { ok: false, json: async () => ({}) };
};
w.ONSHARE_API_BASE = '';
const run = (f) => w.eval(fs.readFileSync(path.join(root, f), 'utf8'));
['js/core/lang.js', 'js/data/tokens3.js', 'js/market/market-compare.js', 'js/market/market-premium.js'].forEach(run);

const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const rowOf = (chain, symbol, issuer) => [...w.document.querySelectorAll('.cmp-table tbody tr.cmp-rowx')].find(tr => { const td = tr.children; return txt(td[1]) === chain && txt(td[2]) === symbol && (!issuer || txt(td[0]).indexOf(issuer) >= 0); });
(async () => {
  w.cmpOpen('NVDA');
  await new Promise(r => setTimeout(r, 900));
  const rows = [...w.document.querySelectorAll('.cmp-table tbody tr.cmp-rowx')];
  ok(rows.length === 22, 'a lista mostra as 22 versões do NVDA (' + rows.length + ')');
  const px = (tr) => txt(tr.querySelector('[data-cmp-px]')), pm = (tr) => txt(tr.querySelector('[data-cmp-pm]'));

  const arb = rowOf('Arbitrum', 'aNVDA');
  ok(/150,10/.test(px(arb)) && /DexScreener/.test(px(arb)) && /3 pools/.test(px(arb)), 'Arbitrum aNVDA: preço do DexScreener, com nº de pools: ' + px(arb));
  ok(/%/.test(pm(arb)), 'Arbitrum aNVDA: com pool de US$ 40 mil o prêmio é calculado: ' + pm(arb));

  const eth = rowOf('Ethereum', 'aNVDA');
  ok(/150,50/.test(px(eth)) && /CoinGecko/.test(px(eth)) && /no pool · price by contract/.test(px(eth)), 'Ethereum aNVDA: preço por contrato, marcado "sem pool": ' + px(eth));
  ok(pm(eth) === '—' && /not computed/.test(eth.querySelector('[data-cmp-pm]').innerHTML), 'Ethereum aNVDA: SEM prêmio (sem pool não há como validar)');

  const base = rowOf('Base', 'aNVDA');
  ok(/—/.test(px(base)) && /no pool/.test(px(base)), 'Base aNVDA: nenhuma fonte tem preço → "—" + "no pool", nunca número inventado: ' + px(base));
  ok(/coingecko, dexscreener, coingecko-simple/.test(base.querySelector('[data-cmp-px] .cmp-na').title), 'Base aNVDA: o motivo lista as 3 fontes consultadas');

  const rhA = rowOf('Robinhood Chain', 'aNVDA');
  ok(/151,20/.test(px(rhA)) && /by contract/.test(px(rhA)), 'Robinhood aNVDA (sem pool, só Coingecko): agora mostra o preço, marcado: ' + px(rhA));
  ok(pm(rhA) === '—', 'Robinhood aNVDA: sem prêmio');

  const rhP = rowOf('Robinhood Chain', 'NVDA');
  ok(/150,30/.test(px(rhP)) && /%/.test(pm(rhP)), 'Robinhood NVDA (pool V4): preço e prêmio como antes: ' + px(rhP) + ' | ' + pm(rhP));

  const cov = txt(w.document.getElementById('cmpCov'));
  ok(/^3 of 22 versions with a price/.test(cov.replace('4 of', '3 of')) || /^4 of 22 versions with a price/.test(cov), 'cobertura: ' + cov);
  ok(/DexScreener 1/.test(cov) && /CoinGecko \(contract\) 2/.test(cov) && /On-chain RPC 1/.test(cov), 'cobertura lista cada fonte com sua contagem');

  // linhas com preço sobem; linhas "sem pool" ficam logo abaixo das de pool bom
  const order = [...w.document.querySelectorAll('.cmp-table tbody tr.cmp-rowx')].map(tr => txt(tr.children[1]) + ' ' + txt(tr.children[2]));
  ok(order.indexOf('Robinhood Chain NVDA') < order.indexOf('Ethereum aNVDA') && order.indexOf('Ethereum aNVDA') < order.indexOf('Base aNVDA'), 'ordem: pool bom → só por contrato → sem preço');

  arb.click(); await new Promise(r => setTimeout(r, 50));
  const dd = w.document.querySelector('tr.cmp-dd'); const ddt = txt(dd); if (process.env.DBG) console.log('DD:', ddt);
  ok(/24h change/.test(ddt) && /-1,50%/.test(ddt) && /Pools3/.test(ddt) && /DexScreener/.test(ddt), 'detalhe da linha traz variação 24h, nº de pools e a fonte');
  // preço que na verdade é o da AÇÃO (stooq) nunca pode virar "preço do token" (daria prêmio circular)
  RH.prices.ANVDA.source = 'stooq'; w.cmpPremiumRefresh(); await new Promise(r => setTimeout(r, 900));
  ok(!/\d/.test(px(rowOf('Robinhood Chain', 'aNVDA'))), 'Robinhood: preço vindo da ação (stooq) NÃO aparece como preço do token: ' + px(rowOf('Robinhood Chain', 'aNVDA')));
  console.log(bad ? '\n' + bad + ' falha(s)' : '\ntudo certo');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.log('ERRO', e && e.stack || e); process.exit(1); });
