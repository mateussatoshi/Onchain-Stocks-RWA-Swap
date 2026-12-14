/* =============================================================================
   Preço ao vivo — PancakeSwap V3, BSC. MÓDULO ISOLADO: web3 e contratos
   próprios, não toca em CONFIG/web3/readWeb3/sendTx/quote* do swap Robinhood.

   Só cota tokens com `route` já VETADO manualmente em tokens.js (10 bstocks
   checados contra liquidez real — ver pool-liquidity-check.json). Pros outros
   36 tokens xStocks/Ondo na BSC, continua "—": nenhum preço é estimado ou
   adivinhado. `onshareDiscoverV3Pool` abaixo existe pra quando alguém decidir
   vetar mais tokens, mas NÃO roda sozinho.

   Gatilho: cmp-script (aba Mercado) chama window.cmpOnRowsRendered(rows)
   depois de montar a tabela, se a função existir. Preenche as células com
   data-cmp-px="<address>" que o cmp-script já deixou no DOM.
   ========================================================================= */
(function () {
  'use strict';
  if (typeof Web3 === 'undefined' || !window.RWA) return;

  const RWA = window.RWA;
  const BNB_CFG = RWA.chains && RWA.chains.bnb;
  const BSC_RPC = 'https://bsc-dataseed.binance.org/'; // RPC público, sem chave — troque se tiver um mais confiável

  const QUOTER_ABI = [{
    "inputs": [{
      "components": [
        { "internalType": "address", "name": "tokenIn", "type": "address" },
        { "internalType": "address", "name": "tokenOut", "type": "address" },
        { "internalType": "uint256", "name": "amountIn", "type": "uint256" },
        { "internalType": "uint24", "name": "fee", "type": "uint24" },
        { "internalType": "uint160", "name": "sqrtPriceLimitX96", "type": "uint160" }
      ], "internalType": "struct IQuoterV2.QuoteExactInputSingleParams", "name": "params", "type": "tuple"
    }], "name": "quoteExactInputSingle",
    "outputs": [
      { "internalType": "uint256", "name": "amountOut", "type": "uint256" },
      { "internalType": "uint160", "name": "sqrtPriceX96After", "type": "uint160" },
      { "internalType": "uint32", "name": "initializedTicksCrossed", "type": "uint32" },
      { "internalType": "uint256", "name": "gasEstimate", "type": "uint256" }
    ], "stateMutability": "nonpayable", "type": "function"
  }];
  const ERC20_DECIMALS_ABI = [{ "constant": true, "inputs": [], "name": "decimals", "outputs": [{ "name": "", "type": "uint8" }], "stateMutability": "view", "type": "function" }];
  const FACTORY_ABI = [{ "inputs": [{ "name": "tokenA", "type": "address" }, { "name": "tokenB", "type": "address" }, { "name": "fee", "type": "uint24" }], "name": "getPool", "outputs": [{ "name": "pool", "type": "address" }], "stateMutability": "view", "type": "function" }];

  let bscWeb3 = null, quoterContract = null;
  const decimalsCache = {}; // address.toLowerCase() -> number

  function getBscWeb3() {
    if (!bscWeb3) {
      bscWeb3 = new Web3(new Web3.providers.HttpProvider(BSC_RPC));
      const quoterAddr = BNB_CFG && BNB_CFG.venues && BNB_CFG.venues.pancakeV3 && BNB_CFG.venues.pancakeV3.quoter;
      if (quoterAddr) quoterContract = new bscWeb3.eth.Contract(QUOTER_ABI, quoterAddr);
    }
    return bscWeb3;
  }

  async function decimalsOf(addr) {
    const key = addr.toLowerCase();
    if (decimalsCache[key] != null) return decimalsCache[key];
    try {
      const c = new bscWeb3.eth.Contract(ERC20_DECIMALS_ABI, addr);
      const d = Number(await c.methods.decimals().call());
      decimalsCache[key] = d;
      return d;
    } catch (e) {
      decimalsCache[key] = 18; // padrão BEP-20 quando a leitura falha
      return 18;
    }
  }

  /* Preço de 1 token em termos da moeda de cotação da rota (USDT ou WBNB),
     via QuoterV2.quoteExactInputSingle (eth_call, sem gastar gas, sem
     precisar de carteira). Nunca estima — se a chamada falhar, devolve null
     e a célula mostra erro, não um número chutado. */
  async function quoteTokenPrice(tokenAddr, route) {
    getBscWeb3();
    if (!quoterContract) throw new Error('quoter não configurado (quoter ausente em tokens.js)');
    const quoteAddr = BNB_CFG.quoteTokens[route.quoteSide];
    if (!quoteAddr) throw new Error('quoteToken ' + route.quoteSide + ' não encontrado em tokens.js');

    const [tokenDec, quoteDec] = await Promise.all([decimalsOf(tokenAddr), decimalsOf(quoteAddr)]);
    const amountIn = (10n ** BigInt(tokenDec)).toString(); // cota o preço de 1 token inteiro

    const res = await quoterContract.methods.quoteExactInputSingle({
      tokenIn: tokenAddr, tokenOut: quoteAddr, amountIn: amountIn, fee: route.fee, sqrtPriceLimitX96: 0
    }).call();
    const amountOutRaw = BigInt(res.amountOut != null ? res.amountOut : res[0]);
    const price = Number(amountOutRaw) / (10 ** quoteDec);

    // USDT já é ~1:1 com dólar — usa direto. WBNB precisa converter: em vez de
    // API de preço de terceiro (proibido no projeto), usa o MESMO pool-ponte
    // WBNB/USDT real (PancakeSwap, ~$10.2M de liquidez) pra cotar on-chain
    // quanto esse valor em WBNB vale em USDT agora. Nunca inventa número.
    let usd = route.quoteSide === 'USDT' ? price : null;
    if (route.quoteSide === 'WBNB') {
      const bridge = BNB_CFG.venues.pancakeV3.bridgeWbnbUsdt;
      if (bridge && bridge.pool) {
        try {
          const usdtAddr = BNB_CFG.quoteTokens.USDT;
          const usdtDec = await decimalsOf(usdtAddr);
          const bridgeRes = await quoterContract.methods.quoteExactInputSingle({
            tokenIn: quoteAddr, tokenOut: usdtAddr, amountIn: amountOutRaw.toString(), fee: bridge.fee, sqrtPriceLimitX96: 0
          }).call();
          const usdtRaw = BigInt(bridgeRes.amountOut != null ? bridgeRes.amountOut : bridgeRes[0]);
          usd = Number(usdtRaw) / (10 ** usdtDec);
        } catch (e) {
          console.warn('[bnb-pricing] falhou convertendo WBNB->USD via pool-ponte', e);
          // usd continua null — mostra só o valor em WBNB, não finge que converteu
        }
      }
    }
    return { price, quoteSide: route.quoteSide, usd };
  }

  function fmtPrice(p) {
    if (p.usd != null) {
      // ~$ porque, pro lado WBNB, é conversão via pool on-chain no instante da
      // consulta — não é cotação oficial de dólar, é o melhor dado sem API de terceiro.
      const prefix = p.quoteSide === 'USDT' ? '$' : '≈$';
      return prefix + p.usd.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
    }
    // sem conversão disponível: mostra na moeda nativa da rota mesmo
    const digits = p.price >= 1 ? 4 : 8;
    return p.price.toLocaleString('pt-BR', { maximumFractionDigits: digits }) + ' ' + p.quoteSide;
  }

  async function fillOne(cell, address, route) {
    try {
      const p = await quoteTokenPrice(address, route);
      cell.classList.remove('cmp-px-err');
      cell.innerHTML = esc(fmtPrice(p));
      if (p.usd != null) cell.setAttribute('data-usd', String(p.usd)); else cell.removeAttribute('data-usd');
      if (typeof window.cmpPremiumRefresh === 'function') window.cmpPremiumRefresh();
      cell.title = (cell.title ? cell.title + ' — ' : '') +
        (I18N.t("js.live_on_chain_quote")+" ") + p.price.toLocaleString('pt-BR', { maximumFractionDigits: 8 }) + ' ' + p.quoteSide +
        (p.usd != null && p.quoteSide !== 'USDT' ? ' (≈$' + p.usd.toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + (" "+I18N.t("js.via_wbnb_usdt_pool")) : '');
    } catch (e) {
      cell.classList.add('cmp-px-err');
      cell.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> erro';
      cell.title = (cell.title ? cell.title + ' — ' : '') + (I18N.t("js.quote_failed")+" ") + e.message;
      console.warn('[bnb-pricing] falha cotando', address, e);
    }
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  /* Chamado pelo cmp-script depois de montar a tabela. `rows` são os tokens
     já filtrados/ordenados que aparecem na tela — só processa os que têm
     chain:'bnb' + route (os outros já ficaram "—" estático no HTML).
     Sequencial, não paralelo: gentil com o RPC público. */
  window.cmpOnRowsRendered = async function (rows) {
    if (!BNB_CFG || !Array.isArray(rows)) return;
    const targets = rows.filter(x => x.chain === 'bnb' && x.route);
    for (const x of targets) {
      const cell = document.querySelector('[data-cmp-px="' + CSS.escape(x.address) + '"][data-cmp-pc="bnb"]');
      if (!cell) continue; // usuário já trocou de ticker antes de chegar aqui
      await fillOne(cell, x.address, x.route);
    }
  };

  /* ===========================================================================
     Indexador dormente — NÃO roda sozinho. Serve pra quando alguém decidir
     vetar mais tokens (os 36 xStocks/Ondo na BSC ainda sem rota em tokens.js).
     Mesma lógica do discover-bsc-pools.html, exposta aqui pra uso no console:

       await onshareDiscoverV3Pool('0xTOKEN...', 'USDT')   // ou 'WBNB'

     Devolve {fee, pool} do melhor pool encontrado nos fee tiers padrão da
     Pancake, ou null. NÃO verifica liquidez real — isso ainda precisa do
     mesmo passo manual de check-bsc-pool-liquidity.html antes de confiar.
     ========================================================================= */
  window.onshareDiscoverV3Pool = async function (tokenAddr, quoteSide) {
    getBscWeb3();
    if (!BNB_CFG || !BNB_CFG.venues || !BNB_CFG.venues.pancakeV3) throw new Error('config pancakeV3 ausente em tokens.js');
    const quoteAddr = BNB_CFG.quoteTokens[quoteSide];
    if (!quoteAddr) throw new Error('quoteSide inválido: ' + quoteSide);
    const factory = new bscWeb3.eth.Contract(FACTORY_ABI, BNB_CFG.venues.pancakeV3.factory);
    const feeTiers = [100, 500, 2500, 10000];
    for (const fee of feeTiers) {
      const pool = await factory.methods.getPool(tokenAddr, quoteAddr, fee).call();
      if (pool && pool.toLowerCase() !== '0x0000000000000000000000000000000000000000') {
        console.log('[onshareDiscoverV3Pool] achou pool fee=' + fee + ' pool=' + pool + ' — LEMBRE de checar liquidez real antes de vetar em tokens.js');
        return { fee, pool };
      }
    }
    return null;
  };
})();
