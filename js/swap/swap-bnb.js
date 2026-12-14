(function () {
  'use strict';
  /* ===== Swap · seletor de rede + módulos EVM (BNB: PancakeSwap V2/V3 · Ethereum e Base: Uniswap V2/V3) =====
     Cota todas as rotas que existem on-chain (V3 por tier de fee, V3 via ponte, V2) e executa a MELHOR direto no
     router oficial (swap-evm.js). Nenhum contrato do projeto, sem taxa do app.
     Isolado do módulo da Robinhood (Uniswap V4): não toca em nada dele. Só lê helpers globais do
     script principal (web3, accounts, newContract, getErc20, sendTx, runStep, setStatus, decodeRevert,
     freshDeadline, connectWallet, switchToArcNetwork). Dados de rede/tokens/rotas vêm do tokens2.js. */
  const view = document.getElementById('viewSwapMock');
  if (!view) return;
  const RWA = window.RWA || {};
  let rIdx = 0, rw = null, quoter = null;
  const ZERO = '0x0000000000000000000000000000000000000000';
  /* Perfis por rede: o mesmo card (bsc*) atende BNB (PancakeSwap V3) e Ethereum (Uniswap V3). */
  const PROF = {
    bnb: { chain: 'bnb', venue: 'pancakeV3', native: 'BNB', wrap: 'WBNB', stable: 'USDT', bridge: 'bridgeWbnbUsdt', id: 56, name: 'BNB Smart Chain', explorerName: 'BscScan', label: 'PancakeSwap V3 (BNB Chain)', gasUnit: 'BNB', gasReserve: 3n * 10n ** 15n, bg: '#f0b90b', stBg: '#26a17b', stCh: '₮', nativeName: 'BNB (nativo)', stName: 'Tether USD', issuer: 'bstocks', rpcs: ['https://bsc-dataseed.binance.org/', 'https://bsc-dataseed1.defibit.io/', 'https://bsc-dataseed1.ninicoin.io/', 'https://bsc.publicnode.com'] },
    ethereum: { chain: 'ethereum', venue: 'uniswapV3', native: 'ETH', wrap: 'WETH', stable: 'USDC', bridge: 'bridgeWethUsdc', id: 1, name: 'Ethereum', explorerName: 'Etherscan', label: 'Uniswap V3 (Ethereum)', gasUnit: 'ETH', gasReserve: 5n * 10n ** 15n, bg: '#627eea', stBg: '#2775ca', stCh: '$', nativeName: 'ETH (nativo)', stName: 'USD Coin', needsRouter: false, issuer: null, rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.llamarpc.com', 'https://0xrpc.io/eth', 'https://eth.merkle.io'] },
    base: { chain: 'base', venue: 'uniswapV3', native: 'ETH', wrap: 'WETH', stable: 'USDC', bridge: 'bridgeWethUsdc', id: 8453, name: 'Base', explorerName: 'BaseScan', label: 'Uniswap V3 (Base)', gasUnit: 'ETH', gasReserve: 5n * 10n ** 15n, bg: '#0052ff', stBg: '#2775ca', stCh: '$', nativeName: 'ETH (nativo)', stName: 'USD Coin', needsRouter: false, issuer: null, rpcs: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.llamarpc.com'] }
  };
  // Robinhood Chain: execução pelo SwapRouter02 oficial (V3). O card antigo da Robinhood (V4) continua só cotando.
  PROF.rhx = { chain: 'robinhood', venue: 'uniswapV3', native: 'ETH', wrap: 'WETH', stable: 'USDG', bridge: 'bridgeWethUsdg', id: 4663, name: 'Robinhood Chain', explorerName: 'Explorer', label: 'Uniswap V3 (Robinhood Chain)', gasUnit: 'ETH', gasReserve: 1n * 10n ** 15n, bg: '#00c805', stBg: '#2775ca', stCh: '$', nativeName: 'ETH (nativo)', stName: 'Global Dollar (USDG)', needsRouter: false, issuer: null, discoverAll: true, rpcs: ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com', 'https://rpc-robinhood.globalstake.io', 'https://robinhood-mainnet.gateway.tatum.io', 'https://rpc.nodeflare.app/robinhood/public'] };
  PROF.solana = { chain: 'solana', venue: 'jupiter', sol: true, native: 'SOL', wrap: 'SOL', stable: 'USDC', id: null, name: 'Solana', explorerName: 'Solscan', label: 'Jupiter (Solana)', gasUnit: 'SOL', gasReserve: 3000000n, bg: '#9945ff', stBg: '#2775ca', stCh: '$', nativeName: 'SOL (nativo)', stName: 'USD Coin', rpcs: [] };
  let CK = 'bnb', P = PROF.bnb, BNB, V, LIVE, BSC_ID, RPCS, GAS_RESERVE;
  const isNet = (k) => !!PROF[k];
  const isSol = () => net === 'solana';
  const cfgOf = (k) => RWA.chains && RWA.chains[PROF[k].chain];
  const venueOf = (k) => { const c = cfgOf(k); return c && c.venues && c.venues[PROF[k].venue]; };
  const liveOf = (k) => { if (PROF[k].sol) return !!(window.SOL && SOL.ready()); const c = cfgOf(k), v = venueOf(k); if (!c || !v || c.swapLive !== true) return false; return !!v.quoter; };
  const solTokens = () => (window.SOL ? SOL.tokens() : []);
  const tokensOf = (k) => PROF[k].sol ? solTokens() : (RWA.tokens || []).filter((t) => { const c = cfgOf(k); return t.chain === PROF[k].chain && (!PROF[k].issuer || t.issuer === PROF[k].issuer) && t.swap !== false && (t.route || t.routeDiscover || PROF[k].discoverAll) && c && c.quoteTokens && (!t.route || c.quoteTokens[t.route.quoteSide]); });
  function applyChain(k) {
    CK = k; P = PROF[k]; BNB = cfgOf(k); V = venueOf(k); LIVE = liveOf(k);
    BSC_ID = P.id; GAS_RESERVE = P.gasReserve;
    const own = BNB && Array.isArray(BNB.rpcs) && BNB.rpcs.length ? BNB.rpcs : [];
    RPCS = k === 'bnb' ? P.rpcs : own.concat(P.rpcs.filter((r) => own.indexOf(r) < 0));
    rIdx = 0; rw = null; quoter = null;
  }
  applyChain('bnb');
  const $ = (id) => document.getElementById(id);
  const wraps = () => Array.prototype.slice.call(document.querySelectorAll('.swap-card-wrap'));
  const acct = () => { try { if (net === 'solana') return (window.SOL && SOL.account()) || null; return accounts[0] || null; } catch (e) { return null; } };

  /* ---------------- ABIs mínimas ---------------- */
  const QUOTER_ABI = [
    { inputs: [{ components: [{ name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'amountIn', type: 'uint256' }, { name: 'fee', type: 'uint24' }, { name: 'sqrtPriceLimitX96', type: 'uint160' }], name: 'params', type: 'tuple' }], name: 'quoteExactInputSingle', outputs: [{ name: 'amountOut', type: 'uint256' }, { name: 'sqrtPriceX96After', type: 'uint160' }, { name: 'initializedTicksCrossed', type: 'uint32' }, { name: 'gasEstimate', type: 'uint256' }], stateMutability: 'nonpayable', type: 'function' },
    { inputs: [{ name: 'path', type: 'bytes' }, { name: 'amountIn', type: 'uint256' }], name: 'quoteExactInput', outputs: [{ name: 'amountOut', type: 'uint256' }, { name: 'sqrtPriceX96AfterList', type: 'uint160[]' }, { name: 'initializedTicksCrossedList', type: 'uint32[]' }, { name: 'gasEstimate', type: 'uint256' }], stateMutability: 'nonpayable', type: 'function' }
  ];
  const ERC20_MIN = [
    { inputs: [], name: 'decimals', outputs: [{ name: '', type: 'uint8' }], stateMutability: 'view', type: 'function' },
    { inputs: [{ name: 'a', type: 'address' }], name: 'balanceOf', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' }
  ];

  /* ---------------- leitura na BSC (RPC público, sem carteira) ---------------- */
  function reader() {
    if (!rw) {
      rw = new Web3(new Web3.providers.HttpProvider(RPCS[rIdx]));
      quoter = new rw.eth.Contract(QUOTER_ABI, V.quoter);
    }
    return rw;
  }
  async function rcall(fn) {
    let last;
    for (let i = 0; i < 2; i++) {
      try { reader(); return await fn(); } catch (e) { last = e; rIdx = (rIdx + 1) % RPCS.length; rw = null; }
    }
    throw last;
  }
  const first = (x) => { if (x == null || typeof x !== 'object') return x; return x.amountOut != null ? x.amountOut : x[0]; };

  const decCache = {};
  async function decimalsOf(addr) {
    const k = addr.toLowerCase();
    if (decCache[k] != null) return decCache[k];
    try {
      const d = Number(await rcall(() => new rw.eth.Contract(ERC20_MIN, addr).methods.decimals().call()));
      decCache[k] = d; return d;
    } catch (e) { decCache[k] = 18; return 18; }
  }

  /* ---------------- números ---------------- */
  function parseU(s, dec) {
    s = String(s == null ? '' : s).trim().replace(',', '.');
    if (!s || s === '.' || !/^\d*\.?\d*$/.test(s)) return 0n;
    const p = s.split('.');
    return BigInt((p[0] || '0') + ((p[1] || '') + '0'.repeat(dec)).slice(0, dec));
  }
  function plainU(raw, dec) {
    raw = BigInt(raw); const b = 10n ** BigInt(dec);
    const f = (raw % b).toString().padStart(dec, '0').replace(/0+$/, '');
    return (raw / b).toString() + (f ? '.' + f : '');
  }
  function fmtU(raw, dec, maxd) {
    raw = BigInt(raw); const b = 10n ** BigInt(dec); maxd = maxd == null ? 8 : maxd;
    const f = (raw % b).toString().padStart(dec, '0').slice(0, maxd).replace(/0+$/, '');
    return (raw / b).toLocaleString('en-US') + (f ? '.' + f : '');
  }
  function nfmt(n) {
    if (!isFinite(n) || n <= 0) return '0';
    if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
    return String(Number(n.toPrecision(6)));
  }
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* ---------------- estado ---------------- */
  let TOKENS = [];
  window.CCY_LOGO = window.CCY_LOGO || { BNB: 'img/1.png', USDT: 'img/usdt.png', USDC: 'img/usdc.png', USDG: 'img/usdg.png', ETH: 'img/eth.png', SOL: 'img/2.png' }; // arquivos na mesma pasta do HTML
  const CCY_LOGO = window.CCY_LOGO; if (!CCY_LOGO.SOL) CCY_LOGO.SOL = 'img/2.png';
  let net = 'rhx';
  let isBuy = true;
  let ccy = 'BNB';
  let tok = TOKENS[0] || null;
  let seq = 0, qTimer = null, inited = false, busy = false;

  /* ---------------- elementos ---------------- */
  const fromInput = $('bscFromInput'), toInput = $('bscToInput');
  const fromBal = $('bscFromBal'), toBal = $('bscToBal');
  const slotFrom = $('bscSlotFrom'), slotTo = $('bscSlotTo');
  const iconFrom = $('bscIconFrom'), iconTo = $('bscIconTo');
  const ccySel = $('bscCcySel'), tokSel = $('bscTokSel');
  const submit = $('bscSubmit'), status = $('bscStatus'), note = $('bscNote');
  const rateEl = $('bscRate'), impactEl = $('bscImpact'), gasEl = $('bscGas'), minEl = $('bscMin');
  const slipEl = $('bscSlip');
  if (!fromInput || !submit || !ccySel || !tokSel) return;

  /* ---------------- seletor de rede ---------------- */
  // Troque os arquivos de imagem aqui (ficam na mesma pasta do HTML).
  const NETS = [
    { k: 'bnb', label: 'BNB Chain', ico: 'img/1.png', bg: '#f0b90b', ok: liveOf('bnb') && tokensOf('bnb').length > 0 },
    { k: 'ethereum', label: 'Ethereum', ico: 'img/eth.png', bg: '#627eea', ok: liveOf('ethereum') && tokensOf('ethereum').length > 0 },
    { k: 'base', label: 'Base', ico: 'img/base.png', bg: '#0052ff', ok: liveOf('base') && tokensOf('base').length > 0 },
    { k: 'solana', label: 'Solana', ico: 'img/2.png', bg: '#9945ff', ok: !!(window.SOL && SOL.catalog().length > 0) },
    { k: 'rhx', label: 'Robinhood Chain', ico: 'img/3.png', bg: '#00c805', ok: liveOf('rhx') && tokensOf('rhx').length > 0 }
  ];
  function buildNetSelects() {
    document.querySelectorAll('.swnet-icons').forEach((box) => {
      box.innerHTML = '';
      NETS.forEach((n) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'swnet-btn'; b.dataset.net = n.k;
        b.title = n.label + (n.ok || /em breve/.test(n.label) ? '' : (" "+I18N.t("js.coming_soon")));
        b.setAttribute('role', 'radio'); b.setAttribute('aria-label', n.label);
        b.disabled = !n.ok;
        const ni = document.createElement('span'); ni.className = 'ni'; ni.style.background = n.bg;
        const im = new Image(); im.alt = ''; im.src = n.ico;
        im.onerror = () => { ni.textContent = n.label.slice(0, 1); };
        ni.appendChild(im); b.appendChild(ni);
        b.addEventListener('click', () => setNet(n.k));
        box.appendChild(b);
      });
    });
    markNet();
    refreshNetAvail();
  }
  function markNet() {
    view.dataset.net = net;
    wraps().forEach((w) => { w.dataset.net = net; });
    document.querySelectorAll('.swnet-btn').forEach((b) => { const on = b.dataset.net === net; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
    window.__swapNet = { key: net, chainId: isNet(net) ? PROF[net].id : null };
  }

  async function ensureBsc() {
    if (Number(await web3.eth.getChainId()) === BSC_ID) return;
    const w = window.ArcWallet, p = w && w.getProvider && w.getProvider();
    if (!p) throw new Error('Conecte a carteira primeiro.');
    const hex = '0x' + BSC_ID.toString(16);
    try {
      await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
    } catch (e) {
      const c = e && (e.code != null ? e.code : (e.data && e.data.originalError && e.data.originalError.code));
      if (c === 4902) {
        await p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: hex, chainName: P.name, nativeCurrency: { name: P.native, symbol: P.native, decimals: 18 }, rpcUrls: [RPCS[0]], blockExplorerUrls: [BNB.explorer] }] });
      } else throw e;
    }
    if (Number(await web3.eth.getChainId()) !== BSC_ID) throw new Error('Troque a carteira para ' + P.name + ' (chainId ' + BSC_ID + ') e tente de novo.');
  }

  async function syncWallet() {
    if (net === 'solana') return;
    try {
      if (!acct() || typeof web3 === 'undefined' || !web3) return;
      const id = Number(await web3.eth.getChainId());
      if (isNet(net) && id !== BSC_ID) await ensureBsc();
      else if (!isNet(net) && id !== Number(CONFIG.CHAIN_ID) && typeof switchToArcNetwork === 'function') await switchToArcNetwork();
    } catch (e) { console.warn('[swap-net] troca de rede da carteira:', e && e.message ? e.message : e); }
    try { if (typeof checkNetwork === 'function') await checkNetwork(); } catch (e) { /* ok */ }
  }

  /* Ativo "de baixo" do token, igual em todas as redes: Coinbase usa sufixo C (NVDAC -> NVDA), st0x usa prefixo WT (WTCOIN -> COIN). */
  function underlyingOf(t) {
    const tk = String((t && t.ticker) || '');
    if (t && t.issuer === 'coinbase') return tk.replace(/C$/, '');
    if (t && t.issuer === 'st0x') return tk.replace(/^WT/, '');
    return tk;
  }
  // ativo que o usuário está vendo agora (na Robinhood, vem do swap da Robinhood; nas outras redes, do seletor daqui)
  function currentUnderlying() {
    try {
      if (net === 'solana' && typeof window.__solSwapState === 'function') { const s0 = window.__solSwapState(); if (s0 && s0.ticker) return s0.ticker; }
      if (isNet(net) && tok) return underlyingOf(tok);
      if (typeof window.__rhSwapState === 'function') {
        const st = window.__rhSwapState();
        if (st && st.address) {
          const a = String(st.address).toLowerCase();
          const t = (RWA.tokens || []).filter((x) => x.chain === 'robinhood' && x.address && x.address.toLowerCase() === a)[0];
          if (t) return t.ticker;
        }
        if (st && st.symbol) return st.symbol;
      }
    } catch (e) { /* sem ativo atual: segue com o primeiro da lista */ }
    return null;
  }
  function selectUnderlying(want) {
    if (!want) return false;
    const i = TOKENS.findIndex((t) => underlyingOf(t) === want);
    if (i < 0) return false;
    tok = TOKENS[i]; tokSel.value = String(i);
    return true;
  }

  /* O ativo atual existe (e negocia) nesta rede? Sem ativo definido => true. */
  function hasTokenOn(k, u) {
    if (!u) return true;
    if (k === 'robinhood') return (RWA.tokens || []).some((t) => t.chain === 'robinhood' && t.ticker === u && t.swap !== false);
    if (isNet(k)) return tokensOf(k).some((t) => underlyingOf(t) === u);
    return (RWA.tokens || []).some((t) => t.chain === k && t.ticker === u); // ex.: Solana (em breve): só aparece se o ativo existir lá
  }
  /* Esconde os ícones de rede onde o ativo atual não existe. A rede ativa nunca some. */
  function refreshNetAvail() {
    let u = null; try { u = currentUnderlying(); } catch (e) { /* mostra todas */ }
    document.querySelectorAll('.swnet-btn').forEach((b) => {
      const show = !u || b.dataset.net === net || hasTokenOn(b.dataset.net, u);
      b.style.display = show ? '' : 'none';
    });
  }
  setInterval(refreshNetAvail, 600); // o ativo muda por vários caminhos (chips da Robinhood, seletor daqui, troca de página)

  function defaultNet() { const n = NETS.find((x) => x.ok); return n ? n.k : 'bnb'; }
  function setNet(k) {
    if (!NETS.some((n) => n.k === k && n.ok)) k = defaultNet();
    const want = currentUnderlying(); // lê ANTES de trocar a rede
    if (want && !hasTokenOn(k, want)) { refreshNetAvail(); return; } // ativo não existe nessa rede: não troca (nem troca de token em silêncio)
    net = k;
    markNet();
    if (isNet(net)) { applyChain(net); fillSelectors(); selectUnderlying(want); init(); renderAll(); if (net === 'solana') solOpen(); }
    syncWallet();
  }

  /* ---------------- ícones e slots ---------------- */
  function icon(el, url, sym, bg) {
    el.innerHTML = ''; el.style.background = url ? 'transparent' : (bg || '');
    if (url) {
      const im = new Image(); im.alt = sym; im.src = url;
      im.style.cssText = 'width:100%;height:100%;border-radius:50%;object-fit:cover';
      im.onerror = () => { el.style.background = bg || ''; el.textContent = sym.slice(0, 1); };
      el.appendChild(im);
    } else el.textContent = sym.slice(0, 1);
  }
  function layout() {
    // compra: paga moeda (esq.) / recebe token (dir.); venda: o inverso
    (isBuy ? slotFrom : slotTo).appendChild(ccySel);
    (isBuy ? slotTo : slotFrom).appendChild(tokSel);
    $('bscFromLabel').textContent = isBuy ? (I18N.t("js.you_pay")) : (I18N.t("js.you_sell"));
    $('bscToLabel').textContent = isBuy ? (I18N.t("js.you_receive")) : (I18N.t("js.you_receive"));
    document.querySelectorAll('#bscTabs .bsc-tab').forEach((b) => b.classList.toggle('active', (b.dataset.ptab === 'buy') === isBuy));
    const cIc = ccy === P.native ? { u: '', b: P.bg } : { u: '', b: P.stBg };
    const tIc = tok ? tok.logoUrl : '';
    icon(isBuy ? iconFrom : iconTo, CCY_LOGO[ccy] || '', ccy, cIc.b);
    icon(isBuy ? iconTo : iconFrom, tIc, tok ? tok.symbol : '?', '');
    const sf = $('bscSymFrom'), st = $('bscSymTo');
    if (sf) sf.textContent = isBuy ? ccy : (tok ? tok.symbol : '—');
    if (st) st.textContent = isBuy ? (tok ? tok.symbol : '—') : ccy;
  }

  /* ---------------- seletor de token (modal com ícones + busca) ---------------- */
  let CCYS = [];
 const pkOv = $('bscPickOverlay'), pkList = $('bscPickList'), pkSearch = $('bscPickSearch'), pkSW = $('bscPickSearchWrap');
  if (pkOv.parentNode !== document.body) document.body.appendChild(pkOv); // fora do #viewSwapMock: na página da ação ele fica oculto e o seletor abria invisível
  let pkKind = 'tok';
  function pkIcon(url, sym, bg, ch) {
    const f = '<span class="token-pill-fallback"' + (bg ? ' style="background:' + bg + ';color:#fff"' : '') + '>' + esc(ch || (sym || '?').slice(0, 1)) + '</span>';
    if (!url) return f;
    return '<img src="' + esc(url) + '" alt="" loading="lazy">';
  }
  const cmpct = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(Math.round(n));
  function rowTag(t) {
    if (!isSol()) return '<span class="bpick-tag">' + esc(t.issuer === 'bstocks' ? 'bStocks' : (t.issuer || '')) + '</span>';
    const iss = esc((SOL.ISSUER[t.issuer] || t.issuer || ''));
    if (t.solStatus === 'ok') return '<span class="bpick-tag" style="color:var(--ok)" title="' + esc(t.solWhy) + '">✓ ' + (t.solLiq ? '$' + cmpct(t.solLiq) + ' · ' : '') + iss + '</span>';
    return ("<span class=\"bpick-tag\" title=\""+I18N.t("js.verification_in_progress_2")+"\">") + iss + ' · …</span>';
  }
  function solFoot() {
    if (!isSol() || !window.SOL) return '';
    const pr = SOL.progress(), hid = SOL.hiddenCount();
    let m = hid ? hid + (" "+I18N.t("js.hidden_tokens_no_pool_no")) : '';
    if (pr && pr.running) m += (m ? ' · ' : '') + 'verificando ' + pr.done + '/' + pr.total;
    return m ? '<div class="token-picker-empty">' + esc(m) + '</div>' : '';
  }
  function pkRender() {
    const q = (pkSearch.value || '').trim().toLowerCase();
    let rows;
    if (pkKind === 'ccy') {
      rows = CCYS.map((c) => '<button type="button" class="token-picker-row' + (c.v === ccy ? ' sel' : '') + '" data-v="' + c.v + '"><span class="token-pill-icon" style="background:' + (CCY_LOGO[c.v] ? 'transparent' : c.bg) + '">' + pkIcon(CCY_LOGO[c.v] || '', c.v, c.bg, c.ch) + '</span><span class="token-picker-row-text"><span class="token-picker-row-sym">' + c.v + '</span><span class="token-picker-row-name">' + c.name + '</span></span>' + (c.v === ccy ? '<span class="tk-check">✓</span>' : '') + '</button>');
    } else {
      rows = TOKENS.map((t, i) => ({ t, i })).filter((x) => !q || (x.t.symbol + ' ' + x.t.name + ' ' + (x.t.ticker || '') + ' ' + (x.t.address || '')).toLowerCase().includes(q))
        .map((x) => '<button type="button" class="token-picker-row' + (tok === x.t ? ' sel' : '') + '" data-v="' + x.i + '"><span class="token-pill-icon">' + pkIcon(x.t.logoUrl, x.t.symbol) + '</span><span class="token-picker-row-text"><span class="token-picker-row-sym">' + esc(x.t.symbol) + '</span><span class="token-picker-row-name">' + esc(x.t.name) + '</span></span>' + (tok === x.t ? '<span class="tk-check">✓</span>' : rowTag(x.t)) + '</button>');
    }
    pkList.innerHTML = (rows.length ? rows.join('') : ("<div class=\"token-picker-empty\">"+I18N.t("js.no_token_found")+"</div>")) + (pkKind === 'tok' ? solFoot() : '');
    pkList.querySelectorAll('img').forEach((im) => { im.onerror = () => { const sp = document.createElement('span'); sp.className = 'token-pill-fallback'; sp.textContent = (im.closest('.token-picker-row').querySelector('.token-picker-row-sym').textContent || '?').slice(0, 1); im.replaceWith(sp); }; });
  }
  function pkOpen(kind) {
    if (busy) return;
    pkKind = kind; pkSearch.value = '';
    $('bscPickTitle').textContent = kind === 'ccy' ? (I18N.t("js.select_currency")) : (I18N.t("js.select_asset"));
    pkSW.style.display = kind === 'ccy' ? 'none' : '';
    pkRender(); pkOv.classList.add('open');
    if (kind === 'tok') setTimeout(() => pkSearch.focus(), 30);
  }
  function pkClose() { pkOv.classList.remove('open'); }
  pkSearch.addEventListener('input', pkRender);
  $('bscPickClose').addEventListener('click', pkClose);
  pkOv.addEventListener('click', (e) => { if (e.target === pkOv) pkClose(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { pkClose(); slipClose(); } });
  pkList.addEventListener('click', (e) => {
    const r = e.target.closest('.token-picker-row'); if (!r) return;
    if (pkKind === 'ccy') { ccySel.value = r.dataset.v; ccySel.dispatchEvent(new Event('change')); }
    else { tokSel.value = r.dataset.v; tokSel.dispatchEvent(new Event('change')); }
    pkClose();
  });
  $('bscPillFrom').addEventListener('click', () => pkOpen(isBuy ? 'ccy' : 'tok'));
  $('bscPillTo').addEventListener('click', () => pkOpen(isBuy ? 'tok' : 'ccy'));

  /* ---------------- slippage: chip + mini dropdown (1 / 5 / 10 / custom) ---------------- */
  const slBtn = $('bscSlipBtn'), slPanel = $('bscSlipPanel'), slBadge = $('bscSlipBadge'), slHint = $('bscSlipHint'), slCustom = $('bscSlipCustom');
  function slipClose() { slPanel.classList.remove('open'); slBtn.classList.remove('open'); slBtn.setAttribute('aria-expanded', 'false'); }
  function slipSync() {
    const v = Number(String(slipEl.value).replace(',', '.'));
    const ok = isFinite(v) && v > 0;
    slBadge.textContent = (ok ? String(Math.min(v, 50)) : '1') + '%';
    let preset = false;
    slPanel.querySelectorAll('.bslip-chip').forEach((c) => { const a = ok && Number(c.dataset.v) === v; c.classList.toggle('active', a); if (a) preset = true; });
    slCustom.classList.toggle('active', ok && !preset);
    slHint.classList.toggle('warn', ok && v > 5);
    slHint.textContent = !ok ? (I18N.t("js.invalid_value_using_1")) : v > 10 ? (I18N.t("js.very_high_slippage_risk_of")) : v > 5 ? (I18N.t("js.high_slippage_use_only_on")) : (I18N.t("js.the_router_rejects_minout_0"));
  }
  slBtn.addEventListener('click', (e) => { e.stopPropagation(); const o = !slPanel.classList.contains('open'); slPanel.classList.toggle('open', o); slBtn.classList.toggle('open', o); slBtn.setAttribute('aria-expanded', String(o)); });
  slPanel.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', slipClose);
  slPanel.querySelectorAll('.bslip-chip').forEach((c) => c.addEventListener('click', () => { slipEl.value = c.dataset.v; slipEl.dispatchEvent(new Event('input')); }));
  slipEl.addEventListener('input', () => { slipEl.value = slipEl.value.replace(',', '.').replace(/[^\d.]/g, ''); slipSync(); });
  slipSync();

  /* ---------------- rota ---------------- */
  function enc(addrs, fees) {
    let p = '0x';
    addrs.forEach((a, i) => { p += a.toLowerCase().replace('0x', ''); if (i < fees.length) p += fees[i].toString(16).padStart(6, '0'); });
    return p;
  }
  function plan(t, c, buy) {
    const R = t.route, QT = BNB.quoteTokens, qa = QT[R.quoteSide];
    const real = c === P.native ? QT[P.wrap] : QT[P.stable];
    const sentinel = c === P.native ? ZERO : QT[P.stable];
    const T = t.address;
    if (real.toLowerCase() === qa.toLowerCase()) {
      return buy ? { kind: 'single', tIn: sentinel, tOut: T, rIn: real, rOut: T, fee: R.fee }
                 : { kind: 'single', tIn: T, tOut: sentinel, rIn: T, rOut: real, fee: R.fee };
    }
    const br = V[P.bridge] && V[P.bridge].fee;
    if (!br) throw new Error('Rota ' + c + ' ↔ ' + t.symbol + ' precisa do pool-ponte ' + P.wrap + '/' + P.stable + ' (' + P.bridge + ') no tokens3.js.');
    return buy ? { kind: 'multi', tIn: sentinel, tOut: T, rIn: real, rOut: T, path: enc([real, qa, T], [br, R.fee]) }
               : { kind: 'multi', tIn: T, tOut: sentinel, rIn: T, rOut: real, path: enc([T, qa, real], [R.fee, br]) };
  }
  async function quoteRaw(p, amt) {
    return rcall(async () => {
      if (p.kind === 'single') {
        const r = await quoter.methods.quoteExactInputSingle({ tokenIn: p.rIn, tokenOut: p.rOut, amountIn: amt.toString(), fee: p.fee, sqrtPriceLimitX96: 0 }).call();
        return BigInt(first(r));
      }
      const r = await quoter.methods.quoteExactInput(p.path, amt.toString()).call();
      return BigInt(first(r));
    });
  }
  /* ---------------- melhor preço: V3 (todos os tiers) + V2, cotados on-chain ---------------- */
  const lcx = (a) => String(a).toLowerCase();
  const isZeroAddr = (a) => !a || /^0x0+$/.test(a);
  const liveCache = {}, pairCache = {};
  const evmCfg = () => window.OnshareEvm && OnshareEvm.CHAINS[P.chain];
  async function discoverLive(t) {
    const E = evmCfg(); if (!E) throw new Error('Rede sem router oficial configurado: ' + CK);
    const key = CK + ':' + lcx(t.address), hit = liveCache[key];
    if (hit && Date.now() - hit.at < 300000) return hit.p;
    const p = (async () => {
      const QT = BNB.quoteTokens, v3 = new Set(), v2 = new Set(), jobs = [];
      [E.stableKey, E.wrapKey].filter((k) => QT[k]).forEach((sk) => {
        (E.v3.fees || []).forEach((fee) => jobs.push((async () => {
          try {
            const pool = await rcall(() => new rw.eth.Contract(OnshareEvm.READ_ABI.factoryV3, V.factory).methods.getPool(t.address, QT[sk], fee).call());
            if (isZeroAddr(pool)) return;
            const liq = BigInt(await rcall(() => new rw.eth.Contract(POOL_ABI, pool).methods.liquidity().call()));
            if (liq > 0n) v3.add(sk + ':' + fee);
          } catch (e) { /* pool inexistente ou sem leitura: fora da lista */ }
        })()));
        if (E.v2) jobs.push((async () => {
          try { const pi = await pairInfo(t.address, QT[sk]); if (pi && pi.r0 > 0n && pi.r1 > 0n) v2.add(sk); } catch (e) { /* sem par V2 */ }
        })());
      });
      await Promise.all(jobs);
      if (!v3.size && t.route && t.route.quoteSide && t.route.fee) v3.add(t.route.quoteSide + ':' + t.route.fee); // rota fixa do tokens3.js como último recurso
      return { v3, v2 };
    })();
    liveCache[key] = { at: Date.now(), p };
    p.catch(() => { delete liveCache[key]; });
    return p;
  }
  async function pairInfo(a, b) {
    const E = evmCfg(); if (!E || !E.v2) return null;
    const k = CK + ':' + [lcx(a), lcx(b)].sort().join(':');
    let pair = pairCache[k];
    if (pair === undefined) {
      pair = await rcall(() => new rw.eth.Contract(OnshareEvm.READ_ABI.factoryV2, E.v2.factory).methods.getPair(a, b).call());
      pairCache[k] = pair;
    }
    if (isZeroAddr(pair)) return null;
    const [r, t0] = await Promise.all([
      rcall(() => new rw.eth.Contract(OnshareEvm.READ_ABI.pairV2, pair).methods.getReserves().call()),
      rcall(() => new rw.eth.Contract(OnshareEvm.READ_ABI.pairV2, pair).methods.token0().call())
    ]);
    const r0 = BigInt(r.r0 != null ? r.r0 : r[0]), r1 = BigInt(r.r1 != null ? r.r1 : r[1]);
    return { pair, r0, r1, token0: String(t0) };
  }
  /* saída esperada de UMA rota candidata para amt (BigInt) */
  async function quoteCand(c, amt) {
    if (c.ver === 'v3') return quoteRaw(c, amt);
    const E = evmCfg(), hops = [];
    for (let i = 0; i < c.v2path.length - 1; i++) {
      const a = c.v2path[i], b = c.v2path[i + 1], pi = await pairInfo(a, b);
      if (!pi || pi.r0 <= 0n || pi.r1 <= 0n) throw new Error('sem par V2');
      const aIs0 = lcx(a) === lcx(pi.token0);
      hops.push({ rIn: aIs0 ? pi.r0 : pi.r1, rOut: aIs0 ? pi.r1 : pi.r0 });
    }
    return OnshareEvm.v2PathOut(amt, hops, E.v2.feeNum, E.v2.feeDen);
  }
  /* Pool-ponte WRAP/STABLE (ex.: WETH/USDG): taxa fixa do tokens3.js se existir; senão descobre na chain o tier com mais liquidez. */
  const bridgeCache = {};
  async function bridgeFeeFor() {
    const fixed = V[P.bridge] && V[P.bridge].fee; if (fixed) return fixed;
    const E = evmCfg(), QT = BNB.quoteTokens; if (!E || !QT[P.wrap] || !QT[P.stable]) return null;
    if (bridgeCache[CK] === undefined) {
      bridgeCache[CK] = (async () => {
        let best = null;
        for (const fee of (E.v3.fees || [])) {
          try {
            const pool = await rcall(() => new rw.eth.Contract(OnshareEvm.READ_ABI.factoryV3, V.factory).methods.getPool(QT[P.wrap], QT[P.stable], fee).call());
            if (isZeroAddr(pool)) continue;
            const liq = BigInt(await rcall(() => new rw.eth.Contract(POOL_ABI, pool).methods.liquidity().call()));
            if (liq > 0n && (!best || liq > best.liq)) best = { fee, liq };
          } catch (e) { /* tier sem pool/leitura: ignora */ }
        }
        return best ? best.fee : null;
      })().catch(() => null);
    }
    return bridgeCache[CK];
  }
  async function bestQuote(t, buy, amt) {
    const live = await discoverLive(t), QT = BNB.quoteTokens;
    const cands = OnshareEvm.candidates({ chain: P.chain, token: t.address, quoteTokens: QT, ccyIsNative: ccy === P.native, buy, bridgeFee: await bridgeFeeFor() })
      .filter((c) => (c.ver === 'v3' ? live.v3.has(c.side + ':' + c.fee) : live.v2.has(c.side)));
    const res = await Promise.all(cands.map(async (c) => { try { return { cand: c, out: await quoteCand(c, amt) }; } catch (e) { return null; } }));
    return OnshareEvm.pickBest(res);
  }
  /* cotação completa para a UI e para o envio: melhor rota + preço spot (1% do valor) + impacto */
  async function evmQuote(inRaw, d) {
    const probeDefault = isBuy ? (ccy === P.native ? 10n ** 16n : 10n ** BigInt(d.cd)) : 10n ** BigInt(d.td);
    const probe = inRaw > 0n ? inRaw / 100n : probeDefault;
    const bq = await bestQuote(tok, isBuy, inRaw > 0n ? inRaw : probe);
    if (!bq.best) return { best: null, ranked: [], spot: null, imp: null };
    let spot = null;
    try {
      const o = inRaw > 0n ? (probe > 0n ? await quoteCand(bq.best.cand, probe) : 0n) : bq.best.out;
      if (o > 0n) spot = (Number(o) / 10 ** d.outD) / (Number(probe) / 10 ** d.inD);
    } catch (e) { /* sem spot: segue sem impacto */ }
    let imp = null;
    if (inRaw > 0n && spot) { const eff = (Number(bq.best.out) / 10 ** d.outD) / (Number(inRaw) / 10 ** d.inD); imp = Math.max(0, (1 - eff / spot) * 100); }
    return { best: bq.best, ranked: bq.ranked, spot, imp };
  }
  function routeNote(q, d) {
    if (!q || !q.best) return '';
    let m = I18N.t('js.evm_best_route', 'Best route') + ': ' + q.best.cand.label;
    const alts = q.ranked.slice(1, 3).map((r) => r.cand.label + ' (−' + (((Number(q.best.out) - Number(r.out)) / Number(q.best.out)) * 100).toFixed(2) + '%)');
    if (alts.length) m += ' · ' + I18N.t('js.evm_alternatives', 'alternatives') + ': ' + alts.join(', ');
    return m + '.';
  }

  /* Rota descoberta na chain quando o token ainda não tem `route` fixa no tokens3.js (routeDiscover:true).
     Pergunta à factory e escolhe o pool com mais liquidez em USD (USDC/WETH x fees). Cache em memória. */
  const FACT_ABI = [{ inputs: [{ name: 'a', type: 'address' }, { name: 'b', type: 'address' }, { name: 'fee', type: 'uint24' }], name: 'getPool', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' }];
  const POOL_ABI = [
    { inputs: [], name: 'liquidity', outputs: [{ name: '', type: 'uint128' }], stateMutability: 'view', type: 'function' },
    { inputs: [], name: 'slot0', outputs: [{ name: 'sqrtPriceX96', type: 'uint160' }, { name: 'tick', type: 'int24' }, { name: 'a', type: 'uint16' }, { name: 'b', type: 'uint16' }, { name: 'c', type: 'uint16' }, { name: 'd', type: 'uint8' }, { name: 'e', type: 'bool' }], stateMutability: 'view', type: 'function' }
  ];
  async function ensureRoute(t) {
    if (t.route) return t.route;
    if (!t.__rp) {
      t.__rp = (async () => {
        let best = null;
        const QT = BNB.quoteTokens, fees = (evmCfg() && evmCfg().v3.fees) || V.fees || [100, 500, 3000, 10000];
        for (const qs of Object.keys(QT)) {
          const qd = qs === P.stable ? 6 : 18, qu = qs === P.stable ? 1 : 2700; // qu só ranqueia pools; não é preço de cotação
          for (const fee of fees) {
            let pool; try { pool = await rcall(() => new rw.eth.Contract(FACT_ABI, V.factory).methods.getPool(t.address, QT[qs], fee).call()); } catch (e) { continue; }
            if (!pool || /^0x0+$/.test(pool)) continue;
            try {
              const liq = BigInt(await rcall(() => new rw.eth.Contract(POOL_ABI, pool).methods.liquidity().call()));
              const s0 = await rcall(() => new rw.eth.Contract(POOL_ABI, pool).methods.slot0().call());
              const sp = BigInt(s0.sqrtPriceX96 != null ? s0.sqrtPriceX96 : s0[0]);
              if (sp <= 0n || liq <= 0n) continue;
              const sq = Number(sp) / 2 ** 96, L = Number(liq), is0 = t.address.toLowerCase() < QT[qs].toLowerCase();
              const usd = 2 * (is0 ? L * sq : L / sq) / 10 ** qd * qu;
              if (!best || usd > best.usd) best = { usd, route: { type: 'direct', quoteSide: qs, venue: P.venue, fee, pool, discovered: true } };
            } catch (e) { /* pool sem leitura: ignora */ }
          }
        }
        if (!best) throw new Error('Sem pool ' + P.venue + ' com liquidez para ' + t.symbol + ' contra ' + P.stable + '/' + P.wrap + '.');
        t.route = best.route; t.routeUsd = Math.round(best.usd);
        return t.route;
      })().catch((e) => { t.__rp = null; throw e; });
    }
    return t.__rp;
  }
  async function decs() {
    if (isSol()) {
      const cd = SOL.PAY[ccy].dec, td = (await SOL.decimalsOf([tok.address]))[tok.address];
      if (td == null) throw new Error('mint não encontrado na Solana');
      return { inD: isBuy ? cd : td, outD: isBuy ? td : cd, cd, td };
    }
    const cd = ccy === P.native ? 18 : await decimalsOf(BNB.quoteTokens[P.stable]);
    const td = await decimalsOf(tok.address);
    return { inD: isBuy ? cd : td, outD: isBuy ? td : cd, cd, td };
  }
  async function loadNote() {
    if (!note) return;
    if (isSol()) { note.textContent = I18N.t("js.real_on_chain_swap_via"); return; }
    note.textContent = I18N.t('js.evm_note', 'Swaps run directly on the official router (no app fee, no intermediary contract). Best price across V2 and V3.');
  }

  /* ---------------- cotação ---------------- */
  function sym(isIn) { return (isIn ? isBuy : !isBuy) ? ccy : tok.symbol; }
  async function doQuote() {
    if (isSol()) return doQuoteSol();
    if (!tok) return;
    const my = ++seq;
    try {
      const d = await decs();
      const inRaw = parseU(fromInput.value, d.inD);
      const q = await evmQuote(inRaw, d);
      if (my !== seq) return;
      rateEl.textContent = q.spot ? '1 ' + sym(true) + ' = ' + nfmt(q.spot) + ' ' + sym(false) : (I18N.t("js.no_liquidity_2"));
      if (note && q.best) note.textContent = routeNote(q, d);
      if (inRaw <= 0n || !q.best) { toInput.value = ''; impactEl.textContent = '—'; minEl.textContent = '—'; return; }
      const out = q.best.out;
      toInput.value = fmtU(out, d.outD);
      minEl.textContent = fmtU(applySlip(out), d.outD) + ' ' + sym(false);
      impactEl.textContent = q.imp == null ? '—' : q.imp < 0.01 ? '<0.01%' : q.imp.toFixed(2) + '%';
    } catch (e) {
      if (my !== seq) return;
      toInput.value = '';
      impactEl.textContent = '—'; minEl.textContent = '—';
      rateEl.textContent = (I18N.t("js.no_quote_2"));
      console.warn('[swap-evm] cotação:', e && e.message ? e.message : e);
    }
  }
  function schedQuote() { clearTimeout(qTimer); qTimer = setTimeout(doQuote, 350); }
  function slipBp() {
    const pct = Number(String(slipEl.value).replace(',', '.'));
    if (!isFinite(pct) || pct <= 0) return 100n;
    return BigInt(Math.round(Math.min(pct, 50) * 100));
  }
  function applySlip(out) {
    let m = (BigInt(out) * (10000n - slipBp())) / 10000n;
    return m < 1n ? 1n : m; // o router rejeita minOut = 0
  }

  /* ---------------- saldos ---------------- */
  async function balOf(kind) { // 'ccy' | 'tok'
    const a = acct(); if (!a) return null;
    if (isSol()) return SOL.balanceOf(kind === 'ccy' ? SOL.PAY[ccy].mint : tok.address);
    if (kind === 'ccy' && ccy === P.native) return BigInt(await rcall(() => rw.eth.getBalance(a)));
    const addr = kind === 'ccy' ? BNB.quoteTokens[P.stable] : tok.address;
    return BigInt(await rcall(() => new rw.eth.Contract(ERC20_MIN, addr).methods.balanceOf(a).call()));
  }
  let fromBalRaw = null;
  async function refreshBalances() {
    if (!isNet(net) || !tok) return;
    if (!acct()) { fromBal.textContent = 'Balance: —'; toBal.textContent = 'Balance: —'; fromBalRaw = null; return; }
    try {
      const d = await decs();
      const [c, t] = await Promise.all([balOf('ccy'), balOf('tok')]);
      const fromRaw = isBuy ? c : t, toRaw = isBuy ? t : c;
      fromBalRaw = fromRaw;
      fromBal.textContent = 'Balance: ' + fmtU(fromRaw, d.inD, 6) + (" "+I18N.t("js.max"));
      fromBal.style.cursor = 'pointer';
      toBal.textContent = 'Balance: ' + fmtU(toRaw, d.outD, 6);
    } catch (e) { fromBal.textContent = 'Balance: —'; }
  }
  fromBal.addEventListener('click', async () => {
    if (fromBalRaw == null) return;
    const d = await decs();
    let raw = fromBalRaw;
    if (isBuy && ccy === P.native) raw = raw > GAS_RESERVE ? raw - GAS_RESERVE : 0n;
    fromInput.value = plainU(raw, d.inD);
    schedQuote();
  });

  async function refreshGas() {
    if (isSol()) { gasEl.textContent = '~0.000005 SOL'; return; }
    try { gasEl.textContent = (Number(await rcall(() => rw.eth.getGasPrice())) / 1e9).toFixed(2) + ' gwei'; } catch (e) { gasEl.textContent = '—'; }
  }

  /* ---------------- envio ---------------- */
  function btnLabel() { submit.textContent = !acct() ? (I18N.t("js.connect_wallet")) : 'Swap'; if (!busy) submit.disabled = false; }
  const toHex = (v) => '0x' + BigInt(v).toString(16);
  const okStatus = (st) => st === true || st === 1 || st === 1n || st === '0x1';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let abiEnc = null;
  const encoder = () => abiEnc || (abiEnc = new Web3().eth.abi);
  /* A assinatura vai pela carteira; leitura e recibo vão pelo RPC DA REDE ESCOLHIDA (o web3 da carteira lê da rede Arc). */
  async function walletSend(tx) {
    const w = window.ArcWallet, prov = w && w.getProvider && w.getProvider();
    if (!prov) throw new Error('Conecte a carteira primeiro.');
    const params = { from: acct(), to: tx.to, data: tx.data };
    if (tx.value && BigInt(tx.value) > 0n) params.value = toHex(tx.value);
    // limite de gás estimado no RPC DA REDE ESCOLHIDA, com 30% de folga (a estimativa exata pode faltar por pouco nos routers). Sem estimativa, a carteira decide.
    try {
      const est = BigInt(await rcall(() => rw.eth.estimateGas({ from: params.from, to: params.to, data: params.data, value: params.value || '0x0' })));
      if (est > 0n) params.gas = toHex(est * 13n / 10n);
    } catch (e) { /* sem estimativa: segue sem gas explícito */ }
    return prov.request({ method: 'eth_sendTransaction', params: [params] });
  }
  async function waitMined(hash, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 240000)) {
      let r = null;
      try { r = await rcall(() => rw.eth.getTransactionReceipt(hash)); } catch (e) { /* tenta de novo */ }
      if (r) return r;
      await sleep(3000);
    }
    throw new Error('A transação ' + hash + ' foi enviada mas não confirmou a tempo. Confira o hash no explorer antes de tentar de novo (reenviar pode duplicar).');
  }
  async function allowanceOf(token, owner, spender) {
    return BigInt(await rcall(() => new rw.eth.Contract(OnshareEvm.READ_ABI.erc20, token).methods.allowance(owner, spender).call()));
  }
  async function ensureAllowance(token, spender, amount, symName) {
    const user = acct();
    let cur = await allowanceOf(token, user, spender);
    if (cur >= amount) return;
    // valor exato, nunca infinito; se já existe allowance parcial, zera antes (tokens estilo USDT exigem)
    if (cur > 0n) {
      setStatus(status, I18N.t('js.evm_approving', 'Approve in your wallet (reset allowance)…'), 'pending');
      const h0 = await walletSend(OnshareEvm.buildApprove(encoder(), token, spender, 0n));
      const r0 = await waitMined(h0); if (!okStatus(r0.status)) throw new Error('Approve(0) falhou on-chain.');
    }
    setStatus(status, I18N.t('js.evm_approving', 'Approve') + ' ' + symName + ' (' + I18N.t('js.evm_exact', 'exact amount') + ')…', 'pending');
    const h = await walletSend(OnshareEvm.buildApprove(encoder(), token, spender, amount));
    setStatus(status, I18N.t('js.evm_approve_wait', 'Waiting for the approval to confirm…'), 'pending');
    const r = await waitMined(h); if (!okStatus(r.status)) throw new Error('Approve falhou on-chain.');
    for (let i = 0; i < 6; i++) { cur = await allowanceOf(token, user, spender); if (cur >= amount) return; await sleep(1500); }
    throw new Error('Approve confirmado mas o RPC ainda não mostra a allowance. Tente de novo em alguns segundos.');
  }
  async function simulate(tx) {
    const user = acct();
    const call = { from: user, to: tx.to, data: tx.data };
    if (tx.value && BigInt(tx.value) > 0n) call.value = toHex(tx.value);
    await rcall(() => rw.eth.call(call));
  }
  async function doSwapEvm() {
    if (busy) return;
    busy = true; submit.disabled = true;
    try {
      if (!acct()) { await connectWallet(); setStatus(status, '', ''); return; }
      if (!tok) throw new Error('Escolha um ativo.');
      await ensureBsc();
      const user = acct(), d = await decs(), amountIn = parseU(fromInput.value, d.inD);
      if (amountIn <= 0n) throw new Error('Digite um valor.');
      const inNative = isBuy && ccy === P.native, outNative = !isBuy && ccy === P.native;
      const have = await balOf(isBuy ? 'ccy' : 'tok');
      if (have != null && have < amountIn) throw new Error('Saldo insuficiente: você tem ' + fmtU(have, d.inD) + ' ' + sym(true) + ' e tentou trocar ' + fmtU(amountIn, d.inD) + '.');
      if (inNative && have != null && have - amountIn < GAS_RESERVE) throw new Error('Deixe um pouco de ' + P.native + ' na carteira para o gás.');
      setStatus(status, I18N.t('js.evm_checking', 'Finding the best route…'), 'pending');
      const q = await evmQuote(amountIn, d);
      if (!q.best) throw new Error(I18N.t('js.no_liquidity_2'));
      if (q.imp != null && q.imp > 15) throw new Error(I18N.t('js.evm_impact', 'Swap blocked: price impact too high (shallow pool). Reduce the amount.') + ' (' + q.imp.toFixed(1) + '%)');
      const minOut = applySlip(q.best.out);
      const spec = OnshareEvm.buildTx(encoder(), { chain: P.chain, cand: q.best.cand, user, amountIn, minOut, deadline: Math.floor(Date.now() / 1000) + 600, inNative, outNative });
      if (!inNative) await ensureAllowance(isBuy ? BNB.quoteTokens[P.stable] : tok.address, spec.spender, amountIn, sym(true));
      setStatus(status, I18N.t('js.evm_simulating', 'Simulating the swap…'), 'pending');
      let ok = null, lastErr = null;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        for (const v of spec.variants) { try { await simulate(v); ok = v; break; } catch (e) { lastErr = e; } }
        if (!ok) await sleep(2000); // o RPC pode estar 1 bloco atrás do approve
      }
      if (!ok) throw new Error('A simulação falhou (nada foi enviado): ' + (typeof decodeRevert === 'function' ? decodeRevert(lastErr) : String(lastErr && lastErr.message || lastErr)).slice(0, 220));
      setStatus(status, I18N.t('js.evm_confirm', 'Confirm the swap in your wallet…') + ' (' + q.best.cand.label + ')', 'pending');
      const hash = await walletSend(ok);
      setStatus(status, I18N.t('js.evm_pending', 'Swap sent, waiting for confirmation…'), 'pending');
      const rc = await waitMined(hash);
      const l = document.createElement('a'); l.href = BNB.explorer + '/tx/' + hash; l.target = '_blank'; l.rel = 'noopener'; l.textContent = ' ' + I18N.t('js.evm_view', 'View on explorer');
      if (!okStatus(rc.status)) { setStatus(status, I18N.t('js.evm_failed_onchain', 'The swap failed on-chain. Nothing was exchanged (gas was spent).'), 'error'); status.appendChild(l); return; }
      setStatus(status, I18N.t('js.evm_done', 'Swap confirmed.'), 'success'); status.appendChild(l);
      fromInput.value = ''; toInput.value = ''; refreshBalances();
    } catch (e) {
      const m = String((e && e.message) || e);
      setStatus(status, /reject|denied|cancel|4001/i.test(m) ? (I18N.t("js.transaction_cancelled_in_the_wallet")) : m.slice(0, 300), 'error');
    } finally { busy = false; submit.disabled = false; btnLabel(); }
  }
  async function doSwap() {
    if (isSol()) return doSwapSol();
    return doSwapEvm();
  }

  /* ---------------- montagem ---------------- */
  function renderAll() {
    if (!tok) return;
    layout(); btnLabel(); loadNote();
    fromBal.textContent = 'Balance: —'; toBal.textContent = 'Balance: —';
    refreshBalances(); refreshGas(); doQuote();
  }
  function fillSelectors() {
    TOKENS = tokensOf(CK);
    CCYS = [{ v: P.native, name: P.nativeName, bg: P.bg, ch: P.native.slice(0, 1) }, { v: P.stable, name: P.stName, bg: P.stBg, ch: P.stCh }].concat(P.sol ? [{ v: 'USDT', name: 'Tether USD', bg: '#26a17b', ch: '₮' }] : []);
    ccy = P.native; tok = TOKENS[0] || null;
    tokSel.innerHTML = TOKENS.map((t, i) => '<option value="' + i + '" title="' + esc(t.name) + '">' + esc(t.symbol) + '</option>').join('');
    ccySel.innerHTML = CCYS.map((c) => '<option value="' + c.v + '">' + c.v + '</option>').join('');
    ccySel.value = ccy; if (tok) tokSel.value = '0';
    fromInput.value = ''; toInput.value = '';
    const sub = document.querySelector('#viewSwapMock p.net-bnb-only'); if (sub) sub.innerHTML = 'Negocie ' + (CK === 'bnb' ? 'bStocks' : 'tokenized stocks') + ' contra <b>' + P.native + '</b> ou <b>' + P.stable + '</b> direto nos pools reais da ' + P.label.replace(/ \(.*/, '') + ' na ' + P.name + '.';
    const bd = document.querySelector('#viewSwapMock .sw-badges.net-bnb-only'); if (bd) { const sp = bd.querySelectorAll('.pfx-badge'); if (sp[0]) sp[0].lastChild.textContent = ' ' + P.label.replace(/ \(.*/, ''); if (sp[1]) sp[1].lastChild.textContent = ' ' + P.name; }
    document.querySelectorAll('#viewSwapMock .net-bnb-only .pfx-kpi-ft').forEach((ft) => { const b = ft.querySelector('b'), sp = ft.querySelector('span'); if (!b || !sp) return; if (sp.textContent === 'Pool') b.textContent = P.label.replace(/ \(.*/, ''); else if (/^Gas em/.test(sp.textContent)) { sp.textContent = (I18N.t("js.gas_in")+" ") + P.gasUnit; b.textContent = P.name; } });
  }
  /* ---------------- Solana (Jupiter) no mesmo card ---------------- */
  let solQ = null, solHooked = false;
  function solOpen() {
    if (!solHooked && window.SOL) { solHooked = true; SOL.onChange(() => { if (net === 'solana') solRefresh(); }); }
    if (window.SOL) SOL.autoScan();
  }
  function solRefresh() {
    const cur = tok; TOKENS = tokensOf('solana');
    let i = cur ? TOKENS.indexOf(cur) : -1;
    if (i < 0 && cur) { TOKENS = TOKENS.concat([cur]); i = TOKENS.length - 1; }
    tokSel.innerHTML = TOKENS.map((t, k) => '<option value="' + k + '">' + esc(t.symbol) + '</option>').join('');
    if (i >= 0) tokSel.value = String(i);
    if (pkOv.classList.contains('open') && pkKind === 'tok') pkRender();
    btnLabel();
  }
  async function solGuard(inRaw, outRaw, d) {
    const inH = Number(plainU(inRaw, d.inD)), outH = Number(plainU(outRaw, d.outD));
    const [tokUsd, payUsd] = await Promise.all([SOL.usdOf(tok.address), ccy === 'SOL' ? SOL.usdOf(SOL.MINT.SOL) : Promise.resolve(1)]);
    return isBuy ? SOL.guard(inH * payUsd, outH * tokUsd) : SOL.guard(inH * tokUsd, outH * payUsd);
  }
  async function doQuoteSol() {
    if (!tok) return;
    const my = ++seq; solQ = null;
    try {
      const d = await decs();
      const inRaw = parseU(fromInput.value, d.inD);
      if (tok.solStatus !== 'ok' && SOL.status(tok.address) == null) SOL.verify(tok).catch(() => {});
      if (inRaw <= 0n) { toInput.value = ''; impactEl.textContent = '—'; minEl.textContent = '—'; rateEl.textContent = '—'; return; }
      const inM = isBuy ? SOL.PAY[ccy].mint : tok.address, outM = isBuy ? tok.address : SOL.PAY[ccy].mint;
      const q = await SOL.quote(inM, outM, inRaw, Number(slipBp()));
      if (my !== seq) return;
      const out = BigInt(q.outAmount); if (out <= 0n) throw new Error('sem liquidez');
      const minOut = BigInt(q.otherAmountThreshold || q.outAmount);
      toInput.value = fmtU(out, d.outD);
      minEl.textContent = fmtU(minOut, d.outD) + ' ' + sym(false);
      const inH = Number(plainU(inRaw, d.inD)), outH = Number(plainU(out, d.outD));
      rateEl.textContent = '1 ' + sym(true) + ' = ' + nfmt(outH / inH) + ' ' + sym(false);
      const imp = q.priceImpactPct != null ? Math.abs(Number(q.priceImpactPct)) * 100 : null;
      impactEl.textContent = imp == null ? '—' : imp < 0.01 ? '<0.01%' : imp.toFixed(2) + '%';
      const gd = await solGuard(inRaw, out, d);
      if (my !== seq) return;
      solQ = { q, gd };
      const st = SOL.status(tok.address), rt = SOL.routeLabels(q).join(' + ');
      if (note) note.textContent = (I18N.t("js.real_on_chain_swap_via_2")) + (rt ? (" "+I18N.t("js.route")+" ") + rt : '') + (st && st.ok ? (" "+I18N.t("js.verified_token_on_chain_audit")) + (st.liq ? (I18N.t("js.liquidity_us")+" ") + cmpct(st.liq) : '') + ')' : (" "+I18N.t("js.verification_in_progress")));
      if (gd.known && !gd.ok) setStatus(status, (I18N.t("js.swap_blocked_you_would_receive")+" ") + gd.pct.toFixed(1) + (I18N.t("js.less_than_the_market_price")), 'error');
      else if (gd.known && gd.warn) setStatus(status, (I18N.t("js.attention")+" ") + gd.pct.toFixed(1) + (I18N.t("js.worse_than_the_market_price")), 'pending');
      else if (st && !st.ok) setStatus(status, (I18N.t("js.token_failed_verification")+" ") + st.why, 'error');
      else if (status.classList.contains('error') || status.classList.contains('pending')) setStatus(status, '', '');
    } catch (e) {
      if (my !== seq) return;
      toInput.value = ''; impactEl.textContent = '—'; minEl.textContent = '—';
      rateEl.textContent = SOL.noRoute(e) ? (I18N.t("js.no_route")) : (I18N.t("js.no_quote_2"));
      console.warn('[swap-sol] cotação:', e && e.message ? e.message : e);
    }
  }
  async function doSwapSol() {
    if (busy) return;
    busy = true; submit.disabled = true;
    try {
      if (!acct()) { setStatus(status, (I18N.t("js.connecting_solana_wallet")), 'pending'); await SOL.connect((m) => setStatus(status, m, 'pending')); setStatus(status, '', ''); refreshBalances(); return; }
      if (!tok) throw new Error('Escolha um ativo.');
      const vs = SOL.status(tok.address);
      if (vs && !vs.ok) throw new Error('Token reprovado na verificação: ' + vs.why);
      const d = await decs(), amountIn = parseU(fromInput.value, d.inD);
      if (amountIn <= 0n) throw new Error('Digite um valor.');
      const have = await balOf(isBuy ? 'ccy' : 'tok');
      if (have != null && have < amountIn) throw new Error('Saldo insuficiente: você tem ' + fmtU(have, d.inD) + ' ' + sym(true) + ' e tentou trocar ' + fmtU(amountIn, d.inD) + '.');
      if (isBuy && ccy === 'SOL' && have != null && have - amountIn < GAS_RESERVE) throw new Error('Deixe ~0,003 SOL na carteira para as taxas da rede.');
      setStatus(status, (I18N.t("js.quoting_the_route")), 'pending');
      const inM = isBuy ? SOL.PAY[ccy].mint : tok.address, outM = isBuy ? tok.address : SOL.PAY[ccy].mint;
      const q = await SOL.quote(inM, outM, amountIn, Number(slipBp()));
      const gd = await solGuard(amountIn, BigInt(q.outAmount), d);
      if (gd.known && !gd.ok) throw new Error('Swap bloqueado: você receberia ' + gd.pct.toFixed(1) + '% menos que o preço de mercado (pool raso). Reduza o valor.');
      const sig = await SOL.swap(q, (m) => setStatus(status, m, 'pending'));
      setStatus(status, 'Swap enviado.', 'success');
      const l = document.createElement('a'); l.href = SOL.CFG.explorer + '/tx/' + sig; l.target = '_blank'; l.rel = 'noopener'; l.textContent = (" "+I18N.t("js.view_on_solscan")); status.appendChild(l);
      fromInput.value = ''; toInput.value = ''; refreshBalances();
    } catch (e) {
      const m = String((e && e.message) || e);
      setStatus(status, /reject|denied|cancel|4001/i.test(m) ? (I18N.t("js.transaction_cancelled_in_the_wallet")) : m.slice(0, 300), 'error');
    } finally { busy = false; submit.disabled = false; btnLabel(); }
  }
  window.__solSwapState = function () { return { isBuy: isBuy, ticker: net === 'solana' && tok ? tok.ticker : null, paySym: ccy, amount: String(fromInput.value || '').trim().replace(',', '.') }; };

  function init() {
    if (inited) return;
    inited = true;
    tokSel.addEventListener('change', () => { tok = TOKENS[Number(tokSel.value)]; fromInput.value = ''; toInput.value = ''; layout(); refreshBalances(); doQuote(); });
    ccySel.addEventListener('change', () => { ccy = ccySel.value; fromInput.value = ''; toInput.value = ''; layout(); refreshBalances(); doQuote(); });
    fromInput.addEventListener('input', () => { fromInput.value = fromInput.value.replace(',', '.').replace(/[^\d.]/g, ''); schedQuote(); });
    slipEl.addEventListener('input', schedQuote);
    document.querySelectorAll('#bscTabs .bsc-tab').forEach((b) => b.addEventListener('click', () => {
      const buy = b.dataset.ptab === 'buy'; if (buy === isBuy) return;
      isBuy = buy; fromInput.value = ''; toInput.value = ''; renderAll();
    }));
    $('bscDirBtn').addEventListener('click', () => { isBuy = !isBuy; fromInput.value = ''; toInput.value = ''; renderAll(); });
    submit.addEventListener('click', doSwap);
    setInterval(() => { if (isNet(net)) { btnLabel(); refreshBalances(); } }, 15000);
    setInterval(() => { if (isNet(net)) { doQuote(); refreshGas(); } }, 20000);
    setInterval(() => { if (isNet(net)) btnLabel(); }, 3000);
  }

  // dentro do detalhe de uma ação (Mercado/Stock assets) o swap é sempre o da Robinhood
  if (typeof window.swapDock === 'function') {
    const od = window.swapDock;
    window.swapDock = function (slot, pick) {
      return od.call(this, slot, function () {
        if (pick) pick();
        let want = null;
        try {
          const st = typeof window.__rhSwapState === 'function' ? window.__rhSwapState() : null;
          if (st && st.address) { const a = String(st.address).toLowerCase(); const t = (RWA.tokens || []).filter((x) => x.chain === 'robinhood' && x.address && x.address.toLowerCase() === a)[0]; if (t) want = t.ticker; }
        } catch (e) { /* segue sem ativo */ }
        if (NETS.some((n) => n.k === 'rhx' && n.ok)) {
          net = 'rhx'; markNet(); applyChain(net); fillSelectors();
          if (want) selectUnderlying(want);
          init(); renderAll(); syncWallet();
        }
      });
    };
  }

  // Painel "Melhor rota": aplica uma rota escolhida no formulário da BNB Chain (compra: moeda -> ativo)
  window.__swapGoNet = function (k) { if (net !== k) setNet(k); };
  window.__bscApply = function (o) {
    const k = o.net || 'bnb';
    if (!isNet(k) || !liveOf(k)) throw new Error(k + ' indisponível');
    setNet(k);
    // 1) endereco exato (varias emissoras compartilham o mesmo ticker); 2) so entao ticker/symbol
    let i = o.addr ? TOKENS.findIndex(function (t) { return t.address === o.addr || (/^0x/i.test(o.addr) && String(t.address).toLowerCase() === String(o.addr).toLowerCase()); }) : -1;
    if (i < 0) i = TOKENS.findIndex(function (t) { return t.ticker === o.ticker || underlyingOf(t) === o.ticker || (t.symbol && t.symbol === o.ticker); });
    if (i < 0) throw new Error(o.ticker + ' não está disponível nessa rede');
    if (!isBuy) { const b = document.querySelector('#bscTabs .bsc-tab[data-ptab="buy"]'); if (b) b.click(); }
    tokSel.value = String(i); tokSel.dispatchEvent(new Event('change'));
    ccySel.value = o.kind === 'stable' ? P.stable : P.native; ccySel.dispatchEvent(new Event('change'));
    fromInput.value = o.amount; fromInput.dispatchEvent(new Event('input'));
  };
  // Painel "Melhor rota": estado atual do formulário da BNB Chain
  window.__bscSwapState = function () {
    return { net: net, isBuy: isBuy, ccy: ccy, ticker: tok ? tok.ticker : null, address: tok ? tok.address : null,
             amount: String(fromInput.value || '').trim().replace(',', '.') };
  };

  fillSelectors();
  buildNetSelects();
  { const k0 = net; net = ''; try { setNet(NETS.some((n) => n.k === k0 && n.ok) ? k0 : defaultNet()); } catch (e) { net = k0; markNet(); } }
  if (!liveOf('bnb')) console.info('[swap-net] BNB Chain desativada: confira swapLive, venues.pancakeV3.quoter e tokens com route no tokens3.js');
  if (!liveOf('base')) console.info('[swap-net] Base desativada: confira swapLive, venues.uniswapV3.quoter e tokens com route/routeDiscover no tokens3.js');
  if (!liveOf('rhx')) console.info('[swap-net] Robinhood V3 desativada: confira swapLive e venues.uniswapV3 (factory, quoter) da robinhood no tokens3.js');
  if (!liveOf('ethereum')) console.info('[swap-net] Ethereum desativada: confira swapLive, venues.uniswapV3.quoter e tokens com routeDiscover/route no tokens3.js');
})();
