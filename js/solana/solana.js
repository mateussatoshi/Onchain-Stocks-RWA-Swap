/* =====================================================================
   solana.js v2 — núcleo da Solana para o Onshare (SEM interface)
   A interface é o MESMO card das redes EVM (#bscSwapCard): o script de swap
   do HTML chama este módulo quando a rede "Solana" está selecionada.

   Ordem de carga:
       <script src="tokens3.js"></script>
       <script>window.SOL_CONFIG={manual:true};</script>
       <script src="solana-verify.js"></script>
       <script src="solana.js"></script>

   Fluxo de cada token (catálogo = RWA.tokens com chain "solana"):
     1) SOLVERIFY.audit      mint existe on-chain? SPL/Token-2022? authorities/extensões
     2) SOLVERIFY.liquidity  preço + liquidez (GeckoTerminal, fallback DexScreener)
     3) compra de teste      US$ testUsd em USDC -> token pela Jupiter; precisa render
                             >= minRatio do que o preço de referência prometia
     Só aparece no card quem não reprovou. Resultado fica em cache (3 h ok / 1 h falha).

   Cotação e rota: Jupiter Swap API v1 (agrega Raydium, Orca, Meteora…).
   Execução: carteira (Phantom/Solflare/Backpack) + @solana/web3.js (CDN, sob demanda).
   ===================================================================== */
