/* ===== Tela Comparar (aba Mercado) — usa SOMENTE window.RWA (tokens.js). Sem preços, sem dados inventados. ===== */
(function () {
  'use strict';
  var root = document.getElementById('cmpRoot');
  if (!root) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var RWA = window.RWA;
  if (!RWA || !Array.isArray(RWA.tokens) || typeof RWA.byTicker !== 'function') {
    root.innerHTML = '<div class="pfx-card pfx-empty cmp-static"><i class="fa-solid fa-triangle-exclamation"></i>' +
      '<b>tokens.js não carregou.</b><br>Confira se o arquivo <code>tokens.js</code> está na mesma pasta do HTML e recarregue a página.</div>';
    var c0 = document.getElementById('cmpCount'); if (c0) c0.textContent = (I18N.t("js.no_data"));
    return;
  }

  var TICKERS = RWA.tickers();
  /* popularidade: tickers com mais versões (emissor×rede) aparecem primeiro nas sugestões */
  var CNT = {}; RWA.tokens.forEach(function (x) { CNT[x.ticker] = (CNT[x.ticker] || 0) + 1; });
  var POP = TICKERS.slice().sort(function (a, b) { return (CNT[b] || 0) - (CNT[a] || 0) || (a < b ? -1 : 1); });
  var S = { t: '', iss: 'all', chn: 'all', n: 24 };
  var kpiKey = null;

  function issuerName(k) { var i = RWA.issuers[k]; return i ? i.name : k; }
  function chainName(k) { var c = RWA.chains[k]; return c ? c.name : k; }
  function short(a) { a = String(a || ''); return a.length > 14 ? a.slice(0, 6) + '…' + a.slice(-4) : a; }
  function safeUrl(u) { return typeof u === 'string' && /^https:\/\//i.test(u) ? u : ''; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  /* ---------- casca estática (renderizada uma vez, para a busca não perder o foco) ---------- */
  root.innerHTML =
    '<div class="pfx cmp-wrap">' +
      '<div class="pfx-card cmp-static">' +
        '<div class="pfx-head"><span class="pfx-ico"><i class="fa-solid fa-magnifying-glass"></i></span>' +
          ("<div class=\"grow\">"+"<h3>"+I18N.t("js.search_by_ticker")+"</h3>"+"<p>"+I18N.t("js.enter_the_underlying_asset_e")+"</p>"+"</div>"+"</div>") +
        '<div class="cmp-search-row"><label class="stx-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>' +
          ("<input id=\"cmpQ\" type=\"text\" list=\"cmpDl\" autocomplete=\"off\" spellcheck=\"false\" maxlength=\"20\" placeholder=\"Ticker: NVDA, AAPL, TSLA…\" aria-label=\""+I18N.t("js.search_by_ticker")+"\">"+"</label>") +
          '<datalist id="cmpDl"></datalist></div>' +
        '<div class="cmp-chips" id="cmpChips"></div>' +
      '</div>' +
      '<div class="pfx-kpis" id="cmpKpis"></div>' +
      '<div id="cmpBody"></div>' +
      '<div class="pfx-card cmp-static">' +
        '<div class="pfx-head"><span class="pfx-ico" style="--a:var(--ok)"><i class="fa-solid fa-shield-halved"></i></span>' +
          ("<div class=\"grow\">"+"<h3>"+I18N.t("js.authenticity_checker")+"</h3>"+"<p>"+I18N.t("js.paste_a_token_address_to")+"</p>"+"</div>"+"</div>") +
        '<div class="cmp-vrow"><label class="stx-search"><i class="fa-solid fa-link" aria-hidden="true"></i>' +
          ("<input id=\"cmpV\" type=\"text\" autocomplete=\"off\" spellcheck=\"false\" placeholder=\""+I18N.t("js.paste_the_token_address_0x")+"\" aria-label=\""+I18N.t("js.token_address_to_check")+"\">"+"</label>") +
          ("<button type=\"button\" class=\"pfx-btn\" id=\"cmpVBtn\">"+"<i class=\"fa-solid fa-check-double\">"+"</i>"+" "+I18N.t("js.check")+"</button>"+"</div>") +
        '<div class="cmp-vres" id="cmpVR" role="status" aria-live="polite"></div>' +
      '</div>' +
    '</div>';

  var elQ = document.getElementById('cmpQ'), elChips = document.getElementById('cmpChips'),
      elK = document.getElementById('cmpKpis'), elBody = document.getElementById('cmpBody'),
      elCount = document.getElementById('cmpCount'), elV = document.getElementById('cmpV'),
      elVR = document.getElementById('cmpVR');

  function chips(list, label) {
    return (label ? '<span class="cmp-chips-lbl">' + esc(label) + '</span>' : '') +
      list.map(function (t) {
        return '<button type="button" class="pfx-chip2' + (t === S.t ? ' on' : '') + '" data-cmp-t="' + esc(t) + '">' + esc(t) + '</button>';
      }).join('');
  }

  /* ---------- KPIs ---------- */
  function renderKpis(all) {
    if (!all.length) { elK.innerHTML = ''; kpiKey = null; return; }
    var key = S.t + ':' + all.length;
    if (key === kpiKey) return;
    kpiKey = key;
    var iss = {}, chn = {}, ver = 0;
    all.forEach(function (x) { iss[x.issuer] = 1; chn[x.chain] = 1; if (x.verified) ver++; });
    var issL = Object.keys(iss).map(issuerName), nIss = issL.length, nChn = Object.keys(chn).length;
    var K = [
      ['fa-layer-group', '--lime', (I18N.t("js.versions_found")), String(all.length), (I18N.t("js.tokens_from")+" ") + S.t],
      ['fa-building-columns', '--pink', (I18N.t("js.issuers")), String(nIss), issL.join(', ')],
      ['fa-network-wired', '--warn', (I18N.t("js.networks")), String(nChn), 'de ' + Object.keys(RWA.chains).length + (" "+I18N.t("js.networks_mapped"))],
      ['fa-shield-halved', '--ok', (I18N.t("js.verified")), ver + '/' + all.length, (I18N.t("js.addresses_checked"))]
    ];
    elK.innerHTML = K.map(function (k, i) {
      return '<div class="pfx-card pfx-kpi" style="--a:var(' + k[1] + ');--d:' + i + '"><div class="pfx-kpi-top"><span class="pfx-ico" style="--a:var(' + k[1] + ')"><i class="fa-solid ' + k[0] + '"></i></span></div>' +
        '<div class="pfx-kpi-lbl">' + esc(k[2]) + '</div><div class="pfx-kpi-mid"><span class="pfx-num">' + esc(k[3]) + '</span></div>' +
        '<div class="pfx-kpi-ft"><span>' + esc(k[4]) + '</span></div></div>';
    }).join('');
  }

  /* ---------- filtros ---------- */
  function seg(kind, label, items) {
    return '<div class="cmp-f"><span>' + esc(label) + ("</span>"+I18N.t("js.div_class_pfx_seg_role")+" ") + esc(label.toLowerCase()) + '">' +
      '<button type="button" data-cmp-f="' + kind + '" data-v="all" class="' + (S[kind] === 'all' ? 'on' : '') + ("\">"+I18N.t("js.all_2")+"</button>") +
      items.map(function (it) {
        return '<button type="button" data-cmp-f="' + kind + '" data-v="' + esc(it.k) + '" class="' + (S[kind] === it.k ? 'on' : '') + '">' + esc(it.n) + ' <small>' + it.c + '</small></button>';
      }).join('') + '</div></div>';
  }
  function countBy(all, field, nameFn) {
    var m = {};
    all.forEach(function (x) { m[x[field]] = (m[x[field]] || 0) + 1; });
    return Object.keys(m).map(function (k) { return { k: k, n: nameFn(k), c: m[k] }; })
      .sort(function (a, b) { return a.n.localeCompare(b.n, 'pt-BR'); });
  }

  /* ---------- tabela ---------- */
  function row(x) {
    var iss = RWA.issuers[x.issuer] || {}, url = safeUrl(RWA.explorerUrl(x));
    var status = x.verified
      ? ("<span class=\"pfx-badge ok\">"+"<i class=\"fa-solid fa-circle-check\">"+"</i>"+" "+I18N.t("js.verified_on_coingecko")+"</span>")
      : (("<span class=\"pfx-badge warn\" title=\""+I18N.t("js.address_not_yet_manually_checked")+"\">")+"<i class=\"fa-solid fa-circle-question\">"+"</i>"+" "+I18N.t("js.not_checked")+"</span>");
    var elig = iss.usBlocked ? ("<span class=\"pfx-badge bad\">"+"<i class=\"fa-solid fa-ban\">"+"</i>"+" "+I18N.t("js.blocked_for_us")+"</span>") : ("<span class=\"cmp-na\" title=\""+I18N.t("js.no_restriction_reported_in_onshare")+"\">"+"—"+"</span>");
    var kk = kOf(x), isOpen = !!S.open[kk];
    return '<tr class="cmp-rowx' + (isOpen ? ' open' : '') + '" tabindex="0" role="button" aria-expanded="' + (isOpen ? 'true' : 'false') + '" data-cmp-k="' + esc(kk) + '">' +
      '<td class="cmp-iss"><i class="fa-solid fa-chevron-right cmp-chev" aria-hidden="true"></i><b' + (iss.note ? ' title="' + esc(iss.note) + '"' : '') + '>' + esc(issuerName(x.issuer)) + '</b></td>' +
      '<td>' + esc(chainName(x.chain)) + '</td>' +
      '<td class="m"><b>' + esc(x.symbol) + '</b></td>' +
      '<td><span class="cmp-addr"><code title="' + esc(x.address) + '">' + esc(short(x.address)) + '</code>' +
        '<button type="button" class="cmp-copy" data-cmp-copy="' + esc(x.address) + (I18N.t("js.aria_label_copy_full_address")+" ") + esc(x.symbol) + ' em ' + esc(chainName(x.chain)) + ("\">"+"<i class=\"fa-regular fa-copy\">"+"</i>"+" "+I18N.t("js.copy")+"</button>"+"</span>"+"</td>") +
      '<td>' + (url ? '<a class="cmp-ex" href="' + esc(url) + (I18N.t("js.target_blank_rel_noopener_noreferrer")+" "+"<i class=\"fa-solid fa-arrow-up-right-from-square\">"+"</i>"+"</a>") : '<span class="cmp-na">—</span>') + '</td>' +
      '<td>' + status + '</td>' +
      '<td>' + elig + '</td>' +
      '<td class="r">' + priceCell(x) + '</td>' +
      '<td class="r">' + premiumCell(x) + '</td>' +
      '</tr>';
  }

  /* Prêmio/desconto vs Wall Street: a célula nasce "—" e o módulo cmp-premium-script (mais abaixo) preenche
     com dado real do servidor (Robinhood Chain) ou do preço ao vivo da BSC. Sem dado confiável, continua "—". */
  function premiumCell(x) {
    return '<span class="cmp-pm" data-cmp-pm="' + esc(x.address) + '" data-cmp-ch="' + esc(x.chain) + '" data-cmp-tk="' + esc(x.ticker) + '" data-cmp-rt="' + (x.route ? '1' : '0') + '">' +
      ("<span class=\"cmp-na\" title=\""+I18N.t("js.loading")+"\">"+"—"+"</span>"+"</span>");
  }

  /* Preço: só tem dado real pra tokens com rota VETADA manualmente em tokens.js
     (x.route — hoje só 10 bstocks da BSC, checados contra liquidez de verdade,
     ver pool-liquidity-check.json). Pra todo o resto continua "—" (em breve),
     nunca estimado. O valor é preenchido depois, ao vivo, por bnb-pricing-script
     (módulo isolado no fim do arquivo) — aqui só deixamos o gancho no DOM. */
  function priceCell(x) {
    /* Robinhood Chain (pricescall.php) e demais redes (pricescall_multi.php / GeckoTerminal): a célula nasce "—" e o
       cmp-premium-script preenche. BSC COM rota vetada continua no bnb-pricing-script (cotação on-chain direta). */
    if (x.chain !== 'bnb' || !x.route) return '<span class="cmp-price-live" data-cmp-px="' + esc(x.address) + '" data-cmp-pc="' + esc(x.chain) + ("\">"+"<span class=\"cmp-na\" title=\""+I18N.t("js.loading")+"\">"+"—"+"</span>"+"</span>");
    var warn = !!x.routeThin; /* tokens3.js: rota "no limite" (pouca liquidez); não depende do idioma do texto */
    var title = esc(x.routeNote || '');
    return '<span class="cmp-price-live' + (warn ? ' cmp-price-warn' : '') + '" data-cmp-px="' + esc(x.address) + '" data-cmp-pc="bnb" title="' + title + '">' +
      (warn ? '<i class="fa-solid fa-triangle-exclamation"></i> ' : '') + '<span class="cmp-px-dots">···</span></span>';
  }

  function renderBody() {
    var all = S.t ? RWA.byTicker(S.t) : [];
    renderKpis(all);

    if (!S.t || !all.length) {
      var list = [], label = '', msg;
      if (!S.t) {
        msg = ("<b>"+I18N.t("js.pick_a_ticker_to_get")+"</b>"+"<br>"+I18N.t("js.each_ticker_shows_every_tokenized"));
      } else {
        var pre = TICKERS.filter(function (t) { return t.indexOf(S.t) === 0; });
        msg = ("<b>"+I18N.t("js.no_token_found_for")) + esc(S.t) + ("”."+"</b>"+"<br>"+I18N.t("js.onshare_doesn_t_list_tokenized"));
        if (pre.length) { list = pre.slice(0, 24); label = (I18N.t("js.similar_tickers")); }
      }
      elBody.innerHTML = '<div class="pfx-card pfx-empty cmp-static"><i class="fa-regular fa-folder-open"></i>' + msg +
        (list.length ? '<div class="cmp-chips" style="justify-content:center;padding:16px 0 0"><span class="cmp-chips-lbl">' + label + '</span>' : '<div>') +
        list.map(function (t) { return '<button type="button" class="pfx-chip2" data-cmp-t="' + esc(t) + '">' + esc(t) + '</button>'; }).join('') + '</div></div>';
      return;
    }

    var rows = all.filter(function (x) { return (S.iss === 'all' || x.issuer === S.iss) && (S.chn === 'all' || x.chain === S.chn); })
      .sort(function (a, b) { return issuerName(a.issuer).localeCompare(issuerName(b.issuer), 'pt-BR') || chainName(a.chain).localeCompare(chainName(b.chain), 'pt-BR'); });

    var nm = all[0].name ? ' · ' + esc(all[0].name) : '';
    var head = '<div class="pfx-head"><span class="pfx-ico" style="--a:var(--ok)"><i class="fa-solid fa-table-list"></i></span>' +
      ("<div class=\"grow\">"+"<h3>"+I18N.t("js.versions_of")+" ") + esc(S.t) + nm + '</h3><p>' + plural(rows.length, (I18N.t("js.version_shown")), (I18N.t("js.versions_shown"))) + ' / ' + all.length + (" "+I18N.t("js.live_price_and_premium_on")+"</p>"+"<p class=\"cmp-cov\" id=\"cmpCov\"></p>"+"</div>"+"</div>");
    var filters = '<div class="cmp-filters">' + seg('iss', (I18N.t("js.issuer")), countBy(all, 'issuer', issuerName)) + seg('chn', (I18N.t("js.network")), countBy(all, 'chain', chainName)) + '</div>';

    var table;
    if (!rows.length) {
      table = ("<div class=\"pfx-empty\">"+"<i class=\"fa-regular fa-folder-open\">"+"</i>"+I18N.t("js.no_versions_match_this_filter")+"<br>"+"<button type=\"button\" class=\"cmp-link\" data-cmp-clear=\"1\">"+I18N.t("js.clear_filters")+"</button>"+"</div>");
    } else {
      table = '<div class="pfx-tw"><table class="pfx-t cmp-table"><thead><tr>' +
        ("<th>"+I18N.t("js.issuer")+"</th>"+"<th>"+I18N.t("js.network")+"</th>"+"<th>"+I18N.t("js.symbol")+"</th>"+"<th>"+I18N.t("js.address")+"</th>"+"<th>"+"Explorer"+"</th>"+"<th>"+I18N.t("js.status")+"</th>"+"<th>"+I18N.t("js.eligibility")+"</th>") +
        ("<th class=\"r\" title=\""+I18N.t("js.token_price_in_us_live")+"\">"+I18N.t("js.price")+"</th>"+("<th class=\"r\" title=\""+I18N.t("js.token_price_stock_price_1")+"\">")+I18N.t("js.premium_disc_vs_wall_street")+"</th>"+"</tr>"+"</thead>"+"<tbody>") +
        rows.map(function (x) { ROWS[kOf(x)] = x; return row(x) + (S.open[kOf(x)] ? ddRow(x) : ''); }).join('') + '</tbody></table></div>';
    }
    elBody.innerHTML = '<div class="pfx-card cmp-static">' + head + filters + table +
      ("<div class=\"cmp-foot\">"+I18N.t("js.in_price_and_premium_discount")+" "+"<b>"+I18N.t("js.no_reliable_data")+"</b>"+I18N.t("js.no_value_is_estimated")+" "+"<b>"+I18N.t("js.token_price")+"</b>"+I18N.t("js.live_on_chain_quote_uniswap")+" "+"<b>"+I18N.t("js.stock_reference")+"</b>"+": Stooq/Yahoo, pode ter atraso. "+"<b>"+I18N.t("js.premium")+"</b>"+" "+I18N.t("js.token_price_stock_price_1_2")+"</div>"+"</div>");
    if (window.cmpOnRowsRendered) window.cmpOnRowsRendered(rows);
  }

  /* sugestões: sem texto, os mais listados; com texto, começa-com primeiro, depois contém */
  function suggest() {
    var q = String(elQ.value || '').trim().toUpperCase(), list, label;
    if (!q) { list = POP; label = (I18N.t("js.most_listed")); }
    else {
      var a = [], b = [];
      TICKERS.forEach(function (t) { var i = t.indexOf(q); if (i === 0) a.push(t); else if (i > 0) b.push(t); });
      list = a.concat(b); label = list.length ? (I18N.t("js.similar_tickers_2")) : '';
    }
    return { list: list, label: label };
  }

  function renderHeader() {
    if (!elCount) return;
    var n = S.t ? RWA.byTicker(S.t).length : 0;
    elCount.textContent = S.t && n ? S.t + ' · ' + plural(n, (I18N.t("js.version")), (I18N.t("js.versions"))) : plural(TICKERS.length, 'ticker', 'tickers');
    var sg = suggest(), shown = sg.list.slice(0, S.n);
    elChips.innerHTML = chips(shown, sg.label ? sg.label + ' (' + shown.length + ' de ' + sg.list.length + '):' : '') +
      (sg.list.length > shown.length ? ("<button type=\"button\" class=\"pfx-chip2\" data-cmp-more=\"1\">"+I18N.t("js.show_more")+"</button>") : '');
    var dl = document.getElementById('cmpDl');
    if (dl) dl.innerHTML = sg.list.slice(0, 30).map(function (t) { return '<option value="' + esc(t) + '"></option>'; }).join('');
  }

  function render() { renderHeader(); renderBody(); }

  function setTicker(t, fromInput) {
    t = String(t || '').trim().toUpperCase();
    if (t !== S.t) { S.t = t; S.iss = 'all'; S.chn = 'all'; S.n = 24; }
    if (!fromInput) elQ.value = t;
    render();
  }

  /* ---------- verificador ---------- */
  function findAddr(raw) {
    var a = String(raw || '').trim();
    if (!a) return null;
    var isEvm = /^0x[0-9a-fA-F]{40}$/.test(a), low = a.toLowerCase();
    return RWA.tokens.filter(function (t) {
      var c = RWA.chains[t.chain];
      if (c && c.type === 'evm') return isEvm && String(t.address).toLowerCase() === low; /* EVM: ignora maiúsculas */
      return t.address === a;                                                              /* Solana/TON: exato */
    });
  }
  function verify() {
    var res = findAddr(elV.value);
    if (res === null) { elVR.className = 'cmp-vres'; elVR.innerHTML = ''; return; }
    if (!res.length) {
      elVR.className = 'cmp-vres warn';
      elVR.innerHTML = ("<p>"+I18N.t("js.address_is_not_on_onshare")+"</p>") +
        ("<p>"+"<small>"+I18N.t("js.this_doesn_t_prove_the")+"</small>"+"</p>");
      return;
    }
    var groups = {}, order = [];
    res.forEach(function (t) {
      var k = t.symbol + '|' + t.issuer;
      if (!groups[k]) { groups[k] = { t: t, chains: [] }; order.push(k); }
      groups[k].chains.push(chainName(t.chain));
    });
    var html = order.map(function (k) {
      var g = groups[k];
      return ("<p>"+I18N.t("js.official_token")+" "+"<b>") + esc(g.t.symbol) + '</b> · ' + esc(issuerName(g.t.issuer)) + ' · ' + esc(g.chains.join(', ')) +
        ' <button type="button" class="cmp-link" data-cmp-t="' + esc(g.t.ticker) + ("\">"+I18N.t("js.view_all_versions_of_2")+" ") + esc(g.t.ticker) + '</button></p>';
    }).join('');
    if (res.some(function (t) { return !t.verified; })) {
      html += ("<p>"+"<small>"+I18N.t("js.on_the_list_but_the")+"</small>"+"</p>");
    }
    elVR.className = 'cmp-vres ok';
    elVR.innerHTML = html;
  }

  /* ---------- copiar ---------- */
  function copyText(txt) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(txt);
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = txt; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
        document.body.appendChild(ta); ta.select();
        var ok = document.execCommand('copy'); document.body.removeChild(ta);
        ok ? resolve() : reject(new Error('copy'));
      } catch (e) { reject(e); }
    });
  }

  /* ---------- dropdown por linha (números, risco, ações) ---------- */
  var ROWS = {}, SWAP_NETS = { bnb: 1, ethereum: 1, base: 1, solana: 1, robinhood: 1 };
  var CG_PLAT = { ethereum: 'ethereum', solana: 'solana', base: 'base', bnb: 'binance-smart-chain', arbitrum: 'arbitrum-one', avalanche: 'avalanche', mantle: 'mantle', ton: 'the-open-network', ink: 'ink' }, CG_ID = {};
  var GT_ID = { ethereum: 'eth', solana: 'solana', base: 'base', bnb: 'bsc', arbitrum: 'arbitrum', avalanche: 'avax', mantle: 'mantle', ton: 'ton', ink: 'ink' };
  var LIQ_RED = 1000, LIQ_WARN = 20000;
  S.open = {};
  function kOf(x) { return x.chain + ':' + x.address; }
  function dUsd(n) { return n == null || !isFinite(n) ? '—' : '$' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: n >= 1 ? 2 : 6 }); }
  function dUsd0(n) { return n == null || !isFinite(n) ? '—' : 'US$ ' + Math.round(n).toLocaleString('pt-BR'); }
  function dPct(n) { return (n > 0 ? '+' : '') + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%'; }
  function dAgo(ts) {
    if (!ts) return '—';
    var s2 = Math.max(0, Math.round(Date.now() / 1000 - ts));
    return s2 < 90 ? s2 + ' s' : s2 < 5400 ? Math.round(s2 / 60) + ' min' : s2 < 172800 ? Math.round(s2 / 3600) + ' h' : Math.round(s2 / 86400) + ' d';
  }
  function infoOf(x) { return (window.cmpInfo && window.cmpInfo[kOf(x)]) || null; }

  /* selo de risco: junta liquidez, prêmio, frescor do dado, verificação. Nível 0 ok · 1 atenção · 2 alto · -1 só informativo */
  function ddRisk(x, inf) {
    var iss = RWA.issuers[x.issuer] || {}, R = [], lv = 0, hasPx = !!(inf && inf.px > 0);
    function add(l, t) { R.push({ l: l, t: t }); if (l > lv) lv = l; }
    if (hasPx) {
      var liq = inf.liq;
      if (inf.routeOk) add(0, (I18N.t("js.liquidity_route_manually_verified_by")));
      else if (inf.qv && (liq == null || liq < LIQ_WARN)) add(0, (I18N.t("js.test_buy_executed_in_the")) + (liq != null ? (" "+I18N.t("js.depth")) + dUsd0(liq) + ')' : '') + '.');
      else if (liq == null) add(2, (I18N.t("js.unknown_liquidity_the_price_may")));
      else if (liq < LIQ_RED) add(2, (I18N.t("js.very_low_liquidity")) + dUsd0(liq) + (I18N.t("js.indicative_price_easy_to_distort")));
      else if (liq < LIQ_WARN) add(1, (I18N.t("js.low_liquidity")) + dUsd0(liq) + (I18N.t("js.buying_or_selling_may_cost")));
      else add(0, (I18N.t("js.adequate_liquidity")) + dUsd0(liq) + ').');
      if (typeof inf.pm === 'number') {
        var a = Math.abs(inf.pm);
        if (a > 25) add(2, (I18N.t("js.difference_of")+" ") + dPct(inf.pm) + (" "+I18N.t("js.vs_the_stock_check_split")));
        else if (a > 5) add(1, (I18N.t("js.difference_of")+" ") + dPct(inf.pm) + (" "+I18N.t("js.vs_the_stock_above_5")));
        else add(0, (I18N.t("js.price_close_to_the_stock")) + dPct(inf.pm) + ').');
      } else add(1, (I18N.t("js.no_stock_price_to_compare")));
      if (inf.stale) add(1, (I18N.t("js.stale_price_data_the_source")));
    }
    if (x.verified) add(0, (I18N.t("js.address_verified_coingecko"))); else add(1, (I18N.t("js.address_not_yet_manually_checked")));
    if (iss.usBlocked) add(-1, (I18N.t("js.issuer_blocked_for_us_residents")));
    if (!hasPx) return { lv: -1, na: true, R: R, why: (inf && inf.why) || (I18N.t("js.no_price_right_now")) };
    return { lv: lv, R: R };
  }

  function ddHtml(x) {
    var inf = infoOf(x), rk = ddRisk(x, inf), hasPx = !!(inf && inf.px > 0), ref = inf && inf.ref;
    var line = function (l, v) { return '<div class="cmp-ddr"><span>' + l + '</span><b>' + v + '</b></div>'; };
    var nums = ("<div class=\"cmp-ddb\">"+"<h4>"+I18N.t("js.numbers")+"</h4>") +
      line((I18N.t("js.token_price")), hasPx ? dUsd(inf.px) : '—') +
      line((I18N.t("js.stock_price")), ref ? dUsd(ref.usd) + ' <small>' + esc(ref.source || '') + ', ' + dAgo(ref.t) + '</small>' : '—') +
      line((I18N.t("js.premium_discount")), hasPx && typeof inf.pm === 'number' ? dPct(inf.pm) : '—') +
      line((I18N.t("js.liquidity")), hasPx ? (inf.liq != null ? dUsd0(inf.liq) : (inf.routeOk ? (I18N.t("js.route_checked")) : I18N.t("js.unknown_lower"))) : '—') +
      line((I18N.t("js.24h_volume")), hasPx && inf.vol != null ? dUsd0(inf.vol) : '—') +
      (hasPx && inf.chg != null ? line(I18N.t("js.24h_change"), dPct(inf.chg)) : '') +
      (hasPx && inf.poolsN > 1 ? line('Pools', String(inf.poolsN)) : '') +
      line((I18N.t("js.updated")), hasPx ? I18N.t("js.ago_fmt").replace("{t}", dAgo(inf.t)) : '—') +
      line((I18N.t("js.source")), hasPx ? esc(inf.src || '—') : '—') +
      (!hasPx ? '<p class="cmp-ddnote">' + esc(rk.why) + '</p>' : '') + '</div>';
    var badge = rk.na ? ("<span class=\"cmp-rk na\">"+I18N.t("js.no_price_data")+"</span>")
      : '<span class="cmp-rk l' + rk.lv + '">' + (rk.lv === 0 ? (I18N.t("js.low_risk")) : rk.lv === 1 ? (I18N.t("js.attention_2")) : (I18N.t("js.high_risk"))) + '</span>';
    var risk = ("<div class=\"cmp-ddb\">"+"<h4>"+I18N.t("js.risk")+"</h4>") + badge + '<ul class="cmp-rl">' +
      rk.R.map(function (r) { return '<li class="l' + r.l + '">' + esc(r.t) + '</li>'; }).join('') + '</ul>' +
      ("<p class=\"cmp-ddnote\">"+I18N.t("js.automatic_informational_summary_not_a")+"</p>"+"</div>");

    var url = safeUrl(RWA.explorerUrl(x));
    var canSwap = !!SWAP_NETS[x.chain];
    var iss = IS_OK(x);
    var acts = ("<div class=\"cmp-ddb\">"+"<h4>"+I18N.t("js.stocks")+"</h4>"+"<div class=\"cmp-dda\">") +
      '<button type="button" class="pfx-btn pri" data-cmp-act="swap"' + (canSwap ? '' : (" "+I18N.t("js.disabled_title_no_integrated_swap"))) + (">"+"<i class=\"fa-solid fa-right-left\">"+"</i>"+" "+I18N.t("js.open_in_swap")+"</button>") +
      '<button type="button" class="pfx-btn" data-cmp-act="pf"' + (iss ? '' : (" "+I18N.t("js.disabled_title_portfolio_unavailable_right"))) + (">"+"<i class=\"fa-solid fa-layer-group\">"+"</i>"+" "+I18N.t("js.add_to_portfolio")+"</button>") +
      '<button type="button" class="pfx-btn" data-cmp-copy="' + esc(x.address) + ("\">"+"<i class=\"fa-regular fa-copy\">"+"</i>"+" "+I18N.t("js.copy_address")+"</button>") +
      (url ? '<a class="pfx-btn" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-arrow-up-right-from-square"></i> Explorer</a>' : '') +
      '<button type="button" class="pfx-btn" data-cmp-act="cg"' + (CG_PLAT[x.chain] ? '' : (" "+I18N.t("js.disabled_title_network_without_a"))) + '><i class="fa-solid fa-coins"></i> CoinGecko</button>' +
      (x.chain === 'solana' ? '<button type="button" class="pfx-btn" data-cmp-act="hist"' + (inf && inf.pool ? '' : ' disabled title="' + esc(I18N.t("js.hist_no_pool")) + '"') + '><i class="fa-solid fa-clock-rotate-left"></i> ' + esc(I18N.t("js.hist_btn")) + '</button>' : '') +
      '</div>' +
      ("<div class=\"cmp-pff\" hidden>"+"<label>"+I18N.t("js.amount")+" "+"<input type=\"number\" min=\"0\" step=\"any\" inputmode=\"decimal\" class=\"cmp-pfq\" placeholder=\"ex.: 2\">"+"</label>") +
      ("<button type=\"button\" class=\"pfx-btn pri\" data-cmp-act=\"pfok\">"+I18N.t("js.add")+"</button>"+"</div>") +
      '<p class="cmp-ddmsg" role="status" aria-live="polite"></p></div>';
    return nums + risk + acts + (x.chain === 'solana' ? '<div class="cmp-hist" hidden style="grid-column:1/-1"></div>' : '');
  }

  /* ---------- histórico de prêmio no fechamento da NYSE (só Solana): painel dentro do dropdown ---------- */
  var HIST_DAYS = 30, HIST_CACHE = {};
  function hEl(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  function hSgn(n) { return (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function hUsd(n) { return n >= 1000 ? '$' + (n / 1000).toFixed(1) + 'k' : '$' + n.toFixed(0); }
  function hChart(series) {
    var W = 860, H = 200, P = { l: 44, r: 10, t: 10, b: 24 }, n = series.length;
    var lim = Math.max(5, Math.ceil(Math.max.apply(null, series.map(function (s) { return Math.abs(s.premium_pct); })) / 5) * 5);
    var x = function (i) { return P.l + (n === 1 ? (W - P.l - P.r) / 2 : i * (W - P.l - P.r) / (n - 1)); };
    var y = function (v) { return P.t + (lim - v) * (H - P.t - P.b) / (2 * lim); };
    var NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('width', '100%'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', I18N.t('js.hist_btn'));
    function add(tag, at, txt) { var e = document.createElementNS(NS, tag); for (var k in at) e.setAttribute(k, at[k]); if (txt != null) e.textContent = txt; svg.appendChild(e); return e; }
    [-lim, 0, lim].forEach(function (v) { add('line', { x1: P.l, x2: W - P.r, y1: y(v), y2: y(v), stroke: 'currentColor', 'stroke-opacity': v === 0 ? 0.5 : 0.15 }); add('text', { x: P.l - 6, y: y(v) + 4, 'text-anchor': 'end', 'font-size': 11, fill: 'currentColor', 'fill-opacity': 0.6 }, v + '%'); });
    add('path', { d: series.map(function (s, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(s.premium_pct).toFixed(1); }).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-opacity': 0.7 });
    series.forEach(function (s, i) {
      var c = add('circle', { cx: x(i), cy: y(s.premium_pct), r: s.thin ? 4 : 3, fill: s.flag ? '#b26a00' : (s.premium_pct >= 0 ? '#0a7d3c' : '#c23b22'), 'fill-opacity': s.thin ? 0.45 : 1 });
      var t = document.createElementNS(NS, 'title'); t.textContent = s.date + ': ' + hSgn(s.premium_pct) + (s.thin ? ' (' + I18N.t('js.hist_thin') + ')' : '') + (s.flag ? ' (' + I18N.t('js.hist_check') + ')' : ''); c.appendChild(t);
    });
    [0, n - 1].forEach(function (i) { if (series[i]) add('text', { x: x(i), y: H - 6, 'text-anchor': i === 0 ? 'start' : 'end', 'font-size': 11, fill: 'currentColor', 'fill-opacity': 0.6 }, series[i].date); });
    return svg;
  }
  function hRender(box, r, x) {
    var s = r.summary || {}, T = function (k) { return I18N.t('js.' + k); };
    box.replaceChildren(hEl('h4', '', T('hist_title').replace('{n}', String(HIST_DAYS))));
    if (!r.series || !r.series.length) { box.appendChild(hEl('p', 'cmp-ddnote', T('hist_empty').replace('{n}', String(s.n_skipped || 0)))); }
    else {
      var st = hEl('div', 'cmp-hstats');
      [['hist_days', s.n], ['hist_median', hSgn(s.median_pct)], ['hist_mean', hSgn(s.mean_pct)], ['hist_min', hSgn(s.min_pct)], ['hist_max', hSgn(s.max_pct)], ['hist_skipped', s.n_skipped]].forEach(function (p) {
        var d = hEl('div'); d.appendChild(hEl('b', '', String(p[1]))); d.appendChild(hEl('span', '', T(p[0]))); st.appendChild(d);
      });
      box.appendChild(st); box.appendChild(hChart(r.series));
      var sc = hEl('div', 'cmp-hscroll'), tb = hEl('table', 'cmp-htab'), th = hEl('tr');
      ['hist_date', 'hist_stock_close', 'hist_pool_close', 'cmp_hp', 'hist_volume', ''].forEach(function (h) { th.appendChild(hEl('th', '', h === 'cmp_hp' ? T('premium_discount') : h ? T(h) : '')); }); tb.appendChild(th);
      r.series.slice().reverse().forEach(function (e) {
        var tr = hEl('tr'); tr.appendChild(hEl('td', '', e.date)); tr.appendChild(hEl('td', '', '$' + e.ref_close.toFixed(2))); tr.appendChild(hEl('td', '', '$' + e.pool_close.toFixed(2)));
        tr.appendChild(hEl('td', e.premium_pct >= 0 ? 'pos' : 'neg', hSgn(e.premium_pct))); tr.appendChild(hEl('td', '', hUsd(e.pool_volume_usd)));
        tr.appendChild(hEl('td', 'tag', [e.thin ? T('hist_thin') : '', e.flag ? T('hist_check') : ''].filter(Boolean).join(' · '))); tb.appendChild(tr);
      });
      sc.appendChild(tb); box.appendChild(sc);
    }
    box.appendChild(hEl('p', 'cmp-ddnote', T('hist_note')));
    if (r.sources && /geckoterminal/i.test(String(r.sources.pool_price || ''))) box.appendChild(hEl('p', 'cmp-ddnote', T('hist_note_gt')));   /* fallback: não credita à Coingecko um dado que veio do GeckoTerminal */
    if (r.stale && r.ts) box.appendChild(hEl('p', 'cmp-ddnote', T('hist_note_stale').replace('{d}', new Date(r.ts * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC')));   /* fontes ao vivo fora do ar: cópia boa guardada, com a data */
  }
  function hOpen(x, dd, btn) {
    var box = dd.querySelector('.cmp-hist'), inf = infoOf(x); if (!box) return;
    if (!box.hidden) { box.hidden = true; return; }   /* segundo clique fecha */
    var pool = inf && inf.pool; if (!pool) { box.hidden = false; box.replaceChildren(hEl('p', 'cmp-ddnote', I18N.t('js.hist_no_pool'))); return; }
    box.hidden = false;
    var key = x.address + '|' + pool + '|' + x.ticker + '|' + HIST_DAYS, hit = HIST_CACHE[key];
    if (hit && Date.now() - hit.at < 600000) { hRender(box, hit.r, x); return; }
    box.replaceChildren(hEl('p', 'cmp-ddnote', I18N.t('js.hist_loading')));
    var url = (window.ONSHARE_API_BASE || '') + '/php/pricescall_history.php?mint=' + encodeURIComponent(x.address) + '&pool=' + encodeURIComponent(pool) + '&sym=' + encodeURIComponent(x.ticker) + '&days=' + HIST_DAYS;
    fetch(url, { cache: 'no-store' }).then(function (r) { return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; }); })
      .then(function (r) {
        if (!r || !r.ok) { box.replaceChildren(hEl('p', 'cmp-ddmsg err', I18N.t('js.hist_error') + ': ' + ((r && r.error) || '?'))); return; }
        HIST_CACHE[key] = { r: r, at: Date.now() }; hRender(box, r, x);
      })
      .catch(function (e) { box.replaceChildren(hEl('p', 'cmp-ddmsg err', I18N.t('js.hist_error') + ': ' + (e && e.message ? e.message : e))); });
  }
  function IS_OK() { return typeof window.pfAddPosition === 'function'; }
  function ddRow(x) { return '<tr class="cmp-dd" data-cmp-ddk="' + esc(kOf(x)) + '"><td colspan="9"><div class="cmp-ddin">' + ddHtml(x) + '</div></td></tr>'; }

  function ddToggle(tr) {
    var k = tr.getAttribute('data-cmp-k'), x = ROWS[k]; if (!x) return;
    var nx = tr.nextElementSibling, has = nx && nx.classList.contains('cmp-dd');
    if (S.open[k]) { delete S.open[k]; if (has) nx.parentNode.removeChild(nx); tr.classList.remove('open'); tr.setAttribute('aria-expanded', 'false'); return; }
    S.open[k] = 1; tr.classList.add('open'); tr.setAttribute('aria-expanded', 'true');
    if (!has) tr.insertAdjacentHTML('afterend', ddRow(x));
  }
  function ddMsg(dd, t, ok) {
    var m = dd.querySelector('.cmp-ddmsg'); if (!m) return;
    m.textContent = t; m.className = 'cmp-ddmsg ' + (ok ? 'ok' : 'err');
    setTimeout(function () { if (m.textContent === t) { m.textContent = ''; m.className = 'cmp-ddmsg'; } }, 5000);
  }
  function openSwap(x) {
    try {
      if (typeof window.mkSwap === 'function') window.mkSwap(x.ticker);
      else { var t = document.querySelector('.navtab[data-view="swapmock"]'); if (t) t.click(); }
      if (SWAP_NETS[x.chain] && typeof window.rcPick === 'function') {
        setTimeout(function () { window.rcPick({ net: x.chain, ticker: x.ticker, addr: x.address, usd: 100 }); }, 450);
      }
    } catch (e) { console.warn('[cmp] abrir swap falhou:', e && e.message ? e.message : e); }
  }
  function addPortfolio(x, q, dd) {
    var inf = infoOf(x), cost = inf && inf.px > 0 ? inf.px : 0;
    try {
      if (typeof window.pfAddPosition !== 'function') throw new Error('Portfólio ainda não carregou');
      window.pfAddPosition(x.ticker, x.issuer, q, cost, issuerName(x.issuer), chainName(x.chain), x.address);
      ddMsg(dd, '✓ ' + q.toLocaleString('pt-BR') + ' ' + x.symbol + (" "+I18N.t("js.added_to_portfolio")) + (cost ? ' (custo ' + dUsd(cost) + ')' : '') + '.', true);
      var f = dd.querySelector('.cmp-pff'); if (f) f.hidden = true;
    } catch (e) {
      console.warn('[cmp] add portfólio falhou:', e && e.message ? e.message : e);
      ddMsg(dd, (I18N.t("js.couldn_t_add_to_portfolio")), false);
    }
  }
  /* CoinGecko: descobre o id da moeda pelo contrato (API pública) e abre a página dela. A aba é aberta já no clique para o navegador não bloquear. */
  function openCg(x, dd) {
    var plat = CG_PLAT[x.chain]; if (!plat) return;
    var direct = x.coingeckoId || x.cgId || x.cgid || x.coingecko;
    var go = function (id, w) { var u = 'https://www.coingecko.com/en/coins/' + encodeURIComponent(id); if (w) { try { w.opener = null; } catch (e) {} w.location.href = u; } else window.open(u, '_blank', 'noopener'); };
    var key = kOf(x);
    if (direct && /^[a-z0-9-]+$/.test(String(direct))) { go(String(direct)); return; }
    if (CG_ID[key]) { go(CG_ID[key]); return; }
    var w = window.open('about:blank', '_blank');
    var addr = /^0x/i.test(x.address) ? String(x.address).toLowerCase() : x.address;
    ddMsg(dd, (I18N.t("js.searching_coingecko")), true);
    fetch('https://api.coingecko.com/api/v3/coins/' + plat + '/contract/' + encodeURIComponent(addr), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) {
        if (!j || !j.id) throw new Error('sem id');
        CG_ID[key] = j.id; go(j.id, w); ddMsg(dd, '', true);
      })
      .catch(function (e) {
        try { if (w) w.close(); } catch (e2) {}
        ddMsg(dd, /429/.test(String(e && e.message)) ? (I18N.t("js.coingecko_rate_limited_the_requests")) : (I18N.t("js.this_token_has_no_coingecko")), false);
      });
  }
  function ddAct(b) {
    var dd = b.closest('tr.cmp-dd'); if (!dd) return;
    var x = ROWS[dd.getAttribute('data-cmp-ddk')]; if (!x) return;
    var act = b.getAttribute('data-cmp-act');
    if (act === 'swap') { openSwap(x); return; }
    if (act === 'cg') { openCg(x, dd); return; }
    if (act === 'hist') { hOpen(x, dd, b); return; }
    if (act === 'pf') { var f = dd.querySelector('.cmp-pff'); if (f) { f.hidden = !f.hidden; if (!f.hidden) { var i = f.querySelector('input'); if (i) i.focus(); } } return; }
    if (act === 'pfok') {
      var inp = dd.querySelector('.cmp-pfq'), q = inp ? parseFloat(String(inp.value).replace(',', '.')) : NaN;
      if (!(q > 0)) { ddMsg(dd, (I18N.t("js.enter_an_amount_greater_than")), false); return; }
      addPortfolio(x, q, dd);
    }
  }
  /* o módulo de preços avisa quando chegam dados novos: repinta só o conteúdo dos dropdowns abertos (sem fechar nem piscar) */
  /* quantas versões da lista já têm preço e de qual fonte (cada fonte é a real: nada é estimado) */
  var SRC_NAME = { 'coingecko': 'CoinGecko on-chain', 'geckoterminal': 'GeckoTerminal', 'dexscreener': 'DexScreener', 'coingecko-simple': 'CoinGecko (contract)', 'rpc-pool': 'On-chain RPC' };
  function updateCoverage() {
    var el = document.getElementById('cmpCov'); if (!el) return;
    var trs = root.querySelectorAll('.cmp-table tbody tr[data-cmp-k]'), n = 0, seen = 0, by = {};
    Array.prototype.forEach.call(trs, function (tr) {
      var x = ROWS[tr.getAttribute('data-cmp-k')], inf = x && infoOf(x);
      if (!inf) return;
      seen++;
      if (inf.px > 0) { n++; var s = inf.srcId || 'rpc-pool'; by[s] = (by[s] || 0) + 1; }
    });
    if (!seen) { el.textContent = ''; return; }
    var parts = Object.keys(by).sort(function (a, b) { return by[b] - by[a]; }).map(function (s) { return (SRC_NAME[s] || s) + ' ' + by[s]; });
    el.textContent = I18N.t('js.coverage_fmt').replace('{n}', n).replace('{t}', trs.length) + (parts.length ? ' · ' + I18N.t('js.coverage_sources') + ' ' + parts.join(' · ') : '');
  }
  window.cmpInfoUpdated = function () {
    updateCoverage();
    Object.keys(S.open).forEach(function (k) {
      var dd = root.querySelector('tr.cmp-dd[data-cmp-ddk="' + (window.CSS && CSS.escape ? CSS.escape(k) : k) + '"]'), x = ROWS[k];
      if (!dd || !x) return;
      var m = dd.querySelector('.cmp-ddmsg'), f = dd.querySelector('.cmp-pff');
      var hp = dd.querySelector('.cmp-hist');
      if ((m && m.textContent) || (f && !f.hidden) || (hp && !hp.hidden) || dd.contains(document.activeElement)) return;   /* não atrapalha quem está digitando */
      var box = dd.querySelector('.cmp-ddin'); if (box) box.innerHTML = ddHtml(x);
    });
  };
  var ddSt = document.createElement('style');
  ddSt.textContent =
    '#viewMercado .cmp-rowx{cursor:pointer}#viewMercado .cmp-rowx:hover td{background:rgba(128,128,128,.06)}' +
    '#viewMercado .cmp-rowx:focus-visible{outline:2px solid var(--lime-strong,#9ad);outline-offset:-2px}' +
    '.cmp-chev{display:inline-block;width:14px;margin-right:6px;font-size:10px;color:var(--ink-faint);transition:transform .15s}' +
    '.cmp-rowx.open .cmp-chev{transform:rotate(90deg)}' +
    '#viewMercado .cmp-table .cmp-dd td{white-space:normal;padding:0;background:rgba(128,128,128,.07);cursor:default}' +
    '.cmp-ddin{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:20px;padding:16px 14px 18px}' +
    '.cmp-ddb h4{margin:0 0 8px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-faint)}' +
    '.cmp-ddr{display:flex;justify-content:space-between;gap:12px;padding:3px 0;font-size:13px;border-bottom:1px dashed rgba(128,128,128,.18)}' +
    '.cmp-ddr span{color:var(--ink-faint)}.cmp-ddr b{font-family:var(--mono);text-align:right}.cmp-ddr small{font-family:var(--display);font-weight:500;color:var(--ink-faint)}' +
    '.cmp-ddnote{margin:8px 0 0;font-size:21px;color:var(--ink-faint);line-height:1.4}' +
    '.cmp-rk{display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;border:1px solid currentColor;margin-bottom:8px}' +
    '.cmp-rk.l0{color:var(--ok)}.cmp-rk.l1{color:var(--warn)}.cmp-rk.l2{color:var(--danger)}.cmp-rk.na{color:var(--ink-faint)}' +
    '.cmp-rl{list-style:none;margin:0;padding:0;font-size:12.5px;line-height:1.45}' +
    '.cmp-rl li{position:relative;padding:2px 0 2px 16px}.cmp-rl li:before{content:"";position:absolute;left:2px;top:8px;width:7px;height:7px;border-radius:50%;background:var(--ink-faint)}' +
    '.cmp-rl li.l0:before{background:var(--ok)}.cmp-rl li.l1:before{background:var(--warn)}.cmp-rl li.l2:before{background:var(--danger)}' +
    '.cmp-dda{display:flex;flex-wrap:wrap;gap:8px}.cmp-dda .pfx-btn{text-decoration:none}.cmp-dda .pfx-btn[disabled]{opacity:.45;cursor:not-allowed}' +
    '.cmp-pff{display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap}.cmp-pff[hidden]{display:none}' +
    '.cmp-pff label{font-size:12px;color:var(--ink-faint);display:flex;align-items:center;gap:6px}' +
    '.cmp-pfq{width:110px;padding:6px 8px;border-radius:8px;border:1px solid rgba(128,128,128,.35);background:transparent;color:var(--ink);font-family:var(--mono)}' +
    '.cmp-hist{border-top:1px dashed rgba(128,128,128,.3);padding-top:12px}.cmp-hist[hidden]{display:none}.cmp-hist h4{margin:0 0 8px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-faint)}' +
    '.cmp-hstats{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px;margin-bottom:8px}.cmp-hstats b{display:block;font-family:var(--mono);font-size:15px}.cmp-hstats span{font-size:11px;color:var(--ink-faint)}' +
    '.cmp-hscroll{overflow-x:auto;max-height:240px;overflow-y:auto;margin-top:8px}.cmp-htab{width:100%;border-collapse:collapse;font-family:var(--mono);font-size:12px}.cmp-htab th,.cmp-htab td{text-align:right;padding:4px 8px;border-bottom:1px solid rgba(128,128,128,.18);white-space:nowrap}.cmp-htab th:first-child,.cmp-htab td:first-child{text-align:left}.cmp-htab .pos{color:var(--ok)}.cmp-htab .neg{color:var(--danger)}.cmp-htab .tag{color:var(--warn);font-size:11px}' +
    '.cmp-ddmsg{margin:8px 0 0;font-size:12px;min-height:1em}.cmp-ddmsg.ok{color:var(--ok)}.cmp-ddmsg.err{color:var(--danger)}';
  document.head.appendChild(ddSt);
  var covSt = document.createElement('style'); covSt.textContent = '.cmp-cov{margin:3px 0 0;font-size:12px;color:var(--ink-faint)}.cmp-cov:empty{display:none}'; document.head.appendChild(covSt);

  /* ---------- eventos ---------- */
  elQ.addEventListener('input', function () { setTicker(elQ.value, true); });
  elV.addEventListener('input', verify);
  elV.addEventListener('keydown', function (e) { if (e.key === 'Enter') verify(); });
  document.getElementById('cmpVBtn').addEventListener('click', verify);

  root.addEventListener('click', function (e) {
    var tg = e.target.closest ? e.target : null; if (!tg) return;
    var b;
    if ((b = tg.closest('[data-cmp-more]'))) { S.n += 48; renderHeader(); return; }
    if ((b = tg.closest('[data-cmp-t]'))) { setTicker(b.getAttribute('data-cmp-t')); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    if ((b = tg.closest('[data-cmp-f]'))) { S[b.getAttribute('data-cmp-f')] = b.getAttribute('data-v'); renderBody(); return; }
    if (tg.closest('[data-cmp-clear]')) { S.iss = 'all'; S.chn = 'all'; renderBody(); return; }
    if ((b = tg.closest('[data-cmp-act]'))) { if (!b.disabled) ddAct(b); return; }
    var rtr = tg.closest('tr.cmp-rowx');
    if (rtr && !tg.closest('a,button,input,select,label')) { ddToggle(rtr); return; }
    if ((b = tg.closest('[data-cmp-copy]'))) {
      var addr = b.getAttribute('data-cmp-copy'), old = b.innerHTML;
      copyText(addr).then(function () {
        b.classList.add('ok'); b.innerHTML = ("<i class=\"fa-solid fa-check\">"+"</i>"+" "+I18N.t("js.copied"));
      }, function () {
        b.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> Falhou';
      }).then(function () {
        setTimeout(function () { b.classList.remove('ok'); b.innerHTML = old; }, 1600);
      });
    }
  });

  root.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.classList && e.target.classList.contains('cmp-rowx')) { e.preventDefault(); ddToggle(e.target); }
  });

  /* Busca do topo: Enter leva para esta tela com o ticker; digitando já com a tela aberta, atualiza ao vivo. */
  var topIn = document.getElementById('searchInput');
  function mercadoAberto() { var v = document.getElementById('viewMercado'); return v && v.classList.contains('active'); }
  if (topIn) {
    topIn.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || !topIn.value.trim()) return;
      var tab = document.querySelector('.navtab[data-view="mercado"]');
      if (tab && !mercadoAberto()) tab.click();
      setTicker(topIn.value);
    });
    topIn.addEventListener('input', function () { if (mercadoAberto()) setTicker(topIn.value); });
  }
  window.cmpOpen = function (t) {
    var tab = document.querySelector('.navtab[data-view="mercado"]');
    if (tab && !mercadoAberto()) tab.click();
    setTicker(t);
  };

  render();

  /* Proteção contra tela em branco: se o menu marca Mercado mas nenhuma view ficou ativa, reativa o Mercado. */
  function heal() {
    var v = document.getElementById('viewMercado');
    if (!v || v.classList.contains('active')) return;
    if (document.querySelector('.navtab.active[data-view="mercado"]') && !document.querySelector('.view.active')) v.classList.add('active');
  }
  heal();
  window.addEventListener('load', function () { heal(); setTimeout(heal, 600); setTimeout(heal, 2000); });
})();
