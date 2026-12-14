/* =====================================================================
   solana-verify.js — verificação de token e liquidez na Solana (sem UI)
   Carregue ANTES do solana.js:
       <script src="solana-verify.js"></script>
       <script src="solana.js"></script>

   O que faz (tudo no navegador, sem backend):
     1) audit(mint)      -> lê o mint on-chain (RPC): existe? SPL ou Token-2022? decimais,
                            supply, mint/freeze authority e extensões do Token-2022
                            (transferFee, transferHook, permanentDelegate, pausable…)
     2) liquidity(mints) -> preço, liquidez (USD) e volume 24h. Fonte 1: GeckoTerminal;
                            fonte 2 (fallback): DexScreener. Lotes de 30 mints.
     3) jupiterMeta(m)   -> metadados da Jupiter (isVerified, audit, liquidez) — opcional
     4) grade(...)       -> junta tudo num veredito: 'ok' | 'warn' | 'bad' + motivos

   Regra de ouro: este arquivo NUNCA decide sozinho que um token é "oficial".
   Oficial = o mint está no catálogo conferido (tokens3.js, verified:true). Aqui só se
   confirma que o endereço do catálogo existe on-chain, é negociável e tem liquidez.

   Ajustes: window.SOLVERIFY_CONFIG = {...} ANTES deste arquivo.
   ===================================================================== */