(function (g) {
  'use strict';
  if (g.SOL && g.SOL.__v) return;

  var CFG = Object.assign({
    jupiter: 'https://lite-api.jup.ag/swap/v1',   // com chave: 'https://api.jup.ag/swap/v1' + jupiterKey
    jupiterKey: '',
    web3Cdn: [
      'https://cdn.jsdelivr.net/npm/@solana/web3.js@1.98.4/lib/index.iife.min.js',
      'https://cdn.jsdelivr.net/npm/@solana/web3.js@1.95.8/lib/index.iife.min.js'
    ],
    testUsd: 50,          // compra de teste
    minRatio: 0.7,        // precisa render >= 70% do esperado pelo preço de referência
    minLiqUsd: 1000,      // abaixo disso nem tenta cotar
    ttlOk: 3 * 3600e3,    // quem passou é reconferido a cada 3 h
    ttlNo: 3600e3,        // quem falhou, a cada 1 h
    slippageBps: 100,
    guardWarn: 0.15, guardBlock: 0.30,   // mesmos limites do priceGuard dos outros swaps
    explorer: 'https://solscan.io',
    scanDelayMs: 1200, scanConcurrency: 3,
    autoScan: true,       // varre o catálogo em segundo plano na 1ª vez que a rede Solana é aberta
    manual: true
  }, g.SOL_CONFIG || {});

  var MINT = {
    SOL: 'So11111111111111111111111111111111111111112',
    USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
  };
  var PAY = {
    SOL: { sym: 'SOL', mint: MINT.SOL, dec: 9 },
    USDC: { sym: 'USDC', mint: MINT.USDC, dec: 6, usd: 1 },
    USDT: { sym: 'USDT', mint: MINT.USDT, dec: 6, usd: 1 }
  };
  var ISSUER = { ondo: 'Ondo', xstocks: 'xStocks', backpack: 'Backpack', outros: 'Outros' };
  var V = function () { return g.SOLVERIFY || null; };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  /* ───────────── estado persistente ───────────── */
  var LS = 'onshare-sol-v2', ST = { scan: {} }, ver = 0, _lsn = [];
  try { ST.scan = (JSON.parse(localStorage.getItem(LS) || '{}').scan) || {}; } catch (e) { /* storage indisponível */ }
  function save() { try { localStorage.setItem(LS, JSON.stringify(ST)); } catch (e) { /* ignore */ } }
  var _tm = 0;
  function changed() { ver++; clearTimeout(_tm); _tm = setTimeout(function () { _lsn.forEach(function (f) { try { f(); } catch (e) { /* ignore */ } }); }, 400); }

  /* ───────────── unidades (BigInt, sem float) ───────────── */
  function toUnits(s, d) {
    s = String(s).trim().replace(',', '.');
    if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') throw new Error('valor inválido');
    var p = s.split('.'), f = ((p[1] || '') + new Array(d + 1).join('0')).slice(0, d);
    return BigInt(p[0] || '0') * (10n ** BigInt(d)) + BigInt(f || '0');
  }
  function fromUnits(v, d) {
    var s = BigInt(v).toString().padStart(d + 1, '0'), i = s.slice(0, s.length - d), f = s.slice(s.length - d).replace(/0+$/, '');
    return f ? i + '.' + f : i;
  }

  /* ───────────── catálogo (tokens3.js) ───────────── */
  var _cat = null;
  function catalog() {
    if (_cat) return _cat;
    var R = g.RWA; if (!R || !R.tokens) return [];
    var seen = {}; _cat = [];
    R.tokens.forEach(function (t) {
      if (t.chain !== 'solana' || t.swap === false || !t.address || seen[t.address]) return;
      seen[t.address] = 1;
      _cat.push({ id: t.id, ticker: t.ticker, symbol: t.symbol, name: t.name, issuer: t.issuer, mint: t.address, cls: t.cls, logo: t.logoUrl, official: !!t.verified });
    });
    return _cat;
  }
  function byMint(m) { return catalog().filter(function (t) { return t.mint === m; })[0] || null; }

  /* decimais: vem da auditoria on-chain (SPL e Token-2022) */
  var DEC = { };
  DEC[MINT.SOL] = 9; DEC[MINT.USDC] = 6; DEC[MINT.USDT] = 6;
  async function decimalsOf(mints) {
    var need = mints.filter(function (m) { return DEC[m] == null; });
    if (need.length) {
      if (!V()) throw new Error('solana-verify.js não carregado');
      var a = await V().audit(need);
      need.forEach(function (m) { if (a[m] && a[m].isMint) DEC[m] = a[m].decimals; });
    }
    var o = {}; mints.forEach(function (m) { if (DEC[m] != null) o[m] = DEC[m]; }); return o;
  }
  async function refPrices(mints, force) { return V() ? V().liquidity(mints, force) : {}; }
  async function usdOf(mint) {
    if (PAY.USDC.mint === mint || PAY.USDT.mint === mint) return 1;
    var r = await refPrices([mint]); return r[mint] ? r[mint].px : 0;
  }

  /* ───────────── Jupiter ───────────── */
  async function jfetch(path, opt) {
    var h = { accept: 'application/json' }; if (CFG.jupiterKey) h['x-api-key'] = CFG.jupiterKey;
    if (opt && opt.body) h['content-type'] = 'application/json';
    for (var i = 0; i < 3; i++) {
      var r = await fetch(CFG.jupiter + path, Object.assign({ headers: h }, opt || {}));
      if (r.status === 429) { await sleep(1500 * (i + 1)); continue; }
      var t = await r.text(), j = null; try { j = JSON.parse(t); } catch (e) { /* não é JSON */ }
      if (!r.ok) throw new Error((j && (j.error || j.message)) || ('Jupiter HTTP ' + r.status));
      return j;
    }
    throw new Error('Jupiter: limite de requisições (429). Use uma chave em SOL_CONFIG.jupiterKey.');
  }
  function quote(inMint, outMint, amountRaw, slipBps) {
    var q = new URLSearchParams({ inputMint: inMint, outputMint: outMint, amount: String(amountRaw), slippageBps: String(slipBps != null ? slipBps : CFG.slippageBps), restrictIntermediateTokens: 'true' });
    return jfetch('/quote?' + q.toString());
  }
  function routeLabels(q) { var s = {}; (q.routePlan || []).forEach(function (r) { var l = r.swapInfo && r.swapInfo.label; if (l) s[l] = 1; }); return Object.keys(s); }
  var noRoute = function (e) { return /Could not find any route|COULD_NOT_FIND|TOKEN_NOT_TRADABLE|No routes|not tradable/i.test(String((e && e.message) || e)); };

  /* ───────────── verificação (audit + liquidez + compra de teste) ───────────── */
  function status(mint) {
    var s = ST.scan[mint]; if (!s) return null;
    return Date.now() - s.t > (s.ok ? CFG.ttlOk : CFG.ttlNo) * 2 ? null : s;
  }
  function setRec(mint, rec) { ST.scan[mint] = rec; save(); changed(); return rec; }
  async function verify(tok, force) {
    var mint = tok.mint || tok.address, prev = status(mint);
    if (!force && prev && Date.now() - prev.t < (prev.ok ? CFG.ttlOk : CFG.ttlNo)) return prev;
    var rec = { t: Date.now(), ok: false, level: 'bad', ratio: null, px: 0, liq: 0, why: '', flags: [], routes: [] };
    try {
      if (!V()) throw new Error('solana-verify.js não carregado');
      var I = (await V().inspect([{ mint: mint, official: tok.official !== false }], force))[mint];
      rec.px = I.liq.px; rec.liq = I.liq.liq; rec.level = I.level; rec.flags = I.flags;
      if (I.audit && I.audit.isMint) DEC[mint] = I.audit.decimals;
      /* reprovação on-chain/liquidez: nem gasta cotação */
      var hard = !I.audit || !I.audit.isMint || I.level === 'bad';
      if (hard) { rec.why = I.reasons.join(' · ') || 'reprovado na auditoria'; return setRec(mint, rec); }
      var d = DEC[mint], q = await quote(MINT.USDC, mint, toUnits(String(CFG.testUsd), 6), 300);
      var got = Number(fromUnits(q.outAmount, d)); rec.routes = routeLabels(q);
      if (!(got > 0)) rec.why = 'Jupiter devolveu 0';
      else if (!(rec.px > 0)) { rec.ok = true; rec.why = 'cotou, mas sem preço de referência'; }
      else {
        rec.ratio = +(got / (CFG.testUsd / rec.px)).toFixed(3); rec.ok = rec.ratio >= CFG.minRatio;
        rec.why = (rec.ok ? 'ok' : 'rendeu só ' + Math.round(rec.ratio * 100) + '% do esperado') + (rec.routes.length ? ' · ' + rec.routes.join(' + ') : '');
      }
      if (rec.ok && I.level === 'warn') rec.why += ' · atenção: ' + I.reasons.join(', ');
    } catch (e) { rec.why = noRoute(e) ? 'sem rota na Jupiter' : String((e && e.message) || e).slice(0, 90); }
    return setRec(mint, rec);
  }

  var _stop = false, _scanning = false, _prog = null;
  /* varre o catálogo: 1) liquidez em lotes  2) auditoria on-chain  3) compra de teste só de quem tem liquidez */
  async function scanAll(onProg) {
    if (_scanning) return summary();
    _scanning = true; _stop = false;
    var cat = catalog(), n = 0, ok = 0;
    var p = function (msg) { _prog = { done: n, total: cat.length, ok: ok, msg: msg, running: true }; if (onProg) onProg(_prog); changed(); };
    try {
      if (!V()) throw new Error('solana-verify.js não carregado');
      p('lendo preços e liquidez…');
      var px = await V().liquidity(cat.map(function (t) { return t.mint; }));
      var cand = cat.filter(function (t) { var r = px[t.mint]; return r && r.px > 0 && r.liq >= CFG.minLiqUsd; });
      cat.forEach(function (t) {
        if (cand.indexOf(t) >= 0) return;
        var r = px[t.mint] || { px: 0, liq: 0 };
        ST.scan[t.mint] = { t: Date.now(), ok: false, level: 'bad', ratio: null, px: r.px, liq: r.liq, flags: [], routes: [], why: r.px > 0 ? 'liquidez < US$ ' + CFG.minLiqUsd : 'sem pool indexado' };
      });
      save(); n = cat.length - cand.length; p('auditando mints on-chain…');
      await V().audit(cand.map(function (t) { return t.mint; }));
      var q = cand.slice(), workers = [];
      for (var w = 0; w < CFG.scanConcurrency; w++) workers.push((async function () {
        while (q.length && !_stop) { var t = q.shift(), s = await verify(t, true); n++; if (s.ok) ok++; p(t.symbol); await sleep(CFG.scanDelayMs); }
      })());
      await Promise.all(workers); save();
      p(_stop ? 'parado' : 'concluído');
    } catch (e) { p('erro: ' + String((e && e.message) || e).slice(0, 80)); }
    _scanning = false; _prog = Object.assign({}, _prog, { running: false }); changed();
    return summary();
  }
  function stopScan() { _stop = true; }
  var _auto = false;
  function autoScan() {
    if (_auto || !CFG.autoScan || !catalog().length) return; _auto = true;
    var s = summary(); if (s.unknown === 0) return;
    scanAll().catch(function () { /* segue sem a varredura */ });
  }
  function summary() {
    var c = catalog(), s = { total: c.length, ok: 0, no: 0, unknown: 0, running: _scanning };
    c.forEach(function (t) { var x = status(t.mint); if (!x) s.unknown++; else if (x.ok) s.ok++; else s.no++; }); return s;
  }

  /* lista para o card: só quem não reprovou. Ordem: liquidez verificada primeiro. Identidade estável por mint. */
  var _tk = {}, _lst = null, _lstVer = -1;
  function tokens() {
    if (_lst && _lstVer === ver) return _lst;
    var out = [];
    catalog().forEach(function (t) {
      var s = status(t.mint); if (s && !s.ok) return;           /* reprovado: some do card */
      var o = _tk[t.mint] || (_tk[t.mint] = { address: t.mint });
      Object.assign(o, { ticker: t.ticker, symbol: t.symbol, name: t.name, issuer: t.issuer, logoUrl: t.logo, cls: t.cls, chain: 'solana', mint: t.mint,
        route: {}, official: t.official, solStatus: s ? (s.ok ? 'ok' : 'no') : 'pending', solLiq: s ? s.liq : 0, solPx: s ? s.px : 0, solWhy: s ? s.why : 'verificando…', solFlags: s ? s.flags : [], solRoutes: s ? s.routes : [] });
      out.push(o);
    });
    out.sort(function (a, b) {
      var ra = a.solStatus === 'ok' ? 1 : 0, rb = b.solStatus === 'ok' ? 1 : 0;
      return rb - ra || (b.solLiq || 0) - (a.solLiq || 0) || String(a.symbol).localeCompare(String(b.symbol));
    });
    _lst = out; _lstVer = ver; return out;
  }
  function hiddenCount() { var n = 0; catalog().forEach(function (t) { var s = status(t.mint); if (s && !s.ok) n++; }); return n; }

  /* ───────────── guarda de preço (mesma regra do priceGuard dos outros swaps) ───────────── */
  function guard(usdIn, usdOut) {
    if (!(usdIn > 0) || !(usdOut >= 0)) return { known: false, ok: true };
    var dev = 1 - usdOut / usdIn;
    return { known: true, ok: dev <= CFG.guardBlock, warn: dev > CFG.guardWarn, pct: Math.max(0, dev * 100) };
  }

  /* ───────────── carteira + execução ───────────── */
  var W = { p: null, pk: '', type: '' };   // type: 'injected' (extensão/navegador da carteira) | 'wc' (QR / app via WalletConnect)
  var B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function b58dec(str) {
    var bytes = [0];
    for (var i = 0; i < str.length; i++) {
      var c = B58.indexOf(str[i]); if (c < 0) throw new Error('assinatura inválida');
      for (var j = 0; j < bytes.length; j++) bytes[j] *= 58; bytes[0] += c;
      var carry = 0; for (var k = 0; k < bytes.length; k++) { bytes[k] += carry; carry = bytes[k] >> 8; bytes[k] &= 255; }
      while (carry) { bytes.push(carry & 255); carry >>= 8; }
    }
    for (var z = 0; z < str.length && str[z] === '1'; z++) bytes.push(0);
    return Uint8Array.from(bytes.reverse());
  }
  function b64enc(u8) { var s = ''; for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); }
  function provider() {
    return (g.phantom && g.phantom.solana && g.phantom.solana.isPhantom && g.phantom.solana) ||
      (g.solflare && g.solflare.isSolflare && g.solflare) || (g.backpack && g.backpack.solana) || (g.solana || null);
  }
  function bindWallet(p) {
    if (!p || !p.on || p.__onsh) return; p.__onsh = 1;
    p.on('accountChanged', function (pk) { W.pk = pk ? pk.toString() : ''; changed(); });
    p.on('disconnect', function () { W.pk = ''; changed(); });
  }
  function withTimeout(pr, ms, msg) { return new Promise(function (ok, no) { var t = setTimeout(function () { no(new Error(msg)); }, ms); pr.then(function (v) { clearTimeout(t); ok(v); }, function (e) { clearTimeout(t); no(e); }); }); }
  function diag() {
    var p = provider(), wc = g.ArcWalletSol;
    return { injected: !!p, phantom: !!(g.phantom && g.phantom.solana), solflare: !!g.solflare, backpack: !!g.backpack, windowSolana: !!g.solana,
      arcWalletSolLoaded: !!wc, wcConfigured: !!(wc && wc.available()), account: W.pk || null, type: W.type || null };
  }
  // lembra que a última conexão foi por WalletConnect, para o reload não trocar pela extensão
  var LS_WC = 'onshare.sol.wc';
  function preferWc(v) { try { if (v === undefined) return g.localStorage.getItem(LS_WC) === '1'; if (v) g.localStorage.setItem(LS_WC, '1'); else g.localStorage.removeItem(LS_WC); } catch (e) { return false; } }
  async function connect(onStage, forceWc) {
    var p = forceWc ? null : provider(), wc = g.ArcWalletSol, st = function (m) { console.info('[sol] ' + m); if (onStage) onStage(m); };
    console.info('[sol] connect()', diag());
    if (p) {   /* extensão ou navegador de carteira: popup direto */
      st('Aguardando a carteira (abra a extensão e aprove)…');
      var r = await withTimeout(p.connect(), 60000, 'A carteira não respondeu em 60 s. Abra/destrave a extensão e tente de novo.'), pk = (r && r.publicKey) || p.publicKey; if (!pk) throw new Error('carteira não devolveu a chave pública');
      W.p = p; W.type = 'injected'; W.pk = pk.toString(); preferWc(false); bindWallet(p); changed(); return W.pk;
    }
    if (wc && wc.available()) {   /* sem carteira no navegador: abre o QR / app via WalletConnect */
      st('Abrindo o QR / apps de carteira…');
      W.pk = await wc.connect(); W.p = null; W.type = 'wc'; preferWc(true); changed(); return W.pk;
    }
    throw new Error(wc ? 'Nenhuma carteira Solana encontrada e o WalletConnect não está configurado (WC_PROJECT_ID).' : 'Nenhuma carteira Solana encontrada e o módulo wallet.js (WalletConnect) não carregou — recarregue a página.');
  }
  async function disconnect() {
    if (W.type === 'wc' && g.ArcWalletSol) { try { await g.ArcWalletSol.disconnect(); } catch (e) { /* já era */ } }
    else if (W.p && W.p.disconnect) { try { await W.p.disconnect(); } catch (e) { /* já era */ } }
    W.p = null; W.pk = ''; W.type = ''; preferWc(false); changed();
  }
  /* reconecta em silêncio: 1) carteira injetada já autorizada  2) sessão WalletConnect salva */
  var _wcBound = false;
  function eager() {
    var wcRestore = function () {
      var wc = g.ArcWalletSol; if (!wc || W.pk) return;
      if (wc.onDisconnect && !_wcBound) { _wcBound = true; wc.onDisconnect(function () { if (W.type === 'wc') { W.pk = ''; W.type = ''; changed(); } }); }
      wc.restore().then(function (pk) { if (pk && !W.pk) { W.pk = pk; W.type = 'wc'; changed(); } else if (!pk) preferWc(false); }).catch(function () { /* sem sessão */ });
    };
    g.addEventListener('arcwalletsol:ready', wcRestore);
    var p = provider();
    if (!p || !p.connect || preferWc()) return wcRestore();
    p.connect({ onlyIfTrusted: true }).then(function (r) { var pk = (r && r.publicKey) || p.publicKey; if (pk) { W.p = p; W.type = 'injected'; W.pk = pk.toString(); bindWallet(p); changed(); } else wcRestore(); }).catch(wcRestore);
  }
  async function balanceOf(mint) {
    if (!W.pk) return null;
    if (mint === MINT.SOL) return BigInt((await V().rpc('getBalance', [W.pk])).value);
    var r = await V().rpc('getTokenAccountsByOwner', [W.pk, { mint: mint }, { encoding: 'jsonParsed' }]), tot = 0n;
    (r.value || []).forEach(function (a) { tot += BigInt(a.account.data.parsed.info.tokenAmount.amount); }); return tot;
  }
  var _w3 = null;
  function loadWeb3() {
    if (g.solanaWeb3) return Promise.resolve(g.solanaWeb3);
    if (_w3) return _w3;
    _w3 = (async function () {
      for (var i = 0; i < CFG.web3Cdn.length; i++) {
        try {
          await new Promise(function (ok, no) { var s = document.createElement('script'); s.src = CFG.web3Cdn[i]; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
          if (g.solanaWeb3) return g.solanaWeb3;
        } catch (e) { /* tenta o próximo CDN */ }
      }
      _w3 = null; throw new Error('não consegui carregar @solana/web3.js (CDN bloqueado?)');
    })();
    return _w3;
  }
  async function swap(q, onStatus) {
    if (!W.pk) await connect();
    var web3 = await loadWeb3();
    var body = { quoteResponse: q, userPublicKey: W.pk, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 1000000, priorityLevel: 'high' } } };
    if (onStatus) onStatus('Montando transação…');
    var s = await jfetch('/swap', { method: 'POST', body: JSON.stringify(body) });
    var raw = Uint8Array.from(atob(s.swapTransaction), function (c) { return c.charCodeAt(0); });
    var tx = web3.VersionedTransaction.deserialize(raw), sig;
    if (onStatus) onStatus(W.type === 'wc' ? 'Aprove no app da carteira (celular)…' : 'Aprove na carteira…');
    if (W.type === 'wc') {
      /* WalletConnect só assina; quem envia é o site. Algumas carteiras devolvem a tx assinada, outras só a assinatura. */
      var res = await g.ArcWalletSol.signTransaction(s.swapTransaction), sb64;
      if (res && res.transaction) sb64 = res.transaction;
      else if (res && res.signature) {
        var idx = tx.message.staticAccountKeys.findIndex(function (k) { return k.toBase58() === W.pk; });
        if (idx < 0 || idx >= tx.message.header.numRequiredSignatures) throw new Error('a conta da carteira não é signatária desta transação');
        tx.signatures[idx] = b58dec(res.signature); sb64 = b64enc(tx.serialize());
      } else throw new Error('a carteira não devolveu a assinatura');
      if (onStatus) onStatus('Enviando para a rede…');
      sig = await V().rpc('sendTransaction', [sb64, { encoding: 'base64', maxRetries: 3 }]);
    } else if (W.p.signAndSendTransaction) { var r = await W.p.signAndSendTransaction(tx); sig = typeof r === 'string' ? r : r.signature; }
    else {
      var signed = await W.p.signTransaction(tx), ser = signed.serialize();
      sig = await V().rpc('sendTransaction', [b64enc(ser), { encoding: 'base64', maxRetries: 3 }]);
    }
    if (onStatus) onStatus('Enviada, confirmando…');
    for (var i = 0; i < 40; i++) {
      await sleep(1800);
      var st = (await V().rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: true }])).value[0];
      if (st && st.err) throw new Error('transação falhou on-chain: ' + JSON.stringify(st.err));
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return sig;
    }
    return sig; /* não confirmou no prazo: pode ter passado; confira no explorer */
  }

  /* ───────────── comparador de rotas (window.rcLive) ───────────── */
  async function rcQuote(ticker, usd) {
    var u = String(ticker || '').toUpperCase(), toks = tokens().filter(function (t) { return String(t.ticker).toUpperCase() === u; });
    var jobs = toks.map(async function (t) {
      var base = { name: (ISSUER[t.issuer] || t.issuer) + ' · Jupiter', chain: 'Solana', col: '#9945ff', v: !!t.official, net: 'solana', addr: t.mint };
      try {
        var d = (await decimalsOf([t.mint]))[t.mint]; if (d == null) return Object.assign(base, { reason: 'mint não encontrado' });
        var q = await quote(MINT.USDC, t.mint, toUnits(String(usd), 6));
        var px = (await refPrices([t.mint]))[t.mint], got = Number(fromUnits(q.outAmount, d));
        if (!(got > 0)) return Object.assign(base, { reason: 'sem liquidez para este valor' });
        var ratio = px && px.px > 0 ? got / (usd / px.px) : null;
        if (ratio != null && 1 - ratio > CFG.guardBlock) return Object.assign(base, { reason: 'pool raso: rende ' + Math.round(ratio * 100) + '% do preço de referência' });
        return Object.assign(base, { got: got, note: routeLabels(q).join(' + ') + ' · cotação Jupiter' });
      } catch (e) { return Object.assign(base, { reason: noRoute(e) ? 'sem rota na Jupiter' : String(e.message).slice(0, 80) }); }
    });
    return Promise.all(jobs);
  }
  function hookRcLive() {
    var tries = 0, iv = setInterval(function () {
      if (typeof g.rcLive === 'function' && !g.rcLive.__sol) {
        clearInterval(iv);
        var orig = g.rcLive;
        g.rcLive = async function (ticker, usd, onPartial) {
          var solJobs = rcQuote(ticker, usd).catch(function () { return []; });
          var res = await orig.apply(this, arguments), extra = await solJobs;
          if (extra.length) { res = res.concat(extra); if (typeof onPartial === 'function') { try { onPartial(res.slice(), res.length); } catch (e) { /* ignore */ } } }
          return res;
        };
        g.rcLive.__sol = 1;
      } else if (++tries > 120) clearInterval(iv);
    }, 500);
  }

  g.__solToUsd = async function (amount) { var p = await usdOf(MINT.SOL); if (!(p > 0)) throw new Error('sem preço do SOL'); return amount * p; };

  g.SOL = {
    __v: '2.0.0', CFG: CFG, MINT: MINT, PAY: PAY, ISSUER: ISSUER,
    ready: function () { return catalog().length > 0; },
    catalog: catalog, tokens: tokens, byMint: byMint, hiddenCount: hiddenCount,
    decimalsOf: decimalsOf, refPrices: refPrices, usdOf: usdOf, quote: quote, routeLabels: routeLabels, noRoute: noRoute,
    verify: verify, scanAll: scanAll, stopScan: stopScan, autoScan: autoScan, progress: function () { return _prog; },
    status: status, summary: summary,
    connect: connect, diag: diag, disconnect: disconnect, account: function () { return W.pk || null; }, balanceOf: balanceOf, swap: swap, rcQuote: rcQuote,
    toUnits: toUnits, fromUnits: fromUnits, guard: guard,
    onChange: function (f) { _lsn.push(f); }
  };
  if (typeof document !== 'undefined') {
    var boot = function () { hookRcLive(); eager(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = g.SOL;
})(typeof window !== 'undefined' ? window : globalThis);