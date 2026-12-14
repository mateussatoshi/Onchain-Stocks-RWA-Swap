/* =============================================================================
   MULTIPLICADOR DE AÇÕES POR TOKEN (Prioridade 1 da análise da Ondo)
   Tokens "on" da Ondo são total return trackers: reinvestem dividendos, então 1 token = `mult` ações
   e o preço do token diverge do da ação por design. Sem este ajuste o prêmio/desconto fica distorcido.
   MÓDULO ISOLADO (não mexe em swap/carteira). API pública (síncrona, lê só cache; o carregamento é assíncrono):
     __stMultNeeded(addr)         true se o token é de um emissor que precisa de multiplicador (OSH_MULT.issuers)
     __stMult(addr)               {mult, src:'onchain'|'manual', asOf} ou null  → null = NÃO mostrar prêmio
     __stMultLoad([addr, ...])    lê on-chain o que falta; se algo mudar, repinta Mercado, Portfólio e detalhe
     __stMultEq(addr, issuer, q)  equivalente em ações (Portfólio)      __stMultEqHtml(eq)  linha "≈ X ações"
     __stMultCard(addr)           [ícone, rótulo, valor] do mini-card do detalhe, ou []
     __stMultNote(addr)           nota explicativa do detalhe, ou ''
   Fontes, nesta ordem: 1) leitura on-chain (OSH_MULT.fn)  2) tabela manual (OSH_MULT.manual). NUNCA estima.
   PENDENTE: o nome da função do contrato NÃO está confirmado (ver docs.ondo.finance/addresses).
   Enquanto OSH_MULT.fn for null, só vale a tabela manual (vazia por padrão) e o prêmio fica oculto nos tokens Ondo.
     Exemplo da tabela manual:  OSH_MULT.manual = { '0xEndereçoDoToken': { mult: 1.0234, asOf: '2026-10-10' } }
   Solana e BNB (OSH_MULT.walletAdjusted): carteiras compatíveis já exibem o saldo ajustado; no Portfólio o
   equivalente em ações NÃO é calculado nessas redes, para não contar a correção duas vezes.
   ========================================================================= */
