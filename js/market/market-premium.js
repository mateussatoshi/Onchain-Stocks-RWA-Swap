/* =============================================================================
   Aba Mercado — preço da Robinhood Chain + PRÊMIO/DESCONTO vs Wall Street.
   MÓDULO ISOLADO (não toca em swap/carteira). Só lê e pinta células que o cmp-script deixou no DOM:
     [data-cmp-px=addr]  preço do token         [data-cmp-pm=addr]  prêmio/desconto
   Fontes (nunca estimadas; sem dado confiável a célula fica "—"):
     • Robinhood Chain: pricescall.php (preço do POOL + referência da ação Stooq/Yahoo + premium_pct já calculado no servidor)
     • BSC: preço ao vivo do bnb-pricing-script (data-usd) ÷ referência da ação (mesmo ticker) vinda do servidor
     • Demais redes: continuam "—" (fase seguinte).
   Gatilho: window.cmpOnRowsRendered (encadeado com o do bnb-pricing-script) e window.cmpPremiumRefresh.
   ========================================================================= */
(function () {
  'use strict';
  var API = (window.ONSHARE_API_BASE||'') + '/php/pricescall.php';   /* mesma URL do PRICE_API da aba Stock assets */
  var TTL = 30000;        /* cache de 30 s no navegador (o servidor também faz cache) */
  var DEPTH_MIN = 1000;   /* abaixo disso (US$) o prêmio é marcado "pool raso / indicativo" */
  var PM_WARN = 25;       /* |prêmio| acima disso (%) → alerta de multiplicador/split/dividendo ou pool torto */
  var cache = null, cacheAt = 0, inflight = null, timer = 0, lc = null;
  /* Demais redes: pricescall_multi.php (GeckoTerminal). Só mostra preço com liquidez do token >= GT_MIN; abaixo de GT_THIN o prêmio vira "indicativo". */
  var GT_API = (window.ONSHARE_API_BASE||'') + '/php/pricescall_multi.php';
  var GT_NETS = { ethereum: 1, solana: 1, base: 1, bnb: 1, arbitrum: 1, avalanche: 1, mantle: 1, ton: 1, ink: 1 };
  var GT_MIN = 1000, GT_THIN = 20000, GT_TTL = 60000, gtCache = {};

  var st = document.createElement('style');
  st.textContent =
    '.cmp-px-val,.cmp-pm-val{font-family:var(--mono);font-weight:700;white-space:nowrap}' +
    '.cmp-px-sub,.cmp-pm-sub{display:block;font-family:var(--display);font-size:10px;font-weight:500;color:var(--ink-faint);line-height:1.3}' +
    '.cmp-flag{margin-left:5px;font-size:10px;color:var(--ink-faint)}.cmp-flag.warn{color:var(--danger)}' +
    '.cmp-lowliq{display:block;margin-top:2px;font-family:var(--display);font-size:10px;font-weight:700;color:var(--danger);line-height:1.3}' +
    '.cmp-lowliq i{margin-right:3px}';
  document.head.appendChild(st);

  function setInfo(ch, addr, o) { (window.cmpInfo = window.cmpInfo || {})[ch + ':' + addr] = o; return o; }   /* lido pelo dropdown da tabela */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function usd(n) { return '$' + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: n >= 1 ? 2 : 6 }); }
  function pct(n) { return (n > 0 ? '+' : '') + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%'; }
  function ago(ts) {
    var s = Math.max(0, Math.round(Date.now() / 1000 - ts));
    return s < 90 ? s + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : s < 172800 ? Math.round(s / 3600) + ' h' : Math.round(s / 86400) + ' d';
  }
  /* pregão regular de NY: seg–sex 9:30–16:00 (America/New_York), com os feriados e fechamentos antecipados (13:00) da NYSE em 2026 e 2027
     (fonte: nyse.com/markets/hours-calendars). Depois de 2027 a função só considera fim de semana e horário: o aviso continua dizendo "pode estar fechado". */
  var NYSE_HOLIDAYS = {
    '2026-01-01': 1, '2026-01-19': 1, '2026-02-16': 1, '2026-04-03': 1, '2026-05-25': 1, '2026-06-19': 1, '2026-07-03': 1, '2026-09-07': 1, '2026-11-26': 1, '2026-12-25': 1,
    '2027-01-01': 1, '2027-01-18': 1, '2027-02-15': 1, '2027-03-26': 1, '2027-05-31': 1, '2027-06-18': 1, '2027-07-05': 1, '2027-09-06': 1, '2027-11-25': 1, '2027-12-24': 1
  };
  var NYSE_EARLY_CLOSE = { '2026-11-27': 1, '2026-12-24': 1, '2027-11-26': 1 };   /* fecham às 13:00 */
  function nyOpenAt(when) {
    try {
      var o = {}; new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
        .formatToParts(when).forEach(function (x) { o[x.type] = x.value; });
      var day = o.year + '-' + o.month + '-' + o.day;
      if (NYSE_HOLIDAYS[day]) return false;
      var m = ((+o.hour) % 24) * 60 + (+o.minute);
      return o.weekday !== 'Sat' && o.weekday !== 'Sun' && m >= 570 && m < (NYSE_EARLY_CLOSE[day] ? 780 : 960);
    } catch (e) { return null; }
  }
  function nyOpen() { return nyOpenAt(new Date()); }
  window.cmpNyOpenAt = nyOpenAt;   /* exposto para teste */

  function load() {
    if (cache && Date.now() - cacheAt < TTL) return Promise.resolve(cache);
    if (inflight) return inflight;
    var ctl = new AbortController(), to = setTimeout(function () { ctl.abort(); }, 45000);
    inflight = fetch(API, { cache: 'no-store', signal: ctl.signal })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok || !j.prices) throw new Error('resposta inválida');
        cache = j; cacheAt = Date.now(); lc = {};
        Object.keys(j.by_address || {}).forEach(function (a) { lc[a.toLowerCase()] = j.by_address[a]; });
        return j;
      })
      .catch(function (e) { console.warn('[cmp-premium] servidor de preços indisponível:', e && e.message ? e.message : e); return cache; })
      .then(function (j) { clearTimeout(to); inflight = null; return j; });
    return inflight;
  }

  function kfmt(n) { return n >= 1e6 ? (n / 1e6).toFixed(1).replace('.', ',') + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(Math.round(n)); }
  function isGt(cell) { var ch = cell.getAttribute('data-cmp-ch'); return !!GT_NETS[ch] && !(ch === 'bnb' && cell.getAttribute('data-cmp-rt') === '1'); }

  /* busca (em lotes de 60) só o que não está no cache do navegador; falha de rede não apaga dado bom */
  function loadGt(cells) {
    var need = [];
    Array.prototype.forEach.call(cells, function (c) {
      if (!isGt(c)) return;
      var k = c.getAttribute('data-cmp-ch') + ':' + c.getAttribute('data-cmp-pm'), e = gtCache[k];
      if ((!e || Date.now() - e.at > GT_TTL) && need.indexOf(k) < 0) need.push(k);
    });
    if (!need.length) return Promise.resolve();
    var jobs = [];
    for (var i = 0; i < need.length; i += 60) {
      jobs.push((function (part) {
        return fetch(GT_API + '?i=' + encodeURIComponent(part.join(',')), { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!j || !j.ok || !j.items) throw new Error('resposta inválida');
            part.forEach(function (k) { gtCache[k] = { d: j.items[k] || { usd: null, why: (I18N.t("js.token_not_on_the_server")) }, at: Date.now() }; });
          })
          .catch(function (e) {
            console.warn('[cmp-premium] pricescall_multi indisponível:', e && e.message ? e.message : e);
            part.forEach(function (k) { if (!gtCache[k]) gtCache[k] = { d: { usd: null, why: (I18N.t("js.price_server_unavailable_right_now")) }, at: Date.now() - GT_TTL + 10000 }; });
          });
      })(need.slice(i, i + 60)));
    }
    return Promise.all(jobs);
  }

  /* a célula de preço é achada pela LINHA (tr) do prêmio: o mesmo contrato usa o mesmo endereço em várias redes (aStock, xStocks…) */
  function pxOf(cell) { var tr = cell.closest ? cell.closest('tr') : null; return tr ? tr.querySelector('[data-cmp-px]') : null; }
  function dash(cell, why) { cell.innerHTML = '<span class="cmp-na" title="' + esc(why) + '">—</span>'; }

  /* Multiplicador de ações por token (módulo stock-mult). Devolve: undefined = token sem ajuste (usa o cálculo de sempre);
     null = precisa de multiplicador e ele não pôde ser lido (NÃO mostrar prêmio); objeto = prêmio já ajustado. */
  var MULT_WHY = (I18N.t("js.this_token_reinvests_dividends_1"));
  function adjPm(addr, px, ref) {
    if (!window.__stMultNeeded || !window.__stMultNeeded(addr)) return undefined;
    var m = window.__stMult(addr);
    if (!m) return null;
    return { pm: (px / m.mult / ref - 1) * 100, note: (I18N.t("js.adjusted_by")+" ") + m.mult.toLocaleString('pt-BR', { maximumFractionDigits: 6 }) + (" "+I18N.t("js.shares_per_token")) + (m.src === 'onchain' ? 'lido on-chain' : 'tabela manual' + (m.asOf ? ' de ' + m.asOf : '')) + (I18N.t("js.token_price_multiplier_stock_price")) };
  }

  function paintPremium(cell, pm, ref, flags, extraTitle) {
    var open = nyOpen(), tip = [], fl = '';
    if (open === false) { fl += '<i class="fa-solid fa-moon cmp-flag" aria-hidden="true"></i>'; tip.push((I18N.t("js.ny_market_closed_or_holiday"))); }
    if (flags.thin) { fl += '<i class="fa-solid fa-droplet cmp-flag" aria-hidden="true"></i>'; tip.push((I18N.t("js.shallow_pool_estimated_depth")+" ") + (flags.depth != null ? '~US$ ' + Math.round(flags.depth).toLocaleString('pt-BR') : 'baixa') + (I18N.t("js.indicative_price_actually_buying_may"))); }
    if (Math.abs(pm) > PM_WARN) { fl += '<i class="fa-solid fa-triangle-exclamation cmp-flag warn" aria-hidden="true"></i>'; tip.push((I18N.t("js.difference_above")+" ") + PM_WARN + (I18N.t("js.check_the_issuer_s_dividend"))); }
    if (extraTitle) tip.push(extraTitle);
    tip.push((I18N.t("js.token_price_stock_price_1")));
    cell.innerHTML = '<span class="cmp-pm-val" title="' + esc(tip.join(' ')) + '">' + pct(pm) + fl + '</span>' +
      '<span class="cmp-pm-sub">' + (pm >= 0 ? (I18N.t("js.premium_2")) : 'desconto') + (" "+I18N.t("js.stock")+" ") + usd(ref.usd) + ' (' + esc(ref.source) + ', ' + ago(ref.t) + ')</span>';
  }

  function paint(cells, j) {
    Array.prototype.forEach.call(cells, function (cell) {
      var ch = cell.getAttribute('data-cmp-ch'), addr = cell.getAttribute('data-cmp-pm'), tk = cell.getAttribute('data-cmp-tk');

      if (ch === 'robinhood') {
        if (j._down) return;
        var sym = lc && lc[String(addr).toLowerCase()], e = sym && j.prices[sym], px = pxOf(cell);
        if (!e) { setInfo(ch, addr, { why: (I18N.t("js.token_not_on_the_price")) }); if (px) { dash(px, (I18N.t("js.token_not_on_the_price_2"))); px.insertAdjacentHTML('beforeend', '<span class="cmp-px-sub">' + I18N.t("js.no_data_2") + '</span>'); } dash(cell, (I18N.t("js.token_not_on_the_price_2"))); return; }
        var pool = e.pool || {}, fromPool = e.usd > 0 && /^v[234]pool:/.test(String(e.source || '')) && !e.stale;
        var depth = pool.depth_usd != null ? +pool.depth_usd : null, qvOk = +pool.qv_usd > 0;
        var rA = (fromPool && e.ref && e.ref.usd > 0) ? adjPm(addr, e.usd, e.ref.usd) : undefined;
        /* sem pool, mas com preço do TOKEN na Coingecko (por contrato / id): mostra o preço marcado "sem pool" e NÃO calcula prêmio.
           (stooq/yahoo/finnhub são preço da AÇÃO, não do token: nunca entram aqui) */
        var cgOnly = !fromPool && e.usd > 0 && !e.stale && (e.source === 'cgaddr' || e.source === 'coingecko');
        setInfo(ch, addr, { srcId: fromPool ? 'rpc-pool' : (cgOnly ? 'coingecko-simple' : null), noPool: cgOnly, src: fromPool ? 'Uniswap V' + ({ v2: 2, v3: 3, v4: 4 }[pool.venue] || 4) + ' · on-chain' + (pool.quote ? ' · ' + pool.quote : '') : (cgOnly ? I18N.t("js.cg_by_contract_src") : null), px: (fromPool || cgOnly) ? e.usd : null, liq: depth, qv: qvOk,
          ref: (e.ref && e.ref.usd > 0) ? e.ref : null, pm: (fromPool && e.ref && e.ref.usd > 0 && typeof e.premium_pct === 'number' && rA !== null) ? (rA ? rA.pm : e.premium_pct) : null, t: e.t, why: fromPool ? '' : (I18N.t("js.no_pool_with_liquidity_right")) + (e.warn ? ' ' + e.warn : '') });
        if (px) {
          if (fromPool) {
            px.innerHTML = '<span class="cmp-px-val" title="' + esc('Uniswap V' + ({ v2: 2, v3: 3, v4: 4 }[pool.venue] || 4) + ' · ' + (pool.quote || '') + (pool.fee != null ? (" "+I18N.t("js.fee")+" ") + (pool.fee / 10000) + '%' : '') +
              (depth != null ? (" "+I18N.t("js.depth_us")+" ") + Math.round(depth).toLocaleString('pt-BR') : '') + (qvOk ? (" "+I18N.t("js.test_buy_ok")) : '') + (" "+I18N.t("js.updated_2")+" ") + ago(e.t)) + '">' + usd(e.usd) + '</span>';
          } else if (cgOnly) {
            px.innerHTML = '<span class="cmp-px-val" title="' + esc(I18N.t("js.cg_by_contract_src") + (" "+I18N.t("js.updated_2")+" ") + ago(e.t)) + '">' + usd(e.usd) + '</span>' +
              '<span class="cmp-px-sub">CoinGecko API · ' + I18N.t("js.by_contract") + '</span>' +
              '<span class="cmp-lowliq" title="' + esc(I18N.t("js.no_pool_premium_not_computed")) + '"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>' + I18N.t("js.no_pool_by_contract_badge") + '</span>';
          } else {
            dash(px, (I18N.t("js.no_pool_with_liquidity_right_2")) + (e.ref ? (" "+I18N.t("js.stock_3")+" ") + usd(e.ref.usd) + ')' : '') + (e.warn ? ' — ' + e.warn : ''));
            px.insertAdjacentHTML('beforeend', '<span class="cmp-px-sub">' + I18N.t("js.no_pool") + '</span>');
          }
        }
        if (!fromPool) { dash(cell, cgOnly ? I18N.t("js.no_pool_premium_not_computed") : (I18N.t("js.no_reliable_pool_price_right"))); return; }
        if (!e.ref || !(e.ref.usd > 0) || typeof e.premium_pct !== 'number') { dash(cell, (I18N.t("js.no_stock_price_stooq_yahoo"))); return; }
        if (rA === null) { dash(cell, MULT_WHY); return; }
        paintPremium(cell, rA ? rA.pm : e.premium_pct, e.ref, { thin: !qvOk && depth != null && depth < DEPTH_MIN, depth: depth }, (rA ? rA.note + ' ' : '') + (e.warn || ''));
        return;
      }

      if (ch === 'bnb' && cell.getAttribute('data-cmp-rt') === '1') {
        var bpx = pxOf(cell), u = bpx ? parseFloat(bpx.getAttribute('data-usd')) : NaN;
        if (!(u > 0)) { return; }   /* sem rota vetada, ou preço ainda carregando/erro: fica como está ("—") */
        var re = j.prices[tk], rf = re && re.kind === 'stock_token' ? re.ref : null;
        var bA = (rf && rf.usd > 0) ? adjPm(addr, u, rf.usd) : undefined;
        setInfo(ch, addr, { srcId: 'rpc-pool', src: (I18N.t("js.pancakeswap_v3_on_chain_verified")), px: u, liq: null, routeOk: true, ref: (rf && rf.usd > 0) ? rf : null, pm: (rf && rf.usd > 0 && bA !== null) ? (bA ? bA.pm : (u / rf.usd - 1) * 100) : null, t: Math.round(Date.now() / 1000) });
        if (!rf || !(rf.usd > 0)) { dash(cell, (I18N.t("js.no_stock_price_stooq_yahoo"))); return; }
        if (bA === null) { dash(cell, MULT_WHY); return; }
        paintPremium(cell, bA ? bA.pm : (u / rf.usd - 1) * 100, rf, { thin: false }, (bA ? bA.note + ' ' : '') + (I18N.t("js.token_price_on_pancakeswap_v3")));
        return;
      }

      /* demais redes: preço agregado do GeckoTerminal (melhor pool) via pricescall_multi.php */
      var gpx = pxOf(cell);
      if (!GT_NETS[ch]) { setInfo(ch, addr, { why: (I18N.t("js.network_still_has_no_price")) }); if (gpx) dash(gpx, (I18N.t("js.network_still_has_no_price_2"))); dash(cell, (I18N.t("js.network_still_has_no_price_2"))); return; }
      var g = gtCache[ch + ':' + addr];
      if (!g) return;
      var d = g.d, res = d.reserve_usd != null ? +d.reserve_usd : null;
      var cgSrc = d.src === 'coingecko';   /* Solana: dado da Coingecko Pro API; demais redes: GeckoTerminal público */
      var dsSrc = d.src === 'dexscreener', noPool = d.src === 'coingecko-simple';   /* fallbacks do servidor (pricescall_multi v1.4): DexScreener (pool real) e Coingecko por contrato (só preço, sem pool) */
      var inf = setInfo(ch, addr, { srcId: d.src || 'geckoterminal', noPool: noPool, poolsN: d.pools_n != null ? +d.pools_n : null, chg: d.chg24_pct != null ? +d.chg24_pct : null,
        src: (noPool ? I18N.t("js.cg_by_contract_src") : dsSrc ? I18N.t("js.dexscreener_best_pool") : I18N.t(cgSrc ? "js.coingecko_onchain_best_pool" : "js.geckoterminal_aggregated_best_pool")), px: d.usd > 0 ? d.usd : null, pool: d.pool || null, liq: res, vol: d.vol24_usd != null ? +d.vol24_usd : null, t: d.t, stale: !!d.stale, why: d.why || '', ref: null, pm: null });
      if (!(d.usd > 0)) { var why = d.why || (I18N.t("js.no_price")); if (gpx) { dash(gpx, why); gpx.insertAdjacentHTML('beforeend', '<span class="cmp-px-sub">' + (/pool/i.test(why) ? (I18N.t("js.no_pool")) : (I18N.t("js.no_data_2"))) + '</span>'); } dash(cell, why); return; }
      var lowLiq = (res == null || res < GT_THIN);
      if (gpx) {
        var liqTxt = noPool ? I18N.t("js.by_contract") : (res != null ? 'liq. ~$' + kfmt(res) : (I18N.t("js.liq_unknown"))) + (dsSrc && d.pools_n > 1 ? ' · ' + I18N.t("js.pools_n").replace("{n}", d.pools_n) : '');
        var tipHead = noPool ? I18N.t("js.cg_by_contract_src") : dsSrc ? I18N.t("js.dexscreener_tip") : I18N.t(cgSrc ? "js.coingecko_onchain_price_best_pool" : "js.aggregated_geckoterminal_price_best_pool");
        gpx.innerHTML = '<span class="cmp-px-val" title="' + esc((tipHead + " ") + (noPool ? '' : (res != null ? '~US$ ' + Math.round(res).toLocaleString('pt-BR') : 'desconhecida')) +
          (d.vol24_usd != null ? (" "+I18N.t("js.24h_volume_us")+" ") + Math.round(d.vol24_usd).toLocaleString('pt-BR') : '') + (" "+I18N.t("js.updated_2")+" ") + ago(d.t) + (d.stale ? ' (dado velho)' : '')) + '">' + usd(d.usd) + '</span>' +
          '<span class="cmp-px-sub">' + (dsSrc ? 'DexScreener' : (noPool || cgSrc) ? 'CoinGecko API' : 'GeckoTerminal') + ' · ' + liqTxt + '</span>' +
          (lowLiq ? '<span class="cmp-lowliq" title="' + esc(noPool ? I18N.t("js.no_pool_premium_not_computed") : I18N.t("js.low_liquidity_the_displayed_price")) + '"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>' + (noPool ? I18N.t("js.no_pool_by_contract_badge") : I18N.t("js.low_liquidity_beware")) + '</span>' : '');
      }
      if (noPool) { dash(cell, I18N.t("js.no_pool_premium_not_computed")); return; }   /* só preço por contrato: sem pool não há liquidez para validar o preço, então não há prêmio */
      var ge = j.prices[tk], gref = ge && ge.kind === 'stock_token' ? ge.ref : null;
      if (!gref || !(gref.usd > 0)) { dash(cell, (I18N.t("js.no_stock_price_stooq_yahoo"))); return; }
      var gA = adjPm(addr, d.usd, gref.usd);
      inf.ref = gref; inf.pm = gA === null ? null : gA ? gA.pm : (d.usd / gref.usd - 1) * 100;
      if (gA === null) { dash(cell, MULT_WHY); return; }
      paintPremium(cell, gA ? gA.pm : (d.usd / gref.usd - 1) * 100, gref, { thin: lowLiq, depth: res },
        (gA ? gA.note + ' ' : '') + (I18N.t("js.aggregated_price_from_an_external")));
    });
    if (typeof window.cmpInfoUpdated === 'function') window.cmpInfoUpdated();
    sortRows();
  }

  /* Linhas COM preço sobem pro topo; dentro de cada grupo vale a ordem original (emissor → rede). Estável e sem repintar
     à toa: só mexe no DOM se a ordem realmente mudou. Roda a cada atualização de preço (a BSC cota uma linha por vez). */
  function hasPrice(tr) {
    var c = tr.querySelector('[data-cmp-px]');
    if (!c || c.querySelector('.cmp-na') || c.classList.contains('cmp-px-err') || !/[0-9]/.test(c.textContent)) return 0;
    return c.querySelector('.cmp-lowliq') ? 1 : 2;
  }
  function sortRows() {
    var tb = document.querySelector('.cmp-table tbody');
    if (!tb) return;
    var rows = Array.prototype.filter.call(tb.children, function (tr) { return !tr.classList.contains('cmp-dd'); });   /* o dropdown (cmp-dd) anda junto com a linha dele */
    rows.forEach(function (tr, i) { if (tr.getAttribute('data-cmp-i') == null) tr.setAttribute('data-cmp-i', String(i)); });
    var sorted = rows.slice().sort(function (a, b) {
      return hasPrice(b) - hasPrice(a) || (+a.getAttribute('data-cmp-i')) - (+b.getAttribute('data-cmp-i'));
    });
    if (sorted.some(function (tr, i) { return tr !== rows[i]; })) sorted.forEach(function (tr) {
      var nx = tr.nextElementSibling, dd = nx && nx.classList.contains('cmp-dd') ? nx : null;
      tb.appendChild(tr); if (dd) tb.appendChild(dd);
    });
  }

  function run() {
    var cells = document.querySelectorAll('[data-cmp-pm]');
    if (!cells.length) return;
    try { if (window.__stMultLoad) window.__stMultLoad(Array.prototype.map.call(cells, function (c) { return c.getAttribute('data-cmp-pm'); })); } catch (e) {}   /* multiplicador: leitura não bloqueia; ao chegar, o módulo repinta */
    Promise.all([load(), loadGt(cells)]).then(function (r) {
      var j = r[0];
      if (!j) {   /* servidor principal fora: Robinhood fica "—"; as outras redes ainda mostram preço, só sem prêmio */
        Array.prototype.forEach.call(document.querySelectorAll('[data-cmp-ch="robinhood"]'), function (c) {
          dash(c, (I18N.t("js.price_server_unavailable_right_now_2"))); var p = pxOf(c); if (p) dash(p, (I18N.t("js.price_server_unavailable_right_now_2")));
        });
        j = { prices: {}, by_address: {}, _down: true };
      }
      paint(document.querySelectorAll('[data-cmp-pm]'), j);
    });
  }
  function refresh() { clearTimeout(timer); timer = setTimeout(run, 150); }

  window.cmpPremiumRefresh = refresh;
  var prev = window.cmpOnRowsRendered;
  window.cmpOnRowsRendered = function (rows) {
    refresh();
    return typeof prev === 'function' ? prev(rows) : undefined;
  };
  setInterval(function () { if (!document.hidden) refresh(); }, TTL);   /* mantém os números vivos enquanto a aba está aberta */
  refresh();
})();