(function (g) {
  'use strict';
  if (g.SOLVERIFY && g.SOLVERIFY.__v) return;

  var CFG = Object.assign({
    rpcs: [(g.ONSHARE_API_BASE||'') + '/php/solana-rpc.php', 'https://solana.drpc.org', 'https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'], // RPCs públicos costumam dar 403 no navegador: use um seu (Helius, QuickNode, Alchemy) via SOLVERIFY_CONFIG.rpcs
    gecko: 'https://api.geckoterminal.com/api/v2',
    dexscreener: 'https://api.dexscreener.com',
    jupTokens: 'https://lite-api.jup.ag/tokens/v2',
    serverPx: (g.ONSHARE_API_BASE||'') + '/php/pricescall_multi.php', // cache do servidor (aquecido por cron): lido ANTES de ir ao GeckoTerminal/DexScreener; '' desliga
    minLiqUsd: 1000,        // abaixo disso o token é "sem liquidez"
    thinLiqUsd: 25000,      // abaixo disso: aviso de pool raso
    pxTtl: 10 * 60e3,       // cache de preço/liquidez
    auditTtl: 24 * 3600e3,  // cache da auditoria on-chain (muda raramente)
    // programas conhecidos (hooks de programas desconhecidos viram aviso)
    knownHooks: []          // ex.: endereços de transfer-hook que você já auditou
  }, g.SOLVERIFY_CONFIG || {});

  var PROG = {
    spl: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    t22: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
  };

  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  /* cache simples em localStorage (sobrevive a reload) */
  var LS = 'onshare-solverify-v1', C = { audit: {}, px: {} };
  try { var _s = JSON.parse(localStorage.getItem(LS) || '{}'); C.audit = _s.audit || {}; C.px = _s.px || {}; } catch (e) { /* storage indisponível */ }
  function save() { try { localStorage.setItem(LS, JSON.stringify(C)); } catch (e) { /* ignore */ } }

  /* ───────────── RPC com fallback ───────────── */
  var _rpcOk = 0;   /* índice do último RPC que respondeu: começa por ele na próxima */
  async function rpc(method, params) {
    var err = null, n = CFG.rpcs.length;
    for (var k = 0; k < n; k++) {
      var i = (_rpcOk + k) % n;
      try {
        var r = await fetch(CFG.rpcs[i], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: method, params: params }) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        var j = await r.json(); if (j.error) throw new Error(j.error.message || 'erro RPC');
        _rpcOk = i; return j.result;
      } catch (e) { err = e; }
    }
    throw new Error('RPC Solana indisponível (todos recusaram — configure um RPC próprio em SOLVERIFY_CONFIG.rpcs): ' + (err && err.message));
  }

  /* ───────────── 1) auditoria on-chain do mint ───────────── */
  /* extensões do Token-2022 que mudam o que o usuário recebe/pode fazer */
  var EXT_RISK = {
    transferFeeConfig: ['warn', 'cobra taxa em toda transferência'],
    transferHook: ['warn', 'executa programa externo a cada transferência'],
    permanentDelegate: ['info', 'emissor pode mover/queimar saldo (comum em RWA regulado)'],
    pausableConfig: ['info', 'emissor pode pausar o token (comum em RWA regulado)'],
    defaultAccountState: ['warn', 'contas novas podem nascer congeladas'],
    nonTransferable: ['bad', 'token não transferível'],
    confidentialTransferMint: ['info', 'transferências confidenciais habilitadas'],
    scaledUiAmountConfig: ['info', 'saldo exibido é escalado (ajuste de dividendos/splits)'],
    interestBearingConfig: ['info', 'saldo exibido acumula juros'],
    mintCloseAuthority: ['info', 'mint pode ser fechado'],
    metadataPointer: null, tokenMetadata: null, groupPointer: null, groupMemberPointer: null, tokenGroup: null, tokenGroupMember: null
  };

  function parseMint(acc) {
    if (!acc) return { exists: false };
    var info = acc.data && acc.data.parsed && acc.data.parsed.info;
    var type = acc.data && acc.data.parsed && acc.data.parsed.type;
    if (!info || type !== 'mint') return { exists: true, isMint: false, owner: acc.owner };
    var ext = (info.extensions || []).map(function (e) { return { name: e.extension, state: e.state || {} }; });
    return {
      exists: true, isMint: true, owner: acc.owner,
      program: acc.owner === PROG.t22 ? 'token-2022' : acc.owner === PROG.spl ? 'spl-token' : 'outro',
      decimals: info.decimals, supply: info.supply, init: info.isInitialized !== false,
      mintAuthority: info.mintAuthority || null, freezeAuthority: info.freezeAuthority || null,
      ext: ext
    };
  }

  /* lote de mints -> {mint: auditoria}. Usa cache de 24 h. */
  async function audit(mints, force) {
    mints = [].concat(mints);
    var now = Date.now(), need = mints.filter(function (m) { var c = C.audit[m]; return force || !c || now - c.t > CFG.auditTtl; });
    for (var i = 0; i < need.length; i += 100) {
      var ch = need.slice(i, i + 100), res = await rpc('getMultipleAccounts', [ch, { encoding: 'jsonParsed' }]);
      (res.value || []).forEach(function (a, k) { var p = parseMint(a); p.t = now; C.audit[ch[k]] = p; });
    }
    if (need.length) save();
    var o = {}; mints.forEach(function (m) { o[m] = C.audit[m]; }); return o;
  }

  /* ───────────── 2) preço + liquidez ───────────── */
  async function getJson(url, tries) {
    for (var i = 0; i < (tries || 2); i++) {
      var r = await fetch(url, { headers: { accept: 'application/json' } });
      if (r.status === 429) { await sleep(15000); continue; }
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }
    throw new Error('limite de chamadas (429)');
  }
  async function viaGecko(ch) {
    var j = await getJson(CFG.gecko + '/networks/solana/tokens/multi/' + ch.join(',')), o = {};
    ((j && j.data) || []).forEach(function (x) {
      var a = x.attributes || {}; if (!a.address) return;
      o[a.address] = { px: +a.price_usd || 0, liq: +a.total_reserve_in_usd || 0, vol: +((a.volume_usd || {}).h24) || 0, src: 'gecko' };
    });
    return o;
  }
  async function viaDex(ch) {
    var j = await getJson(CFG.dexscreener + '/tokens/v1/solana/' + ch.join(',')), o = {};
    (Array.isArray(j) ? j : []).forEach(function (p) {
      var b = p.baseToken && p.baseToken.address; if (!b || ch.indexOf(b) < 0) return;
      var x = o[b] || (o[b] = { px: 0, liq: 0, vol: 0, src: 'dexscreener', dexes: {} }), liq = +((p.liquidity || {}).usd) || 0;
      x.liq += liq; x.vol += +((p.volume || {}).h24) || 0;
      if (liq >= (x.best || 0)) { x.best = liq; x.px = +p.priceUsd || x.px; }
      if (p.dexId) x.dexes[p.dexId] = 1;
    });
    return o;
  }
  /* lê o cache do servidor (pricescall_multi.php): 1 chamada por 60 mints, sem limite de 429 no navegador */
  async function viaServer(mints) {
    var o = {};
    if (!CFG.serverPx) return o;
    for (var i = 0; i < mints.length; i += 60) {
      var part = mints.slice(i, i + 60);
      try {
        var r = await fetch(CFG.serverPx + '?i=' + encodeURIComponent(part.map(function (m) { return 'solana:' + m; }).join(',')), { cache: 'no-store' });
        if (!r.ok) continue;
        var j = await r.json(), it = (j && j.items) || {};
        part.forEach(function (m) {
          var x = it['solana:' + m];
          if (x && x.usd > 0) o[m] = { px: +x.usd, liq: +x.reserve_usd || 0, vol: +x.vol24_usd || 0, src: 'servidor' };
        });
      } catch (e) { /* servidor fora: cai para GeckoTerminal/DexScreener */ }
    }
    return o;
  }
  /* devolve {mint:{px,liq,vol,src}}; tenta GeckoTerminal e completa o que faltar com DexScreener */
  async function liquidity(mints, force) {
    mints = [].concat(mints);
    var now = Date.now(), need = mints.filter(function (m) { var c = C.px[m]; return force || !c || now - c.t > CFG.pxTtl; });
    var srv = await viaServer(need);
    need.forEach(function (m) { if (srv[m]) { srv[m].t = now; C.px[m] = srv[m]; } });
    need = need.filter(function (m) { return !srv[m]; });   // só o que o servidor não tinha vai ao GeckoTerminal/DexScreener
    for (var i = 0; i < need.length; i += 30) {
      var ch = need.slice(i, i + 30), got = {};
      try { got = await viaGecko(ch); } catch (e) { /* tenta DexScreener */ }
      var miss = ch.filter(function (m) { return !got[m] || !(got[m].px > 0); });
      if (miss.length) { try { var d = await viaDex(miss); miss.forEach(function (m) { if (d[m]) got[m] = d[m]; }); } catch (e) { /* sem fallback */ } }
      ch.forEach(function (m) { var x = got[m] || { px: 0, liq: 0, vol: 0, src: '' }; x.t = now; C.px[m] = x; });
      if (i + 30 < need.length) await sleep(2300);
    }
    save();
    var o = {}; mints.forEach(function (m) { o[m] = C.px[m] || { px: 0, liq: 0, vol: 0, src: '' }; }); return o;
  }

  /* ───────────── 3) metadados da Jupiter (opcional, nunca bloqueia) ───────────── */
  async function jupiterMeta(mint) {
    try {
      var j = await getJson(CFG.jupTokens + '/search?query=' + encodeURIComponent(mint), 1);
      var t = (Array.isArray(j) ? j : []).filter(function (x) { return x && (x.id === mint || x.address === mint); })[0];
      if (!t) return null;
      var a = t.audit || {};
      return { verified: !!(t.isVerified || (t.tags || []).indexOf('verified') > -1), organicScore: t.organicScore != null ? +t.organicScore : null,
        mintAuthorityDisabled: a.mintAuthorityDisabled, freezeAuthorityDisabled: a.freezeAuthorityDisabled, liquidity: +t.liquidity || 0 };
    } catch (e) { return null; }
  }

  /* ───────────── 4) veredito ───────────── */
  /* a = auditoria, l = liquidez, official = true se o mint está no catálogo conferido.
     Devolve {level:'ok'|'warn'|'bad', reasons:[...], flags:[...]} */
  function grade(a, l, official) {
    var level = 'ok', reasons = [], flags = [];
    var bump = function (lv, msg) { if (lv === 'bad' || (lv === 'warn' && level === 'ok')) level = lv; if (lv !== 'info') reasons.push(msg); else flags.push(msg); };
    if (!a || !a.exists) return { level: 'bad', reasons: ['mint não existe na Solana'], flags: [] };
    if (!a.isMint) return { level: 'bad', reasons: ['endereço não é um mint de token'], flags: [] };
    if (!a.init) bump('bad', 'mint não inicializado');
    if (a.program === 'outro') bump('bad', 'mint pertence a programa desconhecido');
    if (!official) bump('warn', 'mint fora do catálogo conferido');
    /* autoridades: em RWA regulado são esperadas; em token "solto" são risco */
    if (a.mintAuthority) { if (official) flags.push('emissor pode criar novas unidades (esperado em RWA)'); else bump('warn', 'mint authority ativa'); }
    if (a.freezeAuthority) { if (official) flags.push('emissor pode congelar contas (esperado em RWA)'); else bump('warn', 'freeze authority ativa'); }
    (a.ext || []).forEach(function (e) {
      var r = EXT_RISK[e.name]; if (!r) return;
      if (e.name === 'transferHook') {
        var pid = e.state && e.state.programId;
        if (pid && CFG.knownHooks.indexOf(pid) > -1) { flags.push('transfer hook conhecido'); return; }
        if (!pid) return; /* hook sem programa = inativo */
      }
      if (e.name === 'transferFeeConfig') {
        var f = e.state && (e.state.newerTransferFee || e.state.olderTransferFee), bps = f ? +f.transferFeeBasisPoints : 0;
        if (!(bps > 0)) return; /* taxa zerada = sem efeito */
        bump(bps >= 300 ? 'bad' : 'warn', 'taxa de transferência de ' + (bps / 100) + '%'); return;
      }
      bump(r[0], r[1]);
    });
    if (l) {
      if (!(l.px > 0) || !(l.liq >= CFG.minLiqUsd)) bump('bad', l.px > 0 ? 'liquidez abaixo de US$ ' + CFG.minLiqUsd : 'sem pool indexado');
      else if (l.liq < CFG.thinLiqUsd) bump('warn', 'pool raso (US$ ' + Math.round(l.liq) + ')');
    }
    return { level: level, reasons: reasons, flags: flags };
  }

  /* atalho: audit + liquidity + grade para uma lista de itens {mint, official} */
  async function inspect(items, force) {
    var mints = items.map(function (i) { return i.mint; });
    var A = await audit(mints, force), L = await liquidity(mints, force), out = {};
    items.forEach(function (i) { out[i.mint] = Object.assign({ audit: A[i.mint], liq: L[i.mint] }, grade(A[i.mint], L[i.mint], i.official !== false)); });
    return out;
  }

  g.SOLVERIFY = {
    __v: '1.0.0', CFG: CFG, PROG: PROG, rpc: rpc,
    audit: audit, liquidity: liquidity, jupiterMeta: jupiterMeta, grade: grade, inspect: inspect,
    cachedLiquidity: function (m) { return C.px[m] || null; },
    cachedAudit: function (m) { return C.audit[m] || null; }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = g.SOLVERIFY;
})(typeof window !== 'undefined' ? window : globalThis);