(function () {
  'use strict';
  var CFG = window.OSH_MULT = window.OSH_MULT || {};
  if (!CFG.issuers) CFG.issuers = ['ondo'];
  if (!('fn' in CFG)) CFG.fn = null;                    /* ex.: 'nomeDaFuncao' (sem parênteses) quando confirmado */
  if (CFG.decimals == null) CFG.decimals = 18;          /* escala do valor retornado pela função (confirmar junto com o nome) */
  if (!CFG.walletAdjusted) CFG.walletAdjusted = ['solana', 'bnb'];
  if (!CFG.manual) CFG.manual = {};
  var TTL = 3600000, oc = {};

  function low(a) { return String(a || '').toLowerCase(); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function okNum(n) { return typeof n === 'number' && isFinite(n) && n > 0; }
  function fmt(n) { return n.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 6 }); }

  function tok(addr) {
    var a = low(addr), L = (window.RWA && window.RWA.tokens) || [];
    if (!a) return null;
    for (var i = 0; i < L.length; i++) if (low(L[i].address) === a) return L[i];
    return null;
  }
  function needed(addr) { var t = tok(addr); return !!t && CFG.issuers.indexOf(t.issuer) >= 0; }
  function manual(k) {
    var ks = Object.keys(CFG.manual);
    for (var i = 0; i < ks.length; i++) if (low(ks[i]) === k) return CFG.manual[ks[i]];
    return null;
  }
  function get(addr) {
    var k = low(addr), e = oc[k];
    if (e && okNum(e.mult) && Date.now() - e.t < TTL * 6) return { mult: e.mult, src: 'onchain', t: e.t };
    var m = manual(k);
    if (m && okNum(+m.mult)) return { mult: +m.mult, src: 'manual', asOf: m.asOf || '' };
    return null;
  }
  function srcTxt(m) { return m.src === 'onchain' ? 'lido on-chain' : 'tabela manual' + (m.asOf ? ' de ' + m.asOf : ''); }
  function valHtml(addr) { var m = get(addr); return m ? esc(fmt(m.mult)) + ' <small>(' + esc(srcTxt(m)) + ')</small>' : (I18N.t("js.unavailable")); }

  /* ---------- leitura on-chain (só roda com OSH_MULT.fn definido) ---------- */
  function selector() {
    try {
      var u = window.Web3 && window.Web3.utils, f = u && (u.keccak256 || u.sha3), h = f ? f(CFG.fn + '()') : null;
      return h ? String(h).slice(0, 10) : null;
    } catch (e) { return null; }
  }
  function ethCall(chKey, to, data) {
    var C = (window.RWA && window.RWA.chains && window.RWA.chains[chKey]) || {};
    var L = (C.rpcs || []).filter(function (u) { return typeof u === 'string'; });
    function next() {
      var u = L.shift();
      if (!u) return Promise.resolve(null);
      return fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: to, data: data }, 'latest'] }), signal: AbortSignal.timeout(8000) })
        .then(function (r) { return r.json(); })
        .then(function (j) { return j && typeof j.result === 'string' && /^0x[0-9a-fA-F]{64}/.test(j.result) ? j.result : next(); })
        .catch(next);
    }
    return next();
  }
  function update() {
    try { document.querySelectorAll('span[data-stmult]').forEach(function (el) { el.innerHTML = valHtml(el.getAttribute('data-stmult')); }); } catch (e) {}
    try { if (typeof window.cmpPremiumRefresh === 'function') window.cmpPremiumRefresh(); } catch (e) {}
    try { if (typeof window.__pfRepaint === 'function') window.__pfRepaint(); } catch (e) {}
  }
  function load(addrs) {
    if (!CFG.fn) return Promise.resolve(false);
    var sel = selector();
    if (!sel) return Promise.resolve(false);
    var seen = {}, jobs = [], changed = false;
    (addrs || []).forEach(function (a) {
      var k = low(a);
      if (!k || seen[k]) return;
      seen[k] = 1;
      var t = tok(a);
      if (!t || CFG.issuers.indexOf(t.issuer) < 0 || !/^0x[0-9a-fA-F]{40}$/.test(t.address)) return;
      var e = oc[k];
      if (e && Date.now() < e.next) return;
      oc[k] = { mult: e && e.mult, t: e && e.t, next: Date.now() + 30000 };   /* evita leitura repetida enquanto esta roda */
      jobs.push(ethCall(t.chain, t.address, sel).then(function (res) {
        var v = res ? Number(BigInt(res.slice(0, 66))) / Math.pow(10, CFG.decimals) : NaN;
        if (okNum(v)) { if (!e || e.mult !== v) changed = true; oc[k] = { mult: v, t: Date.now(), next: Date.now() + TTL }; }
        else oc[k].next = Date.now() + 60000;
      }).catch(function () { oc[k].next = Date.now() + 60000; }));
    });
    return Promise.all(jobs).then(function () { if (changed) update(); return changed; });
  }

  /* ---------- peças de interface ---------- */
  window.__stMultNeeded = needed;
  window.__stMult = get;
  window.__stMultLoad = load;
  window.__stMultCard = function (addr) {
    if (!needed(addr)) return [];
    load([addr]);
    return [['fa-clone', (I18N.t("js.shares_per_token_2")), '<span data-stmult="' + esc(addr) + '">' + valHtml(addr) + '</span>']];
  };
  window.__stMultNote = function (addr) {
    if (!needed(addr)) return '';
    return ("<p class=\"pfx-note\">"+I18N.t("js.this_token_reinvests_dividends_1_2")+" ") +
      (I18N.t("js.the_premium_discount_is_calculated")+"</p>");
  };
  window.__stMultEq = function (addr, issuer, qty) {
    if (CFG.issuers.indexOf(issuer) < 0) return null;
    var t = tok(addr);
    if (!t) return { na: (I18N.t("js.couldn_t_identify_the_token")) };
    if (CFG.walletAdjusted.indexOf(t.chain) >= 0) return { na: (I18N.t("js.on_this_network_wallets_can")) };
    var m = get(addr);
    if (!m) return { na: (I18N.t("js.multiplier_unavailable_right_now")) };
    return { shares: qty * m.mult, mult: m.mult, src: srcTxt(m) };
  };
  window.__stMultEqHtml = function (eq) {
    if (!eq) return '';
    if (eq.na) return '<br><small title="' + esc(eq.na) + ("\">"+I18N.t("js.shares")+"</small>");
    return '<br><small title="' + esc('1 token = ' + fmt(eq.mult) + (" "+I18N.t("js.shares_2")) + eq.src + ')') + '">≈ ' +
      eq.shares.toLocaleString('pt-BR', { maximumFractionDigits: 3 }) + (" "+I18N.t("js.shares_3")+"</small>");
  };
})();
