/* Swap · Robinhood Chain (Uniswap V4): somente COTAÇÃO (leitura on-chain, sem contrato intermediário).
   A execução de swaps acontece na Solana via Jupiter (solana.js). */
(function () {
  const grid = document.getElementById('swapTokenGrid');
  const tabsWrap = document.getElementById('swapTabs');
  const fromInput = document.getElementById('swapFromInput');
  const toInput = document.getElementById('swapToInput');
    { // enquanto calcula, o campo "Você recebe" mostra "Calculando rota…" (menor e apagado); com o valor, volta ao normal
    const st = document.createElement('style');
    st.textContent = '#swapToInput.calc{font-size:15px!important;font-weight:500!important;color:var(--ink-faint)!important;letter-spacing:0!important}';
    document.head.appendChild(st);
    const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(toInput, 'value', {
      get() { return d.get.call(this); },
      set(v) { const c = (v === '…'); d.set.call(this, c ? (I18N.t("js.calculating_route")) : v); this.classList.toggle('calc', c); }
    });
  }
  const fromLabel = document.getElementById('swapFromLabel');
  const toLabel = document.getElementById('swapToLabel');
  const fromBalance = document.getElementById('swapFromBalance');
  const toBalance = document.getElementById('swapToBalance');
  const rateValue = document.getElementById('swapRateValue');
  const impactValue = document.getElementById('swapImpactValue');
  const dirBtn = document.getElementById('swapDirectionBtn');
  const submitBtn = document.getElementById('swapSubmitBtn');
  const status = document.getElementById('swapStatus');
  const noteEl = document.getElementById('swapNote');
  const quoteLabelEl = document.getElementById('swapQuoteSymbolLabel');
  if (!grid || !submitBtn) return; // página sem a view de Swap — nada a fazer

  const QUOTE_ADDR = CONFIG.SWAP_QUOTE_TOKEN;
  // Quando o ativo de liquidação é o ETH nativo (0x000...0), muda bastante
  // coisa: saldo vem de eth_getBalance, comprar dispensa approve e o valor
  // viaja em msg.value. Tudo abaixo consulta esta flag em vez de assumir ERC20.
  const QUOTE_IS_NATIVE = isZeroAddr(QUOTE_ADDR);
  const QUOTE_SYM = CONFIG.SWAP_QUOTE_SYMBOL || (QUOTE_IS_NATIVE ? (CONFIG.NATIVE_SYMBOL || 'ETH') : 'USDG');
  let QUOTE_DEC = CONFIG.SWAP_QUOTE_DECIMALS != null ? CONFIG.SWAP_QUOTE_DECIMALS : 18;
  if (quoteLabelEl) quoteLabelEl.textContent = QUOTE_SYM;

  let isBuy = true; // true = paga QUOTE_SYM, recebe o stock token
  let token = null; // { symbol, name, address, decimals }
  const poolKeyCache = {};   // token.address.toLowerCase() -> { key, sqrtPriceX96 }
  const tokenDecimalsCache = {};
  let lastQuote = null;      // { amountIn, netIn, amountOut, inputDecimals, outputDecimals }
  let quoteSeq = 0;          // descarta respostas de cotações antigas (race)
  let quoteTimer = null;
  let pay = null;           // null = ETH (padrão). Senão { address, symbol, decimals, logo } — moeda de pagamento ao COMPRAR

  async function loadQuoteDecimals() {
    // Nativo não é contrato: não existe decimals() pra chamar. Usa o do CONFIG.
    if (QUOTE_IS_NATIVE) {
      QUOTE_DEC = CONFIG.NATIVE_DECIMALS != null ? CONFIG.NATIVE_DECIMALS : 18;
      return;
    }
    try {
      const d = Number(await getErc20(QUOTE_ADDR).methods.decimals().call());
      if (isFinite(d) && d >= 0 && d <= 36) QUOTE_DEC = d;
    } catch (e) { /* fica com o valor do CONFIG */ }
  }

  /* -------------------------- assets do grid -------------------------- */
  function renderGrid() {
    const assets = (CONFIG.STOCK_ASSETS || []).filter(a => a && a.address && !isZeroAddr(a.address));
    if (!assets.length) {
      grid.innerHTML = '<div class="empty">No stock tokens configured in CONFIG.STOCK_ASSETS yet.</div>';
      return;
    }
    grid.innerHTML = assets.map((a, i) =>
      '<button type="button" class="swap-token-chip' + (i === 0 ? ' active' : '') + '" data-addr="' + a.address + '" data-sym="' + a.symbol + '" data-name="' + a.name + '" data-logo="' + (a.logoUrl || '') + '">' +
        '<span class="swap-token-sym">' + a.symbol + '</span>' +
        '<span class="swap-token-name">' + a.name + '</span>' +
      '</button>'
    ).join('');
    grid.querySelectorAll('.swap-token-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        grid.querySelectorAll('.swap-token-chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        selectToken({ address: chip.dataset.addr, symbol: chip.dataset.sym, name: chip.dataset.name });
      });
    });
    const first = assets[0];
    selectToken({ address: first.address, symbol: first.symbol, name: first.name });
  }

  async function tokenDecimals(addr) {
    const key = addr.toLowerCase();
    if (tokenDecimalsCache[key] != null) return tokenDecimalsCache[key];
    try {
      const d = Number(await getErc20(addr).methods.decimals().call());
      tokenDecimalsCache[key] = d;
      return d;
    } catch (e) {
      tokenDecimalsCache[key] = 18; // maioria dos ERC20 é 18; melhor um valor plausível que travar a UI
      return 18;
    }
  }

  function fmt(n, maxDec) {
    const x = Number(n);
    if (!isFinite(x)) return '0';
    return x.toLocaleString('en-US', { maximumFractionDigits: maxDec != null ? maxDec : 6 });
  }

  /* --------------------------- PoolKey lookup ---------------------------
     Três caminhos, do mais barato pro mais caro:
       1. CONFIG.POOL_KEY_OVERRIDES — se você já sabe o PoolKey, acaba aqui;
       2. sonda por extsload: monta os PoolKeys candidatos (combinações usuais
          de fee/tickSpacing, hooks = 0x0), calcula o poolId de cada um e lê o
          slot0. Pool que não existe devolve sqrtPriceX96 = 0. Entre os que
          existem, fica o de maior liquidez. ~12 eth_call, sem varrer log;
       3. varredura do evento Initialize do PoolManager — sempre correta,
          inclusive pra pool COM hook, mas cara em RPC público.
     O resultado fica em cache no localStorage (por chainId+par), então isso
     roda uma vez só por ativo. --------------------------------------------- */

  // Combinações padrão da Uniswap + as que a Robinhood Chain costuma usar.
  // 0x800000 (8388608) é a flag de fee dinâmica do v4.
  const FEE_TICK_CANDIDATES = [
    [100, 1], [500, 10], [3000, 60], [10000, 200],
    [200, 4], [400, 8], [1000, 20], [2500, 50], [5000, 100], [20000, 400], [2000, 20], [9900, 99], [29900, 299], [50000, 500],
    [8388608, 60], [8388608, 10], [8388608, 1], [8388608, 200]
  ];

  const LS_KEY = (tokenAddr) =>
    'gp_v4poolkey_' + CONFIG.CHAIN_ID + '_' + String(tokenAddr).toLowerCase() + '_' + String(QUOTE_ADDR).toLowerCase();

  function loadCachedKey(tokenAddr) {
    try {
      const raw = localStorage.getItem(LS_KEY(tokenAddr));
      if (!raw) return null;
      const k = JSON.parse(raw);
      return (k && k.currency0 && k.currency1) ? k : null;
    } catch (e) { return null; }
  }
  function saveCachedKey(tokenAddr, key) {
    try { localStorage.setItem(LS_KEY(tokenAddr), JSON.stringify(key)); } catch (e) { /* quota/privado */ }
  }

  // Currency zero (nativo) sempre é a menor; entre dois ERC20, ordena por
  // valor do endereço — é assim que a Uniswap V4 exige currency0 < currency1.
  function sortCurrencies(a, b) {
    const na = isZeroAddr(a) || a.toLowerCase() === NATIVE.toLowerCase();
    const nb = isZeroAddr(b) || b.toLowerCase() === NATIVE.toLowerCase();
    if (na) return [a, b];
    if (nb) return [b, a];
    return BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  }

  function poolIdFromKey(key) {
    const encoded = W3().eth.abi.encodeParameters(
      ['address', 'address', 'uint24', 'int24', 'address'],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]
    );
    return W3().utils.keccak256(encoded);
  }

  function zeroForOneFor(key, inputAddr) {
    return key.currency0.toLowerCase() === inputAddr.toLowerCase();
  }

  // Lê a palavra em poolStateSlot(poolId) + offset.
  // Layout do Pool.State no v4-core: 0 = slot0, 1/2 = feeGrowthGlobal, 3 = liquidity.
  const MASK256 = (1n << 256n) - 1n;
  async function extsloadAt(poolId, offset) {
    const slot = '0x' + (((BigInt(poolStateSlot(poolId)) + BigInt(offset)) & MASK256)).toString(16).padStart(64, '0');
    const raw = await pmExtsload(slot);
    return BigInt(raw);
  }

  async function probeCandidate(c0, c1, fee, tickSpacing, strict) {
    const key = { currency0: c0, currency1: c1, fee: fee, tickSpacing: tickSpacing, hooks: NATIVE };
    try {
      const id = poolIdFromKey(key);
      const sqrtPriceX96 = (await extsloadAt(id, 0)) & ((1n << 160n) - 1n);
      if (sqrtPriceX96 === 0n) return null; // pool nunca foi inicializado
      const liquidity = await extsloadAt(id, 3);
      return { key: key, sqrtPriceX96: sqrtPriceX96, liquidity: liquidity };
        } catch (e) { if (strict) throw e; return null; }
  }

  // 2 estágios: fees comuns primeiro (5 sondas); as raras (9) só se nada foi achado
  const FEE_STAGE1 = FEE_TICK_CANDIDATES.filter(c => c[0] === 2500 ? c[1] === 50 : [100, 500, 3000, 10000].indexOf(c[0]) >= 0);
  const FEE_STAGE2 = FEE_TICK_CANDIDATES.filter(c => FEE_STAGE1.indexOf(c) < 0);
  async function probeStaged(c0, c1, strict) {
    for (const set of [FEE_STAGE1, FEE_STAGE2]) {
      let rpcErr = false;
      const res = await Promise.all(set.map(([fee, ts]) =>
        probeCandidate(c0, c1, fee, ts, strict).catch(() => { rpcErr = true; return null; })));
      const found = res.filter(Boolean).filter(f => f.liquidity > 0n);
      if (found.length) return found;
      if (rpcErr) { const e = new Error('RPC falhou ao procurar o pool'); e.rpcFail = true; throw e; }
    }
    return [];
  }
  async function probePoolKey(tokenAddr) {
    const [c0, c1] = sortCurrencies(tokenAddr, QUOTE_ADDR);
      const found = await probeStaged(c0, c1, true);
    if (!found.length) return null;
    found.sort((a, b) => (a.liquidity < b.liquidity ? 1 : a.liquidity > b.liquidity ? -1 : 0));
    return found[0];
  }

  async function scanPoolKeyFromLogs(tokenAddr) {
    const [c0, c1] = sortCurrencies(tokenAddr, QUOTE_ADDR);
    const events = await getPastEventsSafe(getPoolManager(), 'Initialize', {
      fromBlock: CONFIG.POOL_SCAN_FROM_BLOCK || 0,
      toBlock: 'latest',
      filter: { currency0: c0, currency1: c1 },
      maxMs: 10000 // antes varria da origem da chain (milhões de blocos) e travava em "Resolving pool…"
    });
    if (!events.length) return null;
    const ev = events[events.length - 1]; // o mais recente, se existir mais de um
    return {
      currency0: c0,
      currency1: c1,
      fee: Number(ev.returnValues.fee),
      tickSpacing: Number(ev.returnValues.tickSpacing),
      hooks: ev.returnValues.hooks
    };
  }

  async function resolvePoolKey(tokenAddr) {
    const cacheKey = tokenAddr.toLowerCase();
    if (poolKeyCache[cacheKey]) return poolKeyCache[cacheKey];

    // 1. override manual
    const overrides = CONFIG.POOL_KEY_OVERRIDES || {};
    const manual = overrides[tokenAddr] || overrides[cacheKey];
    if (manual) { poolKeyCache[cacheKey] = manual; return manual; }

    // 2. cache do navegador
    const cached = loadCachedKey(tokenAddr);
    if (cached) { poolKeyCache[cacheKey] = cached; return cached; }

    // 3. sonda por extsload (barato)
    const probed = await probePoolKey(tokenAddr);
    if (probed) {
      poolKeyCache[cacheKey] = probed.key;
      saveCachedKey(tokenAddr, probed.key);
      return probed.key;
    }

    // 4. varredura de logs (cara, mas acha pool com hook). Stock token da Robinhood não tem hook:
    //    se a sonda não achou pool contra a moeda de cotação, não existe — nem tenta varrer.
    const isStockTok = (CONFIG.STOCK_ASSETS || []).some(a => a && a.address && String(a.address).toLowerCase() === cacheKey);
    let scanned = null;
    if (!isStockTok) {
      try { scanned = await scanPoolKeyFromLogs(tokenAddr); }
      catch (e) { if (e && e.scanTimeout) throw new Error('No Uniswap V4 pool found for this token against ' + QUOTE_SYM + ' (busca nos logs excedeu 10s).'); throw e; }
    }
    if (scanned) {
      poolKeyCache[cacheKey] = scanned;
      saveCachedKey(tokenAddr, scanned);
      return scanned;
    }

    throw new Error('No Uniswap V4 pool found for this token against ' + QUOTE_SYM + ' yet.');
  }

  /* ------------------------------ render ------------------------------ */
  async function selectToken(t) {
    token = t;
    token.decimals = await tokenDecimals(t.address);
    fromInput.value = '';
    toInput.value = '';
    lastQuote = null;
    spotRetry = 0; spotNoPoolRetry = 0;
    render();
    refreshSpotRate();
  }

  function render() {
    if (!token) return;
    fromLabel.textContent = (I18N.t("js.you_pay"));
    toLabel.textContent = (I18N.t("js.you_receive"));
    if (isBuy) {
      fromBalance.textContent = 'Balance: ' + (fromBalance.dataset.cache || '—') + ' ' + PAYSYM();
      toBalance.textContent = 'Balance: ' + (toBalance.dataset.cache || '—') + ' ' + token.symbol;
    } else {
      fromBalance.textContent = 'Balance: ' + (fromBalance.dataset.cache || '—') + ' ' + token.symbol;
      toBalance.textContent = 'Balance: ' + (toBalance.dataset.cache || '—') + ' ' + QUOTE_SYM;
    }
    updateNote();
    refreshBalances();
  }

  function updateNote(extra) {
    if (!noteEl) return;
    noteEl.style.color = '';
    noteEl.textContent = extra || I18N.t('ui.real_on_chain_swap');
  }

  let balancesRaw = { quote: 0n, token: 0n };

  // Saldo do ativo de liquidação: eth_getBalance se for nativo, balanceOf se
  // for ERC20.
  async function quoteBalanceOf(account) {
    if (QUOTE_IS_NATIVE) return BigInt(await W3().eth.getBalance(account));
    return BigInt(await getErc20(QUOTE_ADDR).methods.balanceOf(account).call());
  }

  async function refreshBalances() {
    if (!token) return;
    const account = accounts[0];
    if (!account) {
      fromBalance.dataset.cache = ''; toBalance.dataset.cache = '';
      fromBalance.textContent = 'Balance: connect wallet';
      toBalance.textContent = '';
      return;
    }
    try {
      const [quoteBal, tokenBal] = await Promise.all([
        quoteBalanceOf(account),
        getErc20(token.address).methods.balanceOf(account).call()
      ]);
      let payBal = BigInt(quoteBal);
      if (pay) { try { payBal = BigInt(await getErc20(pay.address).methods.balanceOf(account).call()); } catch (e) { payBal = 0n; } }
      balancesRaw = { quote: BigInt(quoteBal), token: BigInt(tokenBal), pay: payBal };
      const quoteH = fmt(fromUnits(quoteBal, QUOTE_DEC));
      const payH = fmt(fromUnits(payBal.toString(), PAYDEC()));
      const tokenH = fmt(fromUnits(tokenBal, token.decimals));
      if (isBuy) {
        fromBalance.dataset.cache = payH; toBalance.dataset.cache = tokenH;
        fromBalance.textContent = 'Balance: ' + payH + ' ' + PAYSYM();
        toBalance.textContent = 'Balance: ' + tokenH + ' ' + token.symbol;
      } else {
        fromBalance.dataset.cache = tokenH; toBalance.dataset.cache = quoteH;
        fromBalance.textContent = 'Balance: ' + tokenH + ' ' + token.symbol;
        toBalance.textContent = 'Balance: ' + quoteH + ' ' + QUOTE_SYM;
      }
      mountMaxButton();
    } catch (e) { /* sem carteira/rpc, deixa os placeholders */ }
  }

  // Botão "Max" criado por JS pra não precisar mexer no CSS da página.
  function mountMaxButton() {
    if (!fromBalance || fromBalance.querySelector('.swap-max-btn')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swap-max-btn';
    b.textContent = 'MAX';
    b.style.cssText = 'margin-left:8px;padding:1px 7px;font-size:10px;font-weight:700;letter-spacing:.04em;' +
      'border-radius:6px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer;opacity:.75';
    b.addEventListener('click', async () => {
      let raw = isBuy ? (pay ? balancesRaw.pay : balancesRaw.quote) : balancesRaw.token;
      const dec = isBuy ? PAYDEC() : token.decimals;
      if (raw <= 0n) return;
      // Gastar 100% do saldo nativo deixa a carteira sem como pagar o gas da
      // própria transação. Reserva uma margem estimada pelo gasPrice atual.
      if (isBuy && !pay && QUOTE_IS_NATIVE) {
        let reserve = 300000000000000n; // 0.0003 ETH de piso
        try {
          const gp = BigInt(await W3().eth.getGasPrice());
          const est = gp * 600000n;
          if (est > reserve) reserve = est;
        } catch (e) { /* fica com o piso */ }
        raw = raw > reserve ? raw - reserve : 0n;
        if (raw <= 0n) { setStatus(status, 'Your ' + QUOTE_SYM + ' balance only covers gas.', 'error'); return; }
      }
      fromInput.value = fromUnits(raw.toString(), dec);
      scheduleQuote();
    });
    fromBalance.appendChild(b);
  }

  // Preço de referência (spot, pré-trade), sem custar gas nem precisar de
  // carteira conectada — vem do slot0 do pool, igual ao resto do app.
  let spotQuotePerToken = null;

    let spotSeq = 0, spotRetry = 0, spotNoPoolRetry = 0, spotRetryTimer = null;
  async function refreshSpotRate() {
    if (!token) return;
    const mySeq = ++spotSeq; // ignora respostas antigas (ex.: trocar Comprar/Vender rápido)
    clearTimeout(spotRetryTimer);
    rateValue.textContent = (I18N.t("js.resolving_pool"));
    try {
      let key = null, qDec = QUOTE_DEC, qSym = QUOTE_SYM;
      if (isBuy && pay) { // pagando em USDG etc.: o preço de referência vem do pool dessa moeda, não do pool em ETH
        const pk = await findPairKey(pay.address, token.address);
        if (pk) { key = pk; qDec = pay.decimals; qSym = pay.symbol; }
      }
      if (!key) key = await resolvePoolKey(token.address);
      const poolId = poolIdFromKey(key);
      const sqrtPriceX96 = await readPoolSqrtPrice(poolId, true);
      if (mySeq !== spotSeq) return;
      const tokenIsCurrency0 = key.currency0.toLowerCase() === token.address.toLowerCase();
      const quotePerToken = sqrtPriceToQuotePerToken(sqrtPriceX96, tokenIsCurrency0, qDec);
      if (!quotePerToken) { rateValue.textContent = (I18N.t("js.no_liquidity_yet")); spotQuotePerToken = null; return; }
           spotRetry = 0; spotNoPoolRetry = 0;
      spotQuotePerToken = quotePerToken;
      // número enorme/minúsculo vira notação científica (antes estourava o card) e ganha aviso, em vez de ser escondido
      const rf = (x) => (x >= 1e9 || x < 1e-6) ? x.toExponential(2) : fmt(x);
      const wild = (1 / quotePerToken) >= 1e9 || (1 / quotePerToken) < 1e-9;
      rateValue.textContent = (isBuy
        ? '1 ' + qSym + ' = ' + rf(1 / quotePerToken) + ' ' + token.symbol
        : '1 ' + token.symbol + ' = ' + rf(quotePerToken) + ' ' + qSym) + (wild ? ' ⚠' : '');
      if (wild) updateNote((I18N.t("js.low_quality_pool_the_quote")));
    } catch (e) {
      if (mySeq !== spotSeq) return;
      console.warn('[swap] resolvePoolKey/preço:', e && e.message ? e.message : e);
      const noPool = e && /No Uniswap V4 pool found/i.test(String(e.message || e));
      if (noPool) {
        spotQuotePerToken = null;
        if (spotNoPoolRetry < 6) {
          spotNoPoolRetry++;
          rateValue.textContent = (I18N.t("js.looking_up_pool")) + spotNoPoolRetry + '/6)';
          spotRetryTimer = setTimeout(refreshSpotRate, 2500 * spotNoPoolRetry);
        } else {
          rateValue.textContent = (I18N.t("js.no_quote_info"));
        }
        // não há pool com liquidez contra a moeda do swap: olha se o token negocia contra USDG/WETH e avisa
        if (typeof window.__stockProbe === 'function') {
          window.__stockProbe(token.address).then(function (r) {
            if (mySeq !== spotSeq) return;
            const live = (r && r.pools || []).filter(function (x) { return x.depth > 0; });
            if (!live.length) return;
            const vias = live.map(function (x) { return x.via + ' (~$' + Math.round(x.depth).toLocaleString('en-US') + (" "+I18N.t("js.of_depth")); }).join(', ');
            rateValue.textContent = (I18N.t("js.no_pool_on")+" ") + QUOTE_SYM;
            updateNote((I18N.t("js.this_token_only_has_liquidity")+" ") + vias + (live.some(function (x) { return x.via === 'USDG'; }) ? '. Troque "Você paga" para USDG.' : '.'));
          }).catch(function () {});
        }
        return;
      }
      // falha de RPC (não é falta de liquidez): mantém o último preço bom e tenta de novo
      rateValue.textContent = spotQuotePerToken ? rateValue.textContent : 'Reconnecting…';
      if (spotRetry < 4) { spotRetry++; spotRetryTimer = setTimeout(refreshSpotRate, 2000 * spotRetry); }
      else rateValue.textContent = 'Price unavailable — retry';
    }
  }

  /* ============================ COTAÇÃO AO VIVO ============================
     Usa o V4Quoter oficial (CONFIG.V4_QUOTER_ADDRESS) via eth_call. O Quoter
     roda o swap de verdade dentro de um unlock e reverte com o resultado, então
     ele já considera hooks, fee dinâmica e a profundidade real do book — nada
     de matemática reimplementada aqui. Como é eth_call, não gasta gas nem
     precisa de approve: dá pra cotar antes de a carteira estar conectada.
     Se o Quoter não estiver configurado (ou falhar), cai no preço spot do
     slot0, que é bom o bastante pra prévia — o valor que vale é o da simulação
     feita em doSwap(), logo antes de mandar a transação.
     ====================================================================== */
  function getV4Quoter() {
    if (isZeroAddr(CONFIG.V4_QUOTER_ADDRESS)) return null;
    return newContract(readWeb3, V4_QUOTER_ABI, CONFIG.V4_QUOTER_ADDRESS); // eth_call puro: não depende da rede da carteira
  }

  // [fix PoolNotInitialized] Se o Quoter falhar, confere via extsload se o pool dessa key realmente existe.
  // Se não existe (sqrtPrice 0), a key em cache/override estava velha: apaga e deixa o resolvePoolKey
  // achar de novo na próxima cotação. Se a própria checagem falhar (RPC), não apaga nada.
  async function dropKeyIfPoolDead(key, tokenAddr) {
    try {
      const sp = await readPoolSqrtPrice(poolIdFromKey(key), true);
      if (sp !== 0n) return false;
    } catch (e) { return false; }
    const k = String(tokenAddr).toLowerCase();
    delete poolKeyCache[k];
    try { localStorage.removeItem(LS_KEY(tokenAddr)); } catch (e) { /* ignore */ }
    console.warn('[swap] pool key inválida (PoolNotInitialized) removida do cache para', k, '- será resolvida de novo');
    return true;
  }

  async function quoteViaQuoter(key, zeroForOne, netIn) {
    const q = getV4Quoter();
    if (!q) return null;
    const res = await q.methods.quoteExactInputSingle({
      poolKey: key,
      zeroForOne: zeroForOne,
      exactAmount: netIn,
      hookData: '0x'
    }).call();
    const out = (res && (res.amountOut != null ? res.amountOut : res[0]));
    if (out == null) return null;
    return BigInt(out).toString();
  }

  function quoteFromSpot(netIn, inputDecimals, outputDecimals) {
    if (!spotQuotePerToken) return null;
    const netHuman = Number(fromUnits(netIn, inputDecimals));
    if (!isFinite(netHuman) || netHuman <= 0) return null;
    const outHuman = isBuy ? netHuman / spotQuotePerToken : netHuman * spotQuotePerToken;
    // toUnits() não entende notação científica, e toFixed() só evita expoente
    // abaixo de 1e21 — acima disso a prévia é abandonada (a simulação em
    // doSwap() dá o número certo de qualquer jeito).
    if (!isFinite(outHuman) || outHuman <= 0 || outHuman >= 1e21) return null;
    return toUnits(outHuman.toFixed(Math.min(outputDecimals, 18)), outputDecimals);
  }

  window.__stockSpot = async function (addr) {
    const key = await resolvePoolKey(addr);
    const sp = await readPoolSqrtPrice(poolIdFromKey(key));
    return sqrtPriceToQuotePerToken(sp, key.currency0.toLowerCase() === addr.toLowerCase(), QUOTE_DEC) || 0;
  };
  /* ---- Sonda de liquidez da lista Stock assets ----
     Os Stock Tokens da Robinhood Chain têm pool na Uniswap V4 contra USDG, WETH ou ETH nativo (na V4 o ETH nativo
     e o WETH são moedas DIFERENTES). A versão anterior só olhava o ETH nativo e por isso dava "sem liquidez" em
     token que tem pool. Agora olha as três cotações e devolve o melhor pool de cada uma; quem escolhe é o front.
     Só extsload (sem varrer logs). Falha de RPC lança erro (não vira "sem pool").
     Profundidade = 2 x reserva virtual do lado da cotação (estimativa: exata em full-range, superestima faixa estreita). */
  async function probeStrict(c0, c1, fee, ts) {
    const key = { currency0: c0, currency1: c1, fee: fee, tickSpacing: ts, hooks: NATIVE };
    const id = poolIdFromKey(key);
    const sp = (await extsloadAt(id, 0)) & ((1n << 160n) - 1n);
    if (sp === 0n) return null;
    return { key: key, sqrtPriceX96: sp, liquidity: await extsloadAt(id, 3) };
  }
  const PROBE_WETH = String(CONFIG.WETH_ADDRESS || '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73').toLowerCase(); // WETH da Robinhood Chain (Bags/1inch docs)
  const PROBE_USDG = (function () {
    const u = (CONFIG.PAY_TOKENS || []).filter(function (t) { return t && t.symbol === 'USDG' && t.address && !isZeroAddr(t.address); })[0];
    return String(u ? u.address : '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168').toLowerCase();
  })();
  const PROBE_QUOTES = [
    { sym: 'ETH', addr: NATIVE, kind: 'ETH' },
    { sym: 'WETH', addr: PROBE_WETH, kind: 'ETH' },
    { sym: 'USDG', addr: PROBE_USDG, kind: 'USD' }
  ];
  const PROBE_TIERS_1 = [[100, 1], [500, 10], [3000, 60], [10000, 200], [2500, 50], [2500, 25]];
  const PROBE_TIERS_2 = FEE_TICK_CANDIDATES.filter(function (c) { return !PROBE_TIERS_1.some(function (d) { return d[0] === c[0] && d[1] === c[1]; }); });
  const probeDecCache = {};
  async function probeQuoteDec(q) {
    if (q.kind === 'ETH') return 18;
    if (probeDecCache[q.addr] != null) return probeDecCache[q.addr];
    const d = Number(await getErc20(q.addr).methods.decimals().call()); // sem fallback pra 18: stablecoin costuma ter 6
    probeDecCache[q.addr] = d;
    return d;
  }
  function probeSummarize(a, q, dec, p) {
    const tokenIs0 = p.key.currency0.toLowerCase() === a;
    const sq = Number(p.sqrtPriceX96) / Math.pow(2, 96), L = Number(p.liquidity);
    const x = tokenIs0 ? L * sq : L / sq; // token=c0 -> cotação=c1: y=L*sqrtP ; token=c1 -> cotação=c0: x=L/sqrtP
    return {
      via: q.sym, kind: q.kind, fee: p.key.fee, ts: p.key.tickSpacing, key: p.key,
      price: sqrtPriceToQuotePerToken(p.sqrtPriceX96, tokenIs0, dec) || 0,
      depth: (p.liquidity > 0n && isFinite(x) && sq > 0) ? (2 * x) / Math.pow(10, dec) : 0
    };
  }
  const PK_LS = 'st_pk_v2';
  let pkMemo = null;
  function pkLoad() { if (pkMemo) return pkMemo; try { pkMemo = JSON.parse(localStorage.getItem(PK_LS) || '{}'); } catch (e) { pkMemo = {}; } return pkMemo; }
  function pkSave() { try { localStorage.setItem(PK_LS, JSON.stringify(pkMemo)); } catch (e) { /* quota/privado */ } }
  window.__stockProbe = async function (addr) {
    const a = String(addr).toLowerCase(), memo = pkLoad(), m = memo[a];
    // pools que já tinham liquidez (memória de 24h): relê só eles, 2 leituras cada
    if (m && Date.now() - m.at < 864e5) {
      const hits = [];
      for (const e of m.p) {
        const q = PROBE_QUOTES.filter(function (x) { return x.sym === e.v; })[0];
        if (!q) continue;
        const sc = sortCurrencies(a, q.addr), p = await probeStrict(sc[0], sc[1], e.f, e.t);
        if (p && p.liquidity > 0n) hits.push(probeSummarize(a, q, await probeQuoteDec(q), p));
      }
      if (hits.length) return { pools: hits };
    }
    const rows = [];
    for (const tiers of [PROBE_TIERS_1, PROBE_TIERS_2]) { // 2º estágio (fees raras) só se o 1º não achou liquidez
      for (const q of PROBE_QUOTES) {
        const sc = sortCurrencies(a, q.addr);
        const found = (await Promise.all(tiers.map(function (t) { return probeStrict(sc[0], sc[1], t[0], t[1]); }))).filter(Boolean);
        if (!found.length) continue;
        const dec = await probeQuoteDec(q);
        found.forEach(function (p) { rows.push(probeSummarize(a, q, dec, p)); });
      }
      if (rows.some(function (r) { return r.depth > 0; })) break;
    }
    const by = {};
    rows.forEach(function (r) { if (!by[r.via] || r.depth > by[r.via].depth) by[r.via] = r; });
    const pools = Object.keys(by).map(function (k) { return by[k]; });
    /* Pool inicializado mas com liquidez ATIVA zero/rasa no tick atual (LP fora da faixa de preço): o Quoter anda pelos ticks,
       então só ele diz se dá pra comprar. Compra de teste ~US$40; vale se rende >= 20% do que o spot prometia. */
    for (const r of pools) {
      if (!(r.kind === 'USD' ? r.depth < 40 : r.depth < 0.015)) continue;
      try {
        const q = PROBE_QUOTES.filter(function (x) { return x.sym === r.via; })[0], dec = await probeQuoteDec(q), amt = r.kind === 'USD' ? 40 : 0.015;
        const out = await quoteViaQuoter(r.key, zeroForOneFor(r.key, q.addr), toUnits(String(amt), dec));
        const td = await tokenDecimals(a), got = Number(out) / Math.pow(10, td), exp = r.price > 0 ? amt / r.price : 0;
        if (got > 0 && (exp === 0 || got >= exp * 0.2)) { r.depth = amt; r.qchk = true; }
      } catch (e) { /* Quoter reverte sem liquidez no alcance: continua "sem liquidez" */ }
    }
    const live = pools.filter(function (r) { return r.depth > 0 && !r.qchk; });
    if (live.length) { memo[a] = { at: Date.now(), p: live.map(function (r) { return { v: r.via, f: r.fee, t: r.ts }; }) }; pkSave(); }
    return { pools: pools };
  };
  window.__getStockAssets = function () { return CONFIG.STOCK_ASSETS || []; }; window.__stockAssets = (CONFIG.STOCK_ASSETS || []).filter(function (a) { return a && a.address; }); window.__explorer = (CONFIG.EXPLORER_BASE || '').replace(/\/+$/, '');
  /* ============================ TRAVA DE PREÇO ============================
     O Quoter devolve qualquer preenchimento, até de pool "poeira" (ex.: 1 ETH -> 0,000003 token) ou raso demais.
     Aqui a cotação é comparada com o preço de referência da lista (window.__stRef, vem da API de preços).
     - desvio > GUARD_WARN: mostra aviso e o impacto real;
     - desvio > GUARD_BLOCK: bloqueia o swap (clique e execução) e o minOut nunca fica abaixo do piso da referência.
     Sem preço de referência (ou sem USD da moeda paga) a trava não atua: known=false. */
  const GUARD_WARN = 0.15, GUARD_BLOCK = 0.30; // a referência vem de cache (CoinGecko) e pode estar alguns % defasada: só avisa acima de 15%
  const GUARD_STABLES = ['USDG', 'USDC', 'USDT', 'DAI', 'USD'];
  function guardUsdPerUnit(asset) {
    if (!asset) return null;
    const a = String(asset.address || '').toLowerCase(), sym = String(asset.symbol || '').toUpperCase();
    if (a === NATIVE.toLowerCase() || a === PROBE_WETH || sym === 'ETH' || sym === 'WETH') {
      const e = typeof window.__stEth === 'function' ? Number(window.__stEth()) : 0;
      return e > 0 && isFinite(e) ? e : null;
    }
    return GUARD_STABLES.indexOf(sym) >= 0 ? 1 : null;
  }
  // quoteAsset = moeda de liquidez ({address, symbol}); netInRaw = valor de entrada;
  // buying=true: paga quoteAsset e recebe o ativo; buying=false: vende o ativo e recebe quoteAsset
  function priceGuard(quoteAsset, netInRaw, inDec, outRaw, outDec, buying) {
    try {
      const ref = typeof window.__stRef === 'function' && token ? window.__stRef(token.address) : null;
      const qUsd = guardUsdPerUnit(quoteAsset);
      if (!(ref > 0) || !(qUsd > 0)) return { known: false, ok: true };
      const inH = Number(fromUnits(String(netInRaw), inDec)), outH = Number(fromUnits(String(outRaw), outDec));
      if (!(inH > 0) || !isFinite(inH) || !isFinite(outH)) return { known: false, ok: true };
      const fairOut = buying ? (inH * qUsd) / ref : (inH * ref) / qUsd;
      const ratio = outH / fairOut, dev = 1 - ratio;
      let floorRaw = 0n;
      const fl = fairOut * (1 - GUARD_BLOCK);
      if (isFinite(fl) && fl > 0 && fl < 1e21) { try { floorRaw = BigInt(toUnits(fl.toFixed(Math.min(outDec, 18)), outDec)); } catch (e) { floorRaw = 0n; } }
      const pct = Math.max(0, dev * 100);
      return {
        known: true, ok: dev <= GUARD_BLOCK, warn: dev > GUARD_WARN, impactPct: pct, floorRaw: floorRaw,
        reason: 'You would receive ' + (pct >= 99.9 ? '99.9+' : pct.toFixed(1)) + '% less than the market price (ref. US$ ' + ref.toLocaleString('en-US', { maximumSignificantDigits: 6 }) + (I18N.t("js.shallow_pool_or_no_real"))
      };
    } catch (e) { return { known: false, ok: true }; }
  }
  function applyGuardUI(g) {
    if (!g || !g.known) return;
    impactValue.innerHTML = (isFinite(g.impactPct) ? g.impactPct.toFixed(2) : '—') + '<small>%</small>';
    if (!noteEl) return;
    const paySym = (typeof PAYSYM === 'function') ? PAYSYM() : '', canUsdg = isBuy && paySym !== 'USDG';
    const advice = isBuy ? ' Recommended: reduce the amount of ' + paySym + (canUsdg ? ' or buy with USDG.' : '.') : ' Recommended: reduce the amount you are selling.';
    if (!g.ok) { noteEl.textContent += ' · ⛔ SWAP BLOCKED: ' + g.reason + advice; noteEl.style.color = '#ff6b6b'; }
    else if (g.warn) { noteEl.textContent += ' · ⚠ ' + g.impactPct.toFixed(1) + '% worse than the market price.' + advice; noteEl.style.color = '#f5a524'; }
  }

  function scheduleQuote() {
        if (Number(String(fromInput.value || '').replace(',', '.')) > 0) { toInput.value = '…'; }
    if (quoteTimer) clearTimeout(quoteTimer);
    quoteTimer = setTimeout(runQuote, 350); // debounce: não cota a cada tecla
  }
  /* cotação V3 só para mostrar no swap (somente leitura) */
  let v3OnlyQuote = false;
  const V3_NOEXEC = (" "+I18N.t("js.quote_only"));
  async function v3QuoteForSwap(payAddr, tokenAddr, netIn) {
    if (!v3On()) return null;
    try {
      const weth = CONFIG.WETH_ADDRESS || '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73';
      const a = (!payAddr || String(payAddr).toLowerCase() === NATIVE.toLowerCase()) ? weth : payAddr;
      const hop = await v3QuoteHop(a, tokenAddr, netIn);
      if (hop) return { out: hop.out, via: 'V3 ' + v3FeeTxt(hop.fee) };
      if (a.toLowerCase() === weth.toLowerCase()) return null;
      const h1 = await v3QuoteHop(a, weth, netIn);
      const h2 = h1 ? await v3QuoteHop(weth, tokenAddr, h1.out) : null;
      return h2 ? { out: h2.out, via: 'V3 ' + v3FeeTxt(h1.fee) + ' + ' + v3FeeTxt(h2.fee) + ' via WETH' } : null;
    } catch (e) { return null; }
  }
  async function runQuote() {
    if (!token) return;
    const amountStr = String(fromInput.value || '').trim().replace(',', '.');
    if (!amountStr || !(Number(amountStr) > 0)) {
      toInput.value = '';
      impactValue.innerHTML = '—';
      lastQuote = null;
      updateNote();
      return;
    }
        const seq = ++quoteSeq;
    v3OnlyQuote = false;
        if (isBuy && pay) return runQuotePay(amountStr, seq);
       if (isBuy && await runQuoteEthBest(amountStr, seq)) return;
    const inputDecimals = isBuy ? QUOTE_DEC : token.decimals;
    const outputDecimals = isBuy ? token.decimals : QUOTE_DEC;
    const outputSymbol = isBuy ? token.symbol : QUOTE_SYM;
    const inputSymbol = isBuy ? QUOTE_SYM : token.symbol;

    let amountIn;
    try { amountIn = toUnits(amountStr, inputDecimals); }
    catch (e) { return; }

    const netIn = BigInt(amountIn);
    if (netIn <= 0n) return;

    toInput.value = '…';
    try {
      const key = await resolvePoolKey(token.address);
      if (seq !== quoteSeq) return; // uma cotação mais nova já começou
      const zeroForOne = zeroForOneFor(key, isBuy ? QUOTE_ADDR : token.address);

      let out = null;
      try { out = await quoteViaQuoter(key, zeroForOne, netIn.toString()); }
      catch (e) {
        console.warn('[swap] V4Quoter falhou, usando spot:', e && e.message ? e.message : e);
        dropKeyIfPoolDead(key, token.address).then(function (dropped) { if (dropped) refreshSpotRate(); }).catch(function () {});
      }
      if (out == null) out = quoteFromSpot(netIn.toString(), inputDecimals, outputDecimals);
      if (seq !== quoteSeq) return;
      if (out == null || BigInt(out) <= 0n) { toInput.value = ''; return; }

      toInput.value = fmt(fromUnits(out, outputDecimals));
      lastQuote = {
        amountIn: amountIn.toString(), netIn: netIn.toString(),
        amountOut: out.toString(), key: key, zeroForOne: zeroForOne,
        inputDecimals: inputDecimals, outputDecimals: outputDecimals
      };
      const gd = priceGuard({ address: QUOTE_ADDR, symbol: QUOTE_SYM }, netIn.toString(), inputDecimals, out, outputDecimals, isBuy);
      lastQuote.guard = gd;

      // impacto de preço real: compara o preço de execução com o spot do slot0
      if (spotQuotePerToken) {
        const netH = Number(fromUnits(netIn.toString(), inputDecimals));
        const outH = Number(fromUnits(out, outputDecimals));
        const execQuotePerToken = isBuy ? (netH / outH) : (outH / netH);
        const impact = ((execQuotePerToken - spotQuotePerToken) / spotQuotePerToken) * (isBuy ? 1 : -1) * 100;
        impactValue.innerHTML = (isFinite(impact) ? Math.max(0, impact).toFixed(2) : '—') + '<small>%</small>';
      }

      updateNote('Quote: ' + fmtAmount(netIn.toString(), inputDecimals) + ' ' + inputSymbol +
                    ' → ~' + fmtAmount(out, outputDecimals) + ' ' + outputSymbol);
      applyGuardUI(gd);
    } catch (e) {
      if (seq !== quoteSeq) return;
      toInput.value = '';
      console.warn('[swap] quote:', e && e.message ? e.message : e);
    }
  }

  fromInput.addEventListener('input', scheduleQuote);
  { const _rq = runQuote; runQuote = async function () { const before = quoteSeq; try { return await _rq.apply(this, arguments); } finally { if (quoteSeq <= before + 1 && status && /^Calculando/.test(status.textContent || '')) { status.className = 'status'; status.textContent = ''; } } }; }
  tabsWrap.querySelectorAll('.trade-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      tabsWrap.querySelectorAll('.trade-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      isBuy = tab.dataset.ptab === 'buy';
      fromInput.value = ''; toInput.value = ''; lastQuote = null;
      impactValue.innerHTML = '—';
      render(); refreshSpotRate();
    });
  });

  dirBtn.addEventListener('click', () => {
    isBuy = !isBuy;
    tabsWrap.querySelectorAll('.trade-tab').forEach(t => t.classList.toggle('active', t.dataset.ptab === (isBuy ? 'buy' : 'sell')));
    fromInput.value = ''; toInput.value = ''; lastQuote = null;
    impactValue.innerHTML = '—';
    render(); refreshSpotRate();
  });

  // refaz saldos quando o usuário entra na aba Swap (a carteira pode ter
  // conectado enquanto ele estava em outra view)
  const swapNavTab = document.getElementById('swapNavTab');
  if (swapNavTab) swapNavTab.addEventListener('click', () => { refreshBalances(); refreshSpotRate(); });

  /* ============================ SLIPPAGE ============================
     A página Swap tem o próprio controle, independente do #slippageInput da
     aba de projeto — eram duas telas diferentes dividindo um input só, e a
     engrenagem daqui não abria nada porque nunca existiu painel atrás dela.
     Agora ela abre #swapSlippagePanel e o valor escolhido é o que alimenta
     applySwapSlippage() no envio. ==================================== */
  const DEFAULT_SWAP_SLIPPAGE_BP = 100n; // 1.00%

  function swapSlippageBp() {
    const el = document.getElementById('swapSlippageInput');
    if (!el) return DEFAULT_SWAP_SLIPPAGE_BP;
    const pct = Number(String(el.value).replace(',', '.'));
    if (!isFinite(pct) || pct <= 0) return DEFAULT_SWAP_SLIPPAGE_BP;
    return BigInt(Math.round(Math.min(pct, 50) * 100)); // teto de 50%
  }

  // minOut = esperado * (1 - slippage), nunca 0 (o contrato rejeita 0).
  function applySwapSlippage(expectedRaw) {
    const out = BigInt(expectedRaw);
    if (out <= 0n) throw new Error('The simulation returned 0 out — this pool has no usable liquidity for that size.');
    let min = (out * (10000n - swapSlippageBp())) / 10000n;
    if (min < 1n) min = 1n;
    return min.toString();
  }

  (function setupSwapSlippagePanel() {
    const gearBtn = document.getElementById('swapSlippageBtn');
    const panel = document.getElementById('swapSlippagePanel');
    const input = document.getElementById('swapSlippageInput');
    const badge = document.getElementById('swapSlippageBadge');
    const presets = panel ? panel.querySelectorAll('.slippage-preset') : [];
    if (!gearBtn || !panel || !input) return;

    function sync() {
      const num = Number(String(input.value).replace(',', '.'));
      const valid = isFinite(num) && num > 0;
      if (badge) {
        badge.textContent = (valid ? num : 1) + '%';
        badge.style.display = 'inline';
      }
      gearBtn.classList.toggle('set', valid && num !== 1);
      presets.forEach(pz => pz.classList.toggle('active', Number(pz.dataset.preset) === num));
    }

    gearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      panel.classList.toggle('open');
    });
    // clicar fora fecha; clicar dentro do painel não
    panel.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => panel.classList.remove('open'));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') panel.classList.remove('open');
    });
    presets.forEach(pz => {
      pz.addEventListener('click', () => { input.value = pz.dataset.preset; sync(); });
    });
    input.addEventListener('input', sync);
    sync();
  })();

  /* ======================= PAGAR COM STABLECOIN ======================= *
     Cotação (somente leitura) pagando com ETH, stablecoin ou outro ERC-20: o front acha a rota
     (pool direto moeda<->ativo; senão moeda->ETH->ativo). Não há execução nesta rede. -------------------- */
  function PAYSYM() { return pay ? pay.symbol : QUOTE_SYM; }
  function PAYDEC() { return pay ? pay.decimals : QUOTE_DEC; }

  const isStockAddr = (x) => { const k = String(x || '').toLowerCase(); return (CONFIG.STOCK_ASSETS || []).some(t => t && t.address && String(t.address).toLowerCase() === k); };
  const pairKeyCache = {};
  async function findPairKey(a, b) {
    const [c0, c1] = sortCurrencies(a, b);
    const ck = (c0 + '_' + c1).toLowerCase();
    if (pairKeyCache[ck]) return pairKeyCache[ck];
    let key = null;
    const found = await probeStaged(c0, c1);
    if (found.length) {
      const live = found.filter(f => f.liquidity > 0n);
      const pick = (live.length ? live : found).sort((x, y) => (x.liquidity < y.liquidity ? 1 : x.liquidity > y.liquidity ? -1 : 0))[0];
      key = pick.key;
    } else if (!isStockAddr(a) && !isStockAddr(b)) {
      try {
        const events = await getPastEventsSafe(getPoolManager(), 'Initialize', {
          fromBlock: CONFIG.POOL_SCAN_FROM_BLOCK || 0, toBlock: 'latest', filter: { currency0: c0, currency1: c1 }, maxMs: 10000
        });
        if (events.length) {
          const ev = events[events.length - 1];
          key = { currency0: c0, currency1: c1, fee: Number(ev.returnValues.fee), tickSpacing: Number(ev.returnValues.tickSpacing), hooks: ev.returnValues.hooks };
        }
      } catch (e) { /* sem logs: segue sem pool */ }
    }
    if (key) pairKeyCache[ck] = key; // só guarda achados; "não achou" pode mudar
    return key;
  }

  const payRouteCache = {};
  async function resolvePayRoute(p, stock) {
    const ck = (p.address + '_' + stock.address).toLowerCase();
    const hit = payRouteCache[ck];
    if (hit && Date.now() - hit.t < 60000) return hit.route;
    let route = null;
    const direct = await findPairKey(p.address, stock.address);
    if (direct) {
      route = { via: 'direct', hops: [{ key: direct, zeroForOne: zeroForOneFor(direct, p.address) }] };
    } else {
      const k1 = await findPairKey(p.address, NATIVE);      // moeda <-> ETH
      let k2 = null;
      if (k1) { try { k2 = await resolvePoolKey(stock.address); } catch (e) { k2 = null; } } // ETH <-> ativo
      if (k1 && k2) {
        route = { via: 'eth', hops: [
          { key: k1, zeroForOne: zeroForOneFor(k1, p.address) },
          { key: k2, zeroForOne: zeroForOneFor(k2, NATIVE) }
        ] };
      }
    }
    payRouteCache[ck] = { t: Date.now(), route: route };
    return route;
  }

  async function quoteRoute(route, netIn) {
    let amt = netIn;
    for (const h of route.hops) {
      const o = await quoteViaQuoter(h.key, h.zeroForOne, amt);
      if (o == null || BigInt(o) <= 0n) return null;
      amt = o;
    }
    return amt;
  }

  function routeText(route) {
    return route.via === 'direct' ? (I18N.t("js.direct_pool_2")) : (pay.symbol + ' → ETH → ' + token.symbol + ' in one transaction');
  }

  
  /* ===== PAGAR EM ETH, ROTEAR POR USDG (ETH -> USDG -> ativo, mesma transação) ===== */
  async function ethUsdgRoute() {
    const u = (CONFIG.PAY_TOKENS || []).filter(function (t) { return t && t.symbol === 'USDG' && t.address && !isZeroAddr(t.address); })[0];
    if (!u || !token) return null;
    const k1 = await findPairKey(NATIVE, u.address);
    if (!k1) return null;
    const k2 = await findPairKey(u.address, token.address);
    if (!k2) return null;
    return { via: 'usdg', hops: [
      { key: k1, zeroForOne: zeroForOneFor(k1, NATIVE) },
      { key: k2, zeroForOne: zeroForOneFor(k2, u.address) }
    ] };
  }

  /* ===== MELHOR ROTA POR COTAÇÃO REAL (ETH direto vs ETH -> USDG -> ativo) =====
     Antes o pool era escolhido pela maior `liquidity` bruta, número que não é comparável entre pools (pool "poeira"
     com preço absurdo pode ter liquidez enorme). Agora cada pool candidato é cotado no V4Quoter com o valor real e
     vence o que rende mais. A cotação é só de leitura; a execução continua sendo simulada antes de assinar. */
  const candCache = {};
  async function poolCandidates(a, b) {
    const sc = sortCurrencies(a, b), c0 = sc[0], c1 = sc[1];
    const ck = (c0 + '_' + c1).toLowerCase(), hit = candCache[ck];
    if (hit && Date.now() - hit.t < 300000) return hit.list;
    const found = (await Promise.all(FEE_TICK_CANDIDATES.map(function (c) { return probeCandidate(c0, c1, c[0], c[1]); })))
      .filter(Boolean).filter(function (f) { return f.liquidity > 0n; });
    if (found.length) candCache[ck] = { t: Date.now(), list: found }; // só guarda achados
    return found;
  }
  async function bestHop(inAddr, outAddr, amtRaw) {
    const cands = await poolCandidates(inAddr, outAddr);
    const res = await Promise.all(cands.map(async function (f) {
      const zfo = zeroForOneFor(f.key, inAddr);
      try {
        const o = await quoteViaQuoter(f.key, zfo, amtRaw);
        return (o != null && BigInt(o) > 0n) ? { key: f.key, zeroForOne: zfo, out: BigInt(o) } : null;
      } catch (e) { return null; } // pool sem liquidez no alcance: descarta
    }));
    return res.filter(Boolean).sort(function (x, y) { return x.out < y.out ? 1 : x.out > y.out ? -1 : 0; })[0] || null;
  }
  async function ethBestPlan(netInRaw) {
    const u = (CONFIG.PAY_TOKENS || []).filter(function (t) { return t && t.symbol === 'USDG' && t.address && !isZeroAddr(t.address); })[0];
    const direct = bestHop(NATIVE, token.address, netInRaw).catch(function () { return null; });
    const via = (async function () {
      if (!u) return { why: 'USDG não configurado em CONFIG.PAY_TOKENS' };
      const ud = u.decimals != null ? Number(u.decimals) : 6;
      if (!(await poolCandidates(NATIVE, u.address)).length) return { why: (I18N.t("js.couldn_t_find_an_eth")) };
      const h1 = await bestHop(NATIVE, u.address, netInRaw);
      if (!h1) {
        let t = BigInt(netInRaw), ok = null;
        for (let i = 0; i < 12 && t > 1000n; i++) { t = t / 2n; if (await bestHop(NATIVE, u.address, t.toString())) { ok = t; break; } }
        return { why: (I18N.t("js.the_eth_usdg_pool_can")+" ") + fmtAmount(netInRaw, 18) + ' ETH' + (ok ? (" "+I18N.t("js.accepts_up_to")) + fmtAmount(ok.toString(), 18) + ' ETH)' : '') };
      }
      if (!(await poolCandidates(u.address, token.address)).length) return { why: (I18N.t("js.couldn_t_find_pool_usdg")) + token.symbol + (" "+I18N.t("js.with_liquidity")) };
      const h2 = await bestHop(u.address, token.address, h1.out.toString());
      if (!h2) {
        // acha, por metades, o maior valor em ETH que a rota inteira aceita
        let t = BigInt(netInRaw), ok = null;
        for (let i = 0; i < 10 && t > 1000n; i++) {
          t = t / 2n;
          const a1 = await bestHop(NATIVE, u.address, t.toString());
          if (a1 && await bestHop(u.address, token.address, a1.out.toString())) { ok = t; break; }
        }
        return { why: (I18N.t("js.the_usdg_pool")) + token.symbol + (" "+I18N.t("js.can_t_handle")) + fmtAmount(h1.out.toString(), ud) + (" "+I18N.t("js.usdg_at_once")) + (ok ? (" "+I18N.t("js.this_route_accepts_up_to")) + fmtAmount(ok.toString(), 18) + (" "+I18N.t("js.eth_fee_already_deducted")) : '') };
      }
      return { out: h2.out, route: { via: 'usdg', hops: [{ key: h1.key, zeroForOne: h1.zeroForOne }, { key: h2.key, zeroForOne: h2.zeroForOne }] } };
    })().catch(function (e) { console.warn('[swap] ETH→USDG→' + token.symbol + ':', e && e.message ? e.message : e); return { why: (I18N.t("js.error_quoting_the_route")) + String((e && e.message) || e).slice(0, 60) + ')' }; });
    const r = await Promise.all([direct, via]);
    return { direct: r[0], via: r[1] };
  }

  /* ===== AJUSTE AUTOMÁTICO DE VALOR =====
     Se o valor digitado não cabe na rota (pool raso: sem cotação, ou preço pior que GUARD_BLOCK da referência),
     procura o maior valor que cabe (metades + bisseção) e cota esse. A entrada é preenchida com o valor ajustado. */
  async function evalEth(netRaw) {
    const plan = await ethBestPlan(netRaw);
    const dOut = plan.direct ? plan.direct.out : 0n, vOut = (plan.via && plan.via.out) ? plan.via.out : 0n;
    const out = vOut > dOut ? vOut : dOut;
    if (out <= 0n) return { ok: false };
    const g = priceGuard({ address: QUOTE_ADDR, symbol: QUOTE_SYM }, netRaw, QUOTE_DEC, out, token.decimals, true);
    return { ok: g.ok };
  }
  async function ethFindMax(netRaw, seq) {
    let hi = BigInt(netRaw), lo = null, t = hi;
    for (let i = 0; i < 9; i++) {
      t = t / 2n; if (t < 1000n) break;
      if (seq !== quoteSeq) return null;
      if ((await evalEth(t.toString())).ok) { lo = t; break; }
      hi = t;
    }
    if (lo == null) return null;
    for (let i = 0; i < 4; i++) {
      if (seq !== quoteSeq) return null;
      const mid = (lo + hi) / 2n;
      if ((await evalEth(mid.toString())).ok) lo = mid; else hi = mid;
    }
    return lo;
  }

  async function runQuoteEthBest(amountStr, seq, adj) {
    try {
      if (String(QUOTE_ADDR).toLowerCase() !== NATIVE.toLowerCase()) return false;
      const amountIn = toUnits(amountStr, QUOTE_DEC);
      const netIn = BigInt(amountIn);
      if (netIn <= 0n) return false;
      const plan = await ethBestPlan(netIn.toString());
      if (seq !== quoteSeq) return true;
      const dOut = plan.direct ? plan.direct.out : 0n, vOut = (plan.via && plan.via.out) ? plan.via.out : 0n;
      if (!adj) {
        const o0 = vOut > dOut ? vOut : dOut;
        const g0 = o0 > 0n ? priceGuard({ address: QUOTE_ADDR, symbol: QUOTE_SYM }, netIn.toString(), QUOTE_DEC, o0, token.decimals, true) : null;
        if (!g0 || !g0.ok) { // não cabe: tenta achar o maior valor que cabe
          toInput.value = '…';
          const mx = await ethFindMax(netIn.toString(), seq);
          if (seq !== quoteSeq) return true;
          if (mx && mx > 0n) {
            const grossMax = mx * 98n / 100n; // 2% de folga p/ o preço mexer até assinar
            const human = Number(fromUnits(grossMax.toString(), QUOTE_DEC));
            if (human > 0 && isFinite(human)) {
              const e10 = Math.floor(Math.log10(human)), mag = Math.pow(10, e10 - 2);
              const adjStr = (Math.floor(human / mag) * mag).toFixed(Math.min(18, Math.max(0, 2 - e10)));
              if (Number(adjStr) > 0 && Number(adjStr) < Number(amountStr)) {
                fromInput.value = adjStr;
                return await runQuoteEthBest(adjStr, seq, { from: amountStr });
              }
            }
          }
        }
      }
            if (dOut <= 0n && vOut <= 0n) {
        const v3 = await v3QuoteForSwap(NATIVE, token.address, netIn);
        if (seq !== quoteSeq) return true;
        if (v3) {
          v3OnlyQuote = true; lastQuote = null; impactValue.innerHTML = '—';
          toInput.value = fmt(fromUnits(v3.out.toString(), token.decimals));
          updateNote((I18N.t("js.quote_via_uniswap")+" ") + v3.via + ' · ~' + fmtAmount(v3.out.toString(), token.decimals) + ' ' + token.symbol + V3_NOEXEC);
          return true;
        }
        toInput.value = ''; lastQuote = null; impactValue.innerHTML = '—';
        updateNote((I18N.t("js.no_liquidity_on")+" ") + QUOTE_SYM + '/' + token.symbol + (plan.via && plan.via.why ? (" "+I18N.t("js.via_usdg_unavailable")+" ") + plan.via.why : ''));
        if (noteEl) noteEl.style.color = '#ff6b6b';
        return true;
      }
      const useVia = vOut > dOut, out = useVia ? vOut : dOut;
      toInput.value = fmt(fromUnits(out.toString(), token.decimals));
      lastQuote = { amountIn: amountIn.toString(), netIn: netIn.toString(), amountOut: out.toString(),
                    inputDecimals: QUOTE_DEC, outputDecimals: token.decimals };
      if (useVia) lastQuote.route = plan.via.route;
      else { lastQuote.key = plan.direct.key; lastQuote.zeroForOne = plan.direct.zeroForOne; }
      impactValue.innerHTML = '—';
      updateNote((adj ? (I18N.t("js.amount_adjusted_from")+" ") + adj.from + ' para ' + amountStr + ' ' + QUOTE_SYM + (" "+I18N.t("js.the_most_the_liquidity_accepts")+" ") : '') + (useVia ? (I18N.t("js.no_good_liquidity_on")+" ") + QUOTE_SYM + '/' + token.symbol + ': seu ' + QUOTE_SYM + (" "+I18N.t("js.will_be_swapped_to_usdg")+" ") + token.symbol : (I18N.t("js.direct_pool")+" ") + QUOTE_SYM + '/' + token.symbol) +
                    ' · ~' + fmtAmount(out.toString(), token.decimals) + ' ' + token.symbol +
                    ((!useVia && plan.via && plan.via.why) ? (" "+I18N.t("js.via_usdg_unavailable")+" ") + plan.via.why : ''));
      const gd = priceGuard({ address: QUOTE_ADDR, symbol: QUOTE_SYM }, netIn.toString(), QUOTE_DEC, out, token.decimals, true);
      lastQuote.guard = gd;
      applyGuardUI(gd);
      return true;
    } catch (e) { console.warn('[swap] melhor rota ETH:', e && e.message ? e.message : e); return false; }
  }

  // Preço efetivo da compra (o que você realmente paga por unidade) vs spot do pool: explica a diferença do preço listado.
  function effPriceNote(amountIn, netIn, out) {
    try {
      if (!/^(USDG|USDT|USDC|DAI|BUSD|FDUSD)$/.test(String(pay.symbol))) return '';
      const spot = typeof window.__stPxUsd === 'function' ? window.__stPxUsd({ address: token.address }) : 0;
      if (!(spot > 0)) return '';
      const gi = Number(fromUnits(amountIn.toString(), pay.decimals)), ni = Number(fromUnits(netIn.toString(), pay.decimals)), o = Number(fromUnits(out.toString(), token.decimals));
      if (!(o > 0)) return '';
      const rest = (ni / o / spot - 1) * 100;
      return (" "+I18N.t("js.effective_price")) + (gi / o).toFixed(2) + ' (spot $' + spot.toFixed(2) + ' · ' + (I18N.t("js.pool_impact").replace(/^%\s*·\s*/, '')+" ") + (rest >= 0 ? '+' : '') + rest.toFixed(1) + '%)' + (rest > 5 ? ' ⚠ impacto alto' : '');
    } catch (e) { return ''; }
  }
  async function runQuotePay(amountStr, seq) {
    let amountIn;
    try { amountIn = toUnits(amountStr, pay.decimals); } catch (e) { return; }
    const netIn = BigInt(amountIn);
    if (netIn <= 0n) return;
    toInput.value = '…';
    try {
      const route = await resolvePayRoute(pay, token);
      if (seq !== quoteSeq) return;
           if (!route) {
        const v3 = await v3QuoteForSwap(pay.address, token.address, netIn);
        if (seq !== quoteSeq) return;
        if (v3) {
          v3OnlyQuote = true; lastQuote = null; impactValue.innerHTML = '—';
          toInput.value = fmt(fromUnits(v3.out.toString(), token.decimals));
          updateNote((I18N.t("js.quote_via_uniswap")+" ") + v3.via + ' · ~' + fmtAmount(v3.out.toString(), token.decimals) + ' ' + token.symbol + V3_NOEXEC);
          return;
        }
        toInput.value = ''; lastQuote = null; impactValue.innerHTML = '—';
        updateNote((I18N.t("js.no_route_for")+" ") + pay.symbol + ' → ' + token.symbol + (I18N.t("js.no_direct_pool_and_no")+" ") + pay.symbol + '/ETH pool');
        return;
      }
      const out = await quoteRoute(route, netIn.toString());
      if (seq !== quoteSeq) return;
      if (out == null || BigInt(out) <= 0n) { toInput.value = ''; lastQuote = null; updateNote('Could not quote this route right now'); return; }
      toInput.value = fmt(fromUnits(out, token.decimals));
      lastQuote = { amountIn: amountIn.toString(), netIn: netIn.toString(), amountOut: out.toString(), route: route,
                    inputDecimals: pay.decimals, outputDecimals: token.decimals };
      impactValue.innerHTML = '—';
      const gd = priceGuard(pay, netIn.toString(), pay.decimals, out, token.decimals, true);
      lastQuote.guard = gd;
      updateNote('Route: ' + routeText(route) + ' ·'+
                    ' · ~' + fmtAmount(out, token.decimals) + ' ' + token.symbol +
                    effPriceNote(amountIn, netIn, out));
      applyGuardUI(gd);
    } catch (e) {
      if (seq !== quoteSeq) return;
      toInput.value = '';
      console.warn('[swap] quote (pay):', e && e.message ? e.message : e);
    }
  }


  // decimals() é leitura pura e imutável. O wrapper web3 falhava com "Returned values aren't valid"
  // quando o RPC ativo respondia "0x" (sem contrato). Aqui o eth_call vai DIRETO (fetch) a cada RPC de
  // CONFIG.READ_RPC_URLS em paralelo e vale o primeiro que devolver um uint256 válido (0..255).
  // Se todos falharem, a mensagem lista o motivo de cada RPC (nada de erro genérico).
  // [fix 429] decimals() é imutável: cache em memória + localStorage (nunca mais refaz a leitura),
  // chamadas simultâneas do mesmo token viram uma só, e a leitura crua (abaixo) não dispara mais
  // os 9 RPCs de uma vez.
  const DEC_COOL = {};        // url -> timestamp até quando evitar (levou 429)
  const DEC_MEM = {};         // addr(lower) -> decimals
  const DEC_INFLIGHT = {};    // addr(lower) -> Promise
  const DEC_LS = 'dec_v1_' + (CONFIG.CHAIN_ID || '') + '_';
  function readTokenDecimals(addr) {
    const k = String(addr).toLowerCase();
    if (DEC_MEM[k] != null) return Promise.resolve(DEC_MEM[k]);
    try {
      const v = localStorage.getItem(DEC_LS + k);
      if (v != null && v !== '') { const n = Number(v); if (n >= 0 && n <= 255) { DEC_MEM[k] = n; return Promise.resolve(n); } }
    } catch (e) { /* storage indisponível */ }
    if (DEC_INFLIGHT[k]) return DEC_INFLIGHT[k];
    const p = readTokenDecimalsRaw(addr).then(function (d) {
      DEC_MEM[k] = d;
      try { localStorage.setItem(DEC_LS + k, String(d)); } catch (e) { /* quota/privado */ }
      return d;
    }).finally(function () { delete DEC_INFLIGHT[k]; });
    DEC_INFLIGHT[k] = p;
    return p;
  }
  async function readTokenDecimalsRaw(addr) {
    const urls = [];
    try { (typeof readRpcOrder !== 'undefined' ? readRpcOrder : []).concat(CONFIG.READ_RPC_URLS || []).forEach(function (u) { if (u && urls.indexOf(u) < 0) urls.push(u); }); } catch (e) { (CONFIG.READ_RPC_URLS || []).forEach(function (u) { if (urls.indexOf(u) < 0) urls.push(u); }); }
    const reasons = [];
    const host = function (u) { try { return new URL(u).host; } catch (e) { return String(u).slice(0, 30); } };
    const one = async function (url) {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 8000) : null;
      try {
        const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctrl ? ctrl.signal : undefined,
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: addr, data: '0x313ce567' }, 'latest'] }) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const j = await res.json();
        if (j.error) throw new Error('RPC error: ' + (j.error.message || JSON.stringify(j.error)));
        const r = String(j.result || '');
        if (!/^0x[0-9a-fA-F]{64}$/.test(r)) throw new Error(r === '0x' || r === '' ? 'no contract code at this address on this RPC' : 'unexpected result ' + r.slice(0, 20));
        const d = Number(BigInt(r));
        if (!(d >= 0 && d <= 255)) throw new Error('decimals out of range: ' + d);
        return d;
      } catch (e) {
        reasons.push(host(url) + ': ' + ((e && e.name === 'AbortError') ? 'timeout' : ((e && e.message) || e)));
        throw e;
      } finally { if (timer) clearTimeout(timer); }
    };
    if (urls.length) {
      try {
        // "hedged": tenta um RPC por vez (os que levaram 429 recentemente vão pro fim da fila).
        // Se o atual demorar >1,5s ou falhar, dispara o próximo; o primeiro válido vence.
        return await new Promise(function (resolve, reject) {
          const now = Date.now();
          const order = urls.filter(function (u) { return !(DEC_COOL[u] > now); }).concat(urls.filter(function (u) { return DEC_COOL[u] > now; }));
          let left = order.length, i = 0, done = false, timer = null;
          const next = function () {
            if (done || i >= order.length) return;
            const u = order[i++];
            one(u).then(function (d) {
              if (!done) { done = true; clearTimeout(timer); resolve(d); }
            }, function (e) {
              if (/429/.test(String((e && e.message) || e))) DEC_COOL[u] = Date.now() + 8000;
              if (done) return;
              clearTimeout(timer);
              if (--left === 0) { done = true; reject(new Error('all RPCs failed')); } else next();
            });
            if (!done && i < order.length) { clearTimeout(timer); timer = setTimeout(next, 1500); }
          };
          next();
        });
      } catch (e) { /* cai pro fallback abaixo */ }
    }
    try { return Number(await getErc20(addr).methods.decimals().call()); }
    catch (e2) { throw new Error('decimals() failed for ' + addr + ' | ' + reasons.join(' | ') + ' | wallet: ' + ((e2 && e2.message) || e2)); }
  }

  /* Diagnóstico: no console, `await __diagPools()` (token selecionado) ou `await __diagPools('0x…')`.
     Lista, para ETH/WETH/USDG x todos os fee/tickSpacing (hook = 0), o que existe no PoolManager:
     liquidez, profundidade aprox. e preço implícito. Pool com HOOK não aparece (a sonda só olha hooks=0). */
  window.__diagPools = async function (addr) {
    const a = String(addr || (token && token.address) || '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(a)) { console.warn('[diag] informe o endereço do token'); return []; }
    const per = await Promise.all(PROBE_QUOTES.map(async function (q) {
      const dec = await probeQuoteDec(q), sc = sortCurrencies(a, q.addr), out = [];
      const res = await Promise.all(FEE_TICK_CANDIDATES.map(function (c) { return probeStrict(sc[0], sc[1], c[0], c[1]).then(function (p) { return { c: c, p: p }; }, function (e) { return { c: c, err: String((e && e.message) || e).slice(0, 50) }; }); }));
      res.forEach(function (r) {
        if (r.err) out.push({ quote: q.sym, fee: r.c[0], tickSpacing: r.c[1], erro: r.err });
        else if (r.p) { const s2 = probeSummarize(a, q, dec, r.p); out.push({ quote: q.sym, fee: r.c[0], tickSpacing: r.c[1], liquidity: r.p.liquidity.toString(), profundidade_usd_aprox: Math.round(s2.depth), preco_cotacao_por_token: s2.price }); }
      });
      return out;
    }));
    const rows = [].concat.apply([], per);
    console.info('[diag] token', a, '· RPC ativo:', readRpcOrder[0], '· pools encontrados (hooks=0):', rows.length);
    if (console.table) console.table(rows);
    return rows;
  };

  /* ---- Uniswap V3 (Robinhood Chain): descoberta por factory.getPool + cotação no QuoterV2 ----
     Só leitura (eth_call). Cada fee tier existente é cotado de verdade e vence o que rende mais:
     não depende de estimar profundidade. Pools criados e sem liquidez são ignorados. */
  const V3_FACTORY_ABI = [{ inputs: [{ name: 'a', type: 'address' }, { name: 'b', type: 'address' }, { name: 'fee', type: 'uint24' }], name: 'getPool', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' }];
  const V3_POOL_ABI = [{ inputs: [], name: 'liquidity', outputs: [{ name: '', type: 'uint128' }], stateMutability: 'view', type: 'function' }];
  const V3_QUOTER_ABI = [{ inputs: [{ components: [
    { internalType: 'address', name: 'tokenIn', type: 'address' }, { internalType: 'address', name: 'tokenOut', type: 'address' },
    { internalType: 'uint256', name: 'amountIn', type: 'uint256' }, { internalType: 'uint24', name: 'fee', type: 'uint24' },
    { internalType: 'uint160', name: 'sqrtPriceLimitX96', type: 'uint160' }], internalType: 'struct IQuoterV2.QuoteExactInputSingleParams', name: 'params', type: 'tuple' }],
    name: 'quoteExactInputSingle', outputs: [{ name: 'amountOut', type: 'uint256' }, { name: 'sqrtPriceX96After', type: 'uint160' },
    { name: 'initializedTicksCrossed', type: 'uint32' }, { name: 'gasEstimate', type: 'uint256' }], stateMutability: 'nonpayable', type: 'function' }];
  const v3Cfg = () => CONFIG.UNISWAP_V3 || null;
  const v3On = () => { const c = v3Cfg(); return !!(c && c.ENABLED && c.FACTORY && !isZeroAddr(c.FACTORY) && c.QUOTER_V2 && !isZeroAddr(c.QUOTER_V2)); };
  const v3Pools = {}; // "a_b" -> { t, list:[{fee,pool}] }
  async function v3PoolsFor(a, b) {
    const ck = [String(a).toLowerCase(), String(b).toLowerCase()].sort().join('_');
    const hit = v3Pools[ck];
    if (hit && Date.now() - hit.t < 300000) return hit.list;
    const c = v3Cfg(), fac = newContract(lowW3(), V3_FACTORY_ABI, c.FACTORY);
    const found = await Promise.all((c.FEES || [100, 500, 3000, 10000]).map(async function (fee) {
      const pool = await fac.methods.getPool(a, b, fee).call(); // revert/RPC: propaga erro (não vira "sem pool")
      if (!pool || isZeroAddr(pool)) return null;
      let liq = 0n;
      try { liq = BigInt(await newContract(lowW3(), V3_POOL_ABI, pool).methods.liquidity().call()); } catch (e) { return { fee: fee, pool: pool, dead: false }; }
      return liq > 0n ? { fee: fee, pool: pool } : null; // criado mas sem liquidez
    }));
    const list = found.filter(function (x) { return x && !x.dead; });
    v3Pools[ck] = { t: Date.now(), list: list };
    return list;
  }
  // melhor cotação de um hop entre os fee tiers existentes: { out:BigInt, fee } ou null
  async function v3QuoteHop(tin, tout, amt) {
    const list = await v3PoolsFor(tin, tout);
    if (!list.length) return null;
    const q = newContract(lowW3(), V3_QUOTER_ABI, v3Cfg().QUOTER_V2);
    const res = await Promise.all(list.map(async function (p) {
      try {
        const r = await q.methods.quoteExactInputSingle({ tokenIn: tin, tokenOut: tout, amountIn: amt.toString(), fee: p.fee, sqrtPriceLimitX96: 0 }).call();
        const o = BigInt(r.amountOut != null ? r.amountOut : r[0]);
        return o > 0n ? { out: o, fee: p.fee } : null;
      } catch (e) { return null; } // quoter reverte sem liquidez no alcance
    }));
    return res.filter(Boolean).sort(function (x, y) { return x.out < y.out ? 1 : x.out > y.out ? -1 : 0; })[0] || null;
  }
  const v3FeeTxt = (f) => String(Number((f / 10000).toFixed(2))).replace('.', ',') + '%';

  // Comparador de rotas (V3): USDG -> ativo direto; senão USDG -> WETH -> ativo.
  window.__rcQuoteRobinhoodV3 = async function (stockAddr, usd) {
    if (!v3On()) return { ok: false, reason: 'Uniswap V3 desativado ou sem endereços em CONFIG.UNISWAP_V3' };
    const u = (CONFIG.PAY_TOKENS || []).filter(function (t) { return t && t.symbol === 'USDG' && t.address && !isZeroAddr(t.address); })[0];
    if (!u) return { ok: false, reason: 'USDG não configurado em CONFIG.PAY_TOKENS' };
    const dec = await Promise.all([readTokenDecimals(u.address), readTokenDecimals(stockAddr)]);
    const amountIn = BigInt(toUnits(Number(usd).toFixed(6).replace(/0+$/, '').replace(/\.$/, ''), dec[0]));
    const netIn = amountIn;
    let hop = await v3QuoteHop(u.address, stockAddr, netIn), via;
    if (hop) via = (I18N.t("js.usdg_asset_v3")+" ") + v3FeeTxt(hop.fee) + ')';
    else {
      const weth = CONFIG.WETH_ADDRESS || '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73';
      const h1 = await v3QuoteHop(u.address, weth, netIn);
      const h2 = h1 ? await v3QuoteHop(weth, stockAddr, h1.out) : null;
      if (!h1 || !h2) return { ok: false, reason: (I18N.t("js.no_v3_pool_with_liquidity")) };
      hop = h2; via = (I18N.t("js.usdg_weth_asset_v3")+" ") + v3FeeTxt(h1.fee) + ' + ' + v3FeeTxt(h2.fee) + ')';
    }
    return { ok: true, out: Number(fromUnits(hop.out.toString(), dec[1])), via: via };
  };

  // Comparador de rotas: cota "quanto do ativo eu recebo por X dólares" na Robinhood Chain,
  // 100% on-chain (V4 Quoter), pagando em USDG. Sem oráculo nem API: o dólar já é o USDG.
  // Reaproveita resolvePayRoute (pool direto USDG/ativo, senão USDG -> ETH -> ativo).
  window.__rcQuoteRobinhood = async function (stockAddr, usd) {
    const u = (CONFIG.PAY_TOKENS || []).filter(function (t) { return t && t.symbol === 'USDG' && t.address && !isZeroAddr(t.address); })[0];
    if (!u) return { ok: false, reason: 'USDG não configurado em CONFIG.PAY_TOKENS' };
    const dec = await Promise.all([readTokenDecimals(u.address), readTokenDecimals(stockAddr)]);
    const route = await resolvePayRoute({ address: u.address, symbol: 'USDG', decimals: dec[0] }, { address: stockAddr });
    if (!route) return { ok: false, reason: (I18N.t("js.no_usdg_asset_pool_and")) };
    const amountIn = BigInt(toUnits(Number(usd).toFixed(6).replace(/0+$/, '').replace(/\.$/, ''), dec[0]));
    const netIn = amountIn;
    const out = await quoteRoute(route, netIn.toString());
    if (out == null || BigInt(out) <= 0n) return { ok: false, reason: (I18N.t("js.no_liquidity_for_this_amount")) };
    return {
      ok: true,
      out: Number(fromUnits(out.toString(), dec[1])),
      via: route.via === 'direct' ? (I18N.t("js.usdg_asset_direct_pool")) : (I18N.t("js.usdg_eth_asset")),
      needsMultihop: false
    };
  };

  // Painel "Melhor rota": estado atual do formulário (lado, ativo, moeda de pagamento, valor digitado)
  window.__rhSwapState = function () {
    return {
      isBuy: isBuy,
      address: token ? token.address : null,
      symbol: token ? token.symbol : null,
      paySym: PAYSYM(),
      payNative: !pay && QUOTE_IS_NATIVE,
      amount: String(fromInput.value || '').trim().replace(',', '.')
    };
  };
  // Painel "Melhor rota": aplica uma rota escolhida no formulário da Robinhood (compra: ETH ou USDG -> ativo)
  window.__rhApply = async function (o) {
    const want = String(o.address || '').toLowerCase();
    const chip = Array.prototype.filter.call(grid.querySelectorAll('.swap-token-chip'), function (c) { return (c.dataset.addr || '').toLowerCase() === want; })[0];
    if (!chip) throw new Error('ativo não disponível na Robinhood Chain');
    const buyTab = tabsWrap.querySelector('.trade-tab[data-ptab="buy"]');
    if (!isBuy && buyTab) buyTab.click();
    const ready = function () { return token && String(token.address).toLowerCase() === want && token.decimals != null; };
    if (!(token && String(token.address).toLowerCase() === want)) chip.click();
    for (let i = 0; i < 50 && !ready(); i++) await new Promise(function (r) { setTimeout(r, 100); });
    if (!ready()) throw new Error('não consegui carregar o ativo');
    let p = null;
    if (o.kind === 'stable') {
      p = window.__swapPay.list().filter(function (t) { return t.symbol === 'USDG'; })[0] || null;
      if (!p) throw new Error('USDG não configurado em CONFIG.PAY_TOKENS');
    }
    await window.__swapPay.set(p);
    fromInput.value = o.amount; fromInput.dispatchEvent(new Event('input'));
  };
  // ETH nativo -> dólar (USDG) via V4 Quoter (eth_call). Só converte o valor digitado para o painel de rotas.
  window.__rcEthToUsd = async function (amountEth) {
    const u = (CONFIG.PAY_TOKENS || []).filter(function (t) { return t && t.symbol === 'USDG' && t.address && !isZeroAddr(t.address); })[0];
    if (!u) throw new Error('USDG não configurado em CONFIG.PAY_TOKENS');
    const dec = await readTokenDecimals(u.address);
    const key = await findPairKey(NATIVE, u.address);
    if (!key) throw new Error('sem pool ETH/USDG');
    const amountIn = BigInt(toUnits(String(amountEth), 18));
    const out = await quoteViaQuoter(key, zeroForOneFor(key, NATIVE), amountIn.toString());
    if (out == null || BigInt(out) <= 0n) throw new Error('sem liquidez ETH/USDG');
    return Number(fromUnits(out, dec));
  };

  // API usada pelo seletor "You pay" (script do token picker)
  window.__swapPay = {
    get: function () { return pay ? { symbol: pay.symbol, logo: pay.logo || '' } : null; },
    list: function () {
      return (CONFIG.PAY_TOKENS || []).filter(function (t) { return t && t.address && !isZeroAddr(t.address); })
        .map(function (t) { return { address: t.address, symbol: t.symbol, decimals: t.decimals, logo: t.logo || '' }; });
    },
    lookup: async function (addr) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new Error('Invalid address');
      const c = getErc20(addr);
      const sym = await newContract(readWeb3, ERC20_ABI, addr).methods.symbol().call().catch(function () { return c.methods.symbol().call(); });
      return { address: addr, symbol: String(sym).slice(0, 12), decimals: await readTokenDecimals(addr), logo: '' };
    },
    set: async function (p) {
      if (p && p.decimals == null) p = Object.assign({}, p, { decimals: await readTokenDecimals(p.address) });
      pay = p || null;
      fromInput.value = ''; toInput.value = ''; lastQuote = null; impactValue.innerHTML = '—';
      render();
      refreshSpotRate(); // o preço de referência muda com a moeda de pagamento
      document.dispatchEvent(new Event('swappaychange'));
    }
  };

  /* ------------------------ swap (somente cotação) ------------------------
     Nesta rede não há execução: o app não usa contrato intermediário. Os swaps
     são executados na Solana, direto pela Jupiter (solana.js). */
  submitBtn.addEventListener('click', function () { setStatus(status, I18N.t('js.quote_only'), 'pending'); });
  submitBtn.disabled = true;
  submitBtn.textContent = I18N.t('js.quote_only');

  /* ------------------------------- boot ------------------------------- */
  (async function boot() {
    await loadQuoteDecimals();
    updateNote();
    renderGrid();
  })();

  // spot rate de referência se atualiza sozinha a cada 20s (o slot0 muda a
  // cada trade de outra pessoa) — sem isso o "Rate" ficaria parado.
  setInterval(() => refreshSpotRate(), 20000);
  // saldo muda quando a carteira conecta/troca de conta fora desta view
  setInterval(() => { if (accounts[0]) refreshBalances(); }, 15000);
})();
