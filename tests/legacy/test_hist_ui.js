// Teste de integração do painel "Histórico de prêmio" dentro da aba Mercado (index.html inteiro no jsdom, rede simulada).
// Uso: NODE_PATH=<pasta com jsdom> node tests/test_hist_ui.js
const fs = require('fs'), path = require('path'), { JSDOM, VirtualConsole } = require('jsdom');
const root = path.join(__dirname, '..', '..');
const POOL = 'POOLADDR1111111111111111111111111111111111';
const calls = [];
const series = [1, 2, 3, 4, 5].map(i => ({ date: '2026-12-0' + i, ref_close: 100, pool_close: 100 + i, premium_pct: i, pool_volume_usd: 5000, thin: i === 2, flag: false }));
function fakeFetch(url) {
  url = String(url); calls.push(url);
  const ok = o => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(o) });
  if (url.includes('pricescall_history.php')) return ok({ ok: true, series, skipped: [{ date: '2026-12-06' }], summary: { n: 5, median_pct: 3, mean_pct: 3, min_pct: 1, max_pct: 5, n_skipped: 1, n_thin: 1, n_flagged: 0 } });
  if (url.includes('pricescall_multi.php')) {
    const items = {}; decodeURIComponent(url.split('i=')[1] || '').split(',').forEach(k => { items[k] = { usd: 100, reserve_usd: 50000, vol24_usd: 9000, t: Math.round(Date.now() / 1000), src: 'coingecko', pool: POOL }; });
    return ok({ ok: true, items });
  }
  if (url.includes('pricescall.php')) return ok({ ok: true, prices: {}, by_address: {} });
  return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
}
const vc = new VirtualConsole(); const errs = []; vc.on('jsdomError', e => errs.push(e.message));
const dom = new JSDOM(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), {
  runScripts: 'dangerously', resources: 'usable', url: 'http://localhost:8000/', pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) { w.fetch = fakeFetch; w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })); w.scrollTo = () => {}; }
});
const w = dom.window; let fail = 0;
const check = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  await wait(6000);
  const doc = w.document;
  const sTok = w.RWA && w.RWA.tokens.find(t => t.chain === 'solana');
  check(!!sTok, 'catálogo tem token Solana (ticker ' + (sTok && sTok.ticker) + ')');
  if (!sTok) return done();
  const q = doc.getElementById('cmpQ'); q.value = sTok.ticker; q.dispatchEvent(new w.Event('input', { bubbles: true }));
  await wait(2500);
  const rows = [...doc.querySelectorAll('tr.cmp-rowx')];
  check(rows.length > 0, 'aba Mercado renderizou linhas (' + rows.length + ')');
  const sol = rows.find(r => /^solana:/.test(r.getAttribute('data-cmp-k') || ''));
  check(!!sol, 'existe linha Solana');
  if (!sol) return done();
  sol.click(); await wait(1500);
  let dd = sol.nextElementSibling;
  check(dd && dd.classList.contains('cmp-dd'), 'dropdown abriu');
  const btn = dd && dd.querySelector('[data-cmp-act="hist"]');
  check(!!btn, 'botão "Histórico de prêmio" aparece no detalhe do token Solana');
  check(btn && !btn.disabled, 'botão habilitado (pool chegou do pricescall_multi)');
  const evm = rows.find(r => /^(ethereum|bnb|robinhood):/.test(r.getAttribute('data-cmp-k') || ''));
  if (evm) { evm.click(); await wait(300); const d2 = evm.nextElementSibling; check(d2 && !d2.querySelector('[data-cmp-act="hist"]'), 'token EVM NÃO mostra o botão'); }
  if (btn && !btn.disabled) {
    btn.click(); await wait(500);
    const box = dd.querySelector('.cmp-hist');
    check(box && !box.hidden && box.querySelector('svg'), 'painel abriu com gráfico SVG');
    check(box && box.querySelectorAll('.cmp-htab tr').length === 6, 'tabela com 5 dias + cabeçalho');
    const hc = calls.filter(u => u.includes('pricescall_history.php'));
    check(hc.length === 1 && hc[0].includes('pool=' + POOL) && /sym=[A-Za-z0-9.]+/.test(hc[0]) && hc[0].includes('days=30'), 'chamou pricescall_history com mint/pool/sym/days: ' + (hc[0] || '').slice(0, 140));
    w.cmpInfoUpdated && w.cmpInfoUpdated();
    check(dd.querySelector('.cmp-hist svg'), 'repintura do dropdown não apaga o painel aberto');
    btn.click(); check(dd.querySelector('.cmp-hist').hidden, 'segundo clique fecha o painel');
  }
  check(!fs.existsSync(path.join(root, 'history.html')) && !/history\.html/.test(fs.readFileSync(path.join(root, 'index.html'), 'utf8')), 'página separada removida e sem link no menu');
  done();
})();
function done() { if (errs.length) console.log('(avisos jsdom: ' + errs.length + ' — ex.: ' + errs[0].slice(0, 120) + ')'); console.log(fail ? fail + ' FALHA(S)' : 'tudo ok'); process.exit(fail ? 1 : 0); }
