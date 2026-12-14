  
  /* =====================================================================
     CONFIG — endereços fixos no código, não vêm mais do front-end.
     Confira cada endereço no explorer antes de usar.
     ===================================================================== */
  /* Sem a lib Web3 carregada, nada abaixo funciona. Em vez de a página morrer
     com "Web3 is not defined" no console (e ficar num "Loading..." eterno),
     avisamos na própria tela qual é o problema. */
  if (typeof Web3 === 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
      const area = document.getElementById('tokenListArea');
      const msg = 'Could not load the Web3 library (both unpkg and jsDelivr failed). ' +
                  (I18N.t("js.check_your_connection_ad_blocker"));
      if (area) area.innerHTML = '<div class="empty">' + msg + '</div>';
      console.error('[web3] ' + msg);
    });
    throw new Error('Web3 indisponível — script interrompido.');
  }

  const CONFIG = {
    /* ---------------------- ENDEREÇOS DOS CONTRATOS ----------------------
       Endereços usados pelo Swap e pela leitura de preços. ---------------- */
    POOL_MANAGER_ADDRESS:   '0x8366a39CC670B4001A1121B8F6A443A643e40951', // PoolManager V4 oficial da Robinhood Chain (confirmado)
    // V4Quoter OFICIAL da Uniswap na Robinhood Chain. Usado SÓ para cotar
    // (eth_call, não gasta gas, não precisa de approve). Ele roda o swap de
    // verdade dentro de um unlock e reverte devolvendo o amountOut exato, já
    // considerando hooks e fee dinâmica. Se ficar em 0x000...0, ou se a call
    // falhar, a página cai no preço spot do slot0 para a prévia — o número
    // que vale é sempre o da simulação feita logo antes de enviar a tx.
    // CONFIRA este endereço no explorer antes de confiar nele.
    V4_QUOTER_ADDRESS: '0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94',

    // Uniswap V3 na Robinhood Chain (chainId 4663). Hoje usado SÓ para COTAR no painel
    // "Melhor rota entre emissores" (eth_call no QuoterV2, sem gas e sem approve).
    // Não há execução de swap nesta rede (sem contrato intermediário). CONFIRA os endereços no explorer antes de confiar neles.
    UNISWAP_V3: {
      ENABLED: true,
      FACTORY:       '0x1f7d7550B1b028f7571E69A784071F0205FD2EfA',
      QUOTER_V2:     '0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7',
      FEES: [100, 500, 3000, 10000]
    },

    // Bloco a partir do qual procurar o evento Initialize do PoolManager.
    // Só é usado se a sonda por extsload não achar o pool (caso de pool COM
    // hook). Deixar em 0 funciona, mas é lento em RPC público — coloque o
    // bloco de criação dos pools quando souber.
    // (21212969 = valor herdado da varredura original; ajuste se os pools das ações forem anteriores a esse bloco)
    POOL_SCAN_FROM_BLOCK: 21212969,

    /* Se você JÁ sabe o PoolKey de algum ativo, cole aqui e a página pula a
       descoberta inteira (mais rápido e imune a RPC ruim). Formato:
         '0xEnderecoDoToken': {
           currency0: '0x...', currency1: '0x...',  // ordenados: c0 < c1
           fee: 3000, tickSpacing: 60,
           hooks: '0x0000000000000000000000000000000000000000'
         }
       Os endereços aqui são case-insensitive. */
    POOL_KEY_OVERRIDES: {},
    /* Ativo de liquidação do Swap (o outro lado do par contra cada Stock
       Token). Agora é o ETH NATIVO da Robinhood Chain: endereço 0x000...0,
       que é como a Uniswap V4 representa a moeda nativa — em V4 não existe
       WETH obrigatório, nativo é uma Currency de primeira classe e sempre
       vira currency0 do PoolKey.
       Consequências práticas de usar nativo:
         - comprar NÃO precisa de approve (o valor vai em msg.value);
         - vender entrega o ETH direto na carteira, sem unwrap;
         - o saldo vem de eth_getBalance, não de balanceOf.
       Para voltar a cotar em USDG (stablecoin da Paxos), troque as três
       linhas abaixo por:
         SWAP_QUOTE_TOKEN:    '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
         SWAP_QUOTE_SYMBOL:   'USDG',
         SWAP_QUOTE_DECIMALS: 18, // CONFIRME com decimals() no explorer: stablecoins costumam ter 6, não 18
       O resto da página se adapta sozinho — nenhuma outra mudança é
       necessária. Atenção: os pools precisam EXISTIR contra o ativo
       escolhido. Se um Stock Token só tiver pool contra USDG, a página vai
       dizer "Sem info de cotação" pra ele em ETH, e isso está correto. */
    SWAP_QUOTE_TOKEN:        '0x0000000000000000000000000000000000000000', // ETH nativo
    SWAP_QUOTE_SYMBOL:       'ETH',
    SWAP_QUOTE_DECIMALS:     18,
    // Logo do ativo de liquidação (ETH/USDG/o que estiver acima), usado no
    // círculo do seletor de token do Swap. Arquivo local, mesma pasta do HTML.
    SWAP_QUOTE_LOGO:         'img/eth.png',
    /* Moedas aceitas no "You pay" ao COMPRAR, além do ETH. O front detecta a rota
       sozinho: 1) pool direto moeda/ativo; 2) senão moeda -> ETH -> ativo
       transação (somente cotação).
       Endereço 0x000...0 = ignorado. Confira cada endereço no explorer antes de usar.
       O usuário também pode colar qualquer endereço ERC-20 direto no seletor. */
    PAY_TOKENS: [
      { symbol: 'USDG', address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', logo: '' }, // ERC-20 do USDG na Robinhood Chain (docs.paxos.com). NÃO usar 0x0d54…28d1: é o OFT Wrapper da LayerZero
      { symbol: 'USDC', address: '0x0000000000000000000000000000000000000000', logo: '' }, // TODO: endereço na Robinhood Chain
      { symbol: 'USDT', address: '0x0000000000000000000000000000000000000000', logo: '' }, // TODO
      { symbol: 'DAI',  address: '0x0000000000000000000000000000000000000000', logo: '' }  // TODO
    ],
    TWITTER_URL:  'https://x.com/',   // TODO: cole o link real
    TELEGRAM_URL: 'https://t.me/',      // TODO: cole o link real
    /* ---------------------- REDE ROBINHOOD CHAIN -------------------------
       chainId 4663, L2 Arbitrum Orbit, gas em ETH. Confirme sempre no
       explorer oficial antes de apontar fundos reais pra qualquer endereço
       novo daqui. --------------------------------------------------------- */
    CHAIN_ID: 4663,
    NETWORK_NAME: 'Robinhood Chain',
    NATIVE_SYMBOL: 'ETH',
    NATIVE_DECIMALS: 18,
    EXPLORER_BASE: 'https://robin.etherscan.io',

    /* -------------------- STOCK ASSETS (tokenized) -----------------------
       Cada item: { name, symbol, logoUrl, description, address, chain,
       verified, assetClass }. Deixe vazio até existir um dataset real —
       a página Stock assets mostra um empty state honesto em vez de
       inventar ativos. ------------------------------------------------- */
    STOCK_ASSETS: [
  {
    name: "NVIDIA",
    symbol: "NVDA",
    logoUrl: "https://financialmodelingprep.com/image-stock/NVDA.png",
    description: (I18N.t("js.nvidia_robinhood_token_economic_exposure")),
    address: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Tesla",
    symbol: "TSLA",
    logoUrl: "https://financialmodelingprep.com/image-stock/TSLA.png",
    description: (I18N.t("js.tesla_robinhood_token_economic_exposure")),
    address: "0x322F0929c4625eD5bAd873c95208D54E1c003b2d",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Apple",
    symbol: "AAPL",
    logoUrl: "https://financialmodelingprep.com/image-stock/AAPL.png",
    description: (I18N.t("js.apple_robinhood_token_economic_exposure")),
    address: "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Amazon",
    symbol: "AMZN",
    logoUrl: "https://financialmodelingprep.com/image-stock/AMZN.png",
    description: (I18N.t("js.amazon_robinhood_token_economic_exposure")),
    address: "0x12f190a9F9d7D37a250758b26824B97CE941bF54",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Microsoft",
    symbol: "MSFT",
    logoUrl: "https://financialmodelingprep.com/image-stock/MSFT.png",
    description: (I18N.t("js.microsoft_robinhood_token_economic_exposure")),
    address: "0xe93237C50D904957Cf27E7B1133b510C669c2e74",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "SpaceX",
    symbol: "SPCX",
    logoUrl: "https://financialmodelingprep.com/image-stock/SPCX.png",
    description: (I18N.t("js.spacex_class_a_robinhood_token")),
    address: "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Meta Platforms",
    symbol: "META",
    logoUrl: "https://financialmodelingprep.com/image-stock/META.png",
    description: (I18N.t("js.meta_platforms_robinhood_token_economic")),
    address: "0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Alphabet",
    symbol: "GOOGL",
    logoUrl: "https://financialmodelingprep.com/image-stock/GOOGL.png",
    description: (I18N.t("js.alphabet_class_a_robinhood_token")),
    address: "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "AMD",
    symbol: "AMD",
    logoUrl: "https://financialmodelingprep.com/image-stock/AMD.png",
    description: (I18N.t("js.advanced_micro_devices_robinhood_token")),
    address: "0x86923f96303D656E4aa86D9d42D1e57ad2023fdC",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Palantir",
    symbol: "PLTR",
    logoUrl: "https://financialmodelingprep.com/image-stock/PLTR.png",
    description: (I18N.t("js.palantir_technologies_robinhood_token_economic")),
    address: "0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Netflix",
    symbol: "NFLX",
    logoUrl: "https://financialmodelingprep.com/image-stock/NFLX.png",
    description: (I18N.t("js.netflix_robinhood_token_economic_exposure")),
    address: "0xE0444EF8BF4eD74f74FD73686e2ddF4C1c5591E8",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Intel",
    symbol: "INTC",
    logoUrl: "https://financialmodelingprep.com/image-stock/INTC.png",
    description: (I18N.t("js.intel_robinhood_token_economic_exposure")),
    address: "0xc72b96e0e48ecd4dc75e1e45396e26300bc39681",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "GameStop",
    symbol: "GME",
    logoUrl: "https://financialmodelingprep.com/image-stock/GME.png",
    description: (I18N.t("js.gamestop_robinhood_token_economic_exposure")),
    address: "0x1b0e319c6a659f002271b69db8a7df2f911c153e",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Coinbase",
    symbol: "COIN",
    logoUrl: "https://financialmodelingprep.com/image-stock/COIN.png",
    description: (I18N.t("js.coinbase_global_robinhood_token_economic")),
    address: "0x6330D8C3178a418788dF01a47479c0ce7CCF450b",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Strategy",
    symbol: "MSTR",
    logoUrl: "https://financialmodelingprep.com/image-stock/MSTR.png",
    description: (I18N.t("js.strategy_ex_microstrategy_robinhood_token")),
    address: "0xec262a75e413fAfD0dF80480274532C79D42da09",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "Broadcom",
    symbol: "AVGO",
    logoUrl: "https://financialmodelingprep.com/image-stock/AVGO.png",
    description: (I18N.t("js.broadcom_robinhood_token_economic_exposure")),
    address: "0x156e175dd063a8ce274c50654ef40e0032b3fbcf",
    chain: "robinhood",
    verified: true,
    assetClass: "equity",
  },
  {
    name: "SPDR S&P 500 ETF",
    symbol: "SPY",
    logoUrl: "https://financialmodelingprep.com/image-stock/SPY.png",
    description: (I18N.t("js.spy_robinhood_token_economic_exposure")),
    address: "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C",
    chain: "robinhood",
    verified: true,
    assetClass: "etf",
  },
  {
    name: "Invesco QQQ",
    symbol: "QQQ",
    logoUrl: "https://financialmodelingprep.com/image-stock/QQQ.png",
    description: (I18N.t("js.qqq_robinhood_token_economic_exposure")),
    address: "0xD5f3879160bc7c32ebb4dC785F8a4F505888de68",
    chain: "robinhood",
    verified: true,
    assetClass: "etf",
  },
  {
    name: "iShares 0-3 Month Treasury",
    symbol: "SGOV",
    logoUrl: "https://financialmodelingprep.com/image-stock/SGOV.png",
    description: (I18N.t("js.sgov_robinhood_token_economic_exposure")),
    address: "0x92fd66527192e3e61d4ddd13322aa222de86f9b5",
    chain: "robinhood",
    verified: true,
    assetClass: "etf",
  },
],

    /* Pool de RPCs HTTP. Todos são testados em paralelo no carregamento e o
       mais rápido vira o ativo; se ele falhar no meio da sessão, o app cai
       automaticamente pro próximo (failoverReadRpc). Deixe pelo menos um
       endereço válido aqui — se todos falharem, o app avisa na tela. */
    READ_RPC_URLS: [
        'https://rpc.mainnet.chain.robinhood.com',
        'https://rpc-robinhood.globalstake.io',
        'https://robinhood-mainnet.gateway.tatum.io',
        'https://robinhood-rpc.publicnode.com',
        'https://robinhood.rpc.blxrbdn.com',
        'https://rpc-robinhood.blockmachine.io',
        'https://robinhood.api.pocket.network',
        'https://rpc.ordofi.network',
        'https://lb.routeme.sh/rpc/evm/4663',
        'https://rpc.nodeflare.app/robinhood/public',
      ],

    /* Slot da mapping `pools` dentro do PoolManager da Uniswap V4. No
       v4-core oficial é 6 (StateLibrary.POOLS_SLOT). Só mexa aqui se a ARC
       tiver deployado uma build modificada do PoolManager — se estiver
       errado, o preço pós-migração lido via extsload vem zerado e o app cai
       no fallback (último preço conhecido / evento Swap). */
    POOLS_MAPPING_SLOT: 6,

    /* ------------------------- WalletConnect -----------------------------
       TODO: crie um Project ID próprio do Onshare em https://cloud.reown.com e
       cadastre o domínio do site na allowlist. Enquanto estiver com o placeholder,
       o botão "or use External Wallet" fica escondido e a carteira injetada segue funcionando. ---- */
    WC_PROJECT_ID: '37da189894c9481b4f48e406933eaa62', // TODO: ID herdado de outro projeto; troque pelo do Onshare
    WC_APP_NAME: 'Onshare'
  };
  // js/wallet/wallet.js (módulo ES) lê a config por aqui
  window.ARC_CONFIG = CONFIG;
  /* Tokens/redes vêm do tokens.js; o STOCK_ASSETS inline acima fica só como reserva. O swap lê todos os itens sem filtrar chain, por isso forSwap() só devolve chains com swap:true. */
  if (window.RWA && typeof RWA.forSwap === "function" && RWA.forSwap().length) CONFIG.STOCK_ASSETS = RWA.forSwap();

  

  // Símbolo do ativo nativo, usado em toda a UI. Centralizado aqui pra você
  // trocar num lugar só.
  const NSYM = CONFIG.NATIVE_SYMBOL || 'native';

  // endereço "nativo" (ativo da própria rede) usado em buy()/sell() do SwapRouter
  const NATIVE = '0x0000000000000000000000000000000000000000';

  /* ================= ABIs ================= */
  // ERC20 mínima, usada pra ler símbolo/decimais/saldo/allowance do ativo de cotação (DAI, USDT, etc)
  const ERC20_ABI = [
    {"inputs":[],"name":"name","outputs":[{"internalType":"string","name":"","type":"string"}],"stateMutability":"view","type":"function"},
    {"inputs":[],"name":"symbol","outputs":[{"internalType":"string","name":"","type":"string"}],"stateMutability":"view","type":"function"},
    {"inputs":[],"name":"decimals","outputs":[{"internalType":"uint8","name":"","type":"uint8"}],"stateMutability":"view","type":"function"},
    {"inputs":[{"internalType":"address","name":"account","type":"address"}],"name":"balanceOf","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},
    {"inputs":[{"internalType":"address","name":"owner","type":"address"},{"internalType":"address","name":"spender","type":"address"}],"name":"allowance","outputs":[{"internalType":"uint256","name":"","type":"uint256"}],"stateMutability":"view","type":"function"},
    {"inputs":[{"internalType":"address","name":"spender","type":"address"},{"internalType":"uint256","name":"amount","type":"uint256"}],"name":"approve","outputs":[{"internalType":"bool","name":"","type":"bool"}],"stateMutability":"nonpayable","type":"function"}
  ];

  /* Uniswap V4 é um singleton: não existe mais contrato "pair" por par. Todo
     estado de todos os pools vive dentro do PoolManager, endereçado por
     poolId = keccak256(abi.encode(PoolKey)). Por isso:
       - o feed de trades pós-migração lê o evento Swap DO POOLMANAGER,
         filtrado por poolId (indexado), em vez do Swap de um par;
       - o preço é lido via extsload() no slot0 do pool, que devolve
         sqrtPriceX96 — não existe getReserves(). */
  const POOL_MANAGER_ABI = [
    {"inputs":[{"internalType":"bytes32","name":"slot","type":"bytes32"}],"name":"extsload","outputs":[{"internalType":"bytes32","name":"","type":"bytes32"}],"stateMutability":"view","type":"function"},
    {"anonymous":false,"inputs":[{"indexed":true,"internalType":"bytes32","name":"id","type":"bytes32"},{"indexed":true,"internalType":"address","name":"sender","type":"address"},{"indexed":false,"internalType":"int128","name":"amount0","type":"int128"},{"indexed":false,"internalType":"int128","name":"amount1","type":"int128"},{"indexed":false,"internalType":"uint160","name":"sqrtPriceX96","type":"uint160"},{"indexed":false,"internalType":"uint128","name":"liquidity","type":"uint128"},{"indexed":false,"internalType":"int24","name":"tick","type":"int24"},{"indexed":false,"internalType":"uint24","name":"fee","type":"uint24"}],"name":"Swap","type":"event"},
    {"anonymous":false,"inputs":[{"indexed":true,"internalType":"bytes32","name":"id","type":"bytes32"},{"indexed":true,"internalType":"address","name":"currency0","type":"address"},{"indexed":true,"internalType":"address","name":"currency1","type":"address"},{"indexed":false,"internalType":"uint24","name":"fee","type":"uint24"},{"indexed":false,"internalType":"int24","name":"tickSpacing","type":"int24"},{"indexed":false,"internalType":"address","name":"hooks","type":"address"},{"indexed":false,"internalType":"uint160","name":"sqrtPriceX96","type":"uint160"},{"indexed":false,"internalType":"int24","name":"tick","type":"int24"}],"name":"Initialize","type":"event"}
  ];

  /* V4Quoter oficial da Uniswap. quoteExactInputSingle NÃO é view: ele abre um
     unlock, executa o swap de verdade e reverte com o resultado embutido. Por
     isso só funciona via eth_call (.call() no web3) — chamar via send() sempre
     reverte, de propósito. Vantagem sobre reimplementar a matemática do tick:
     o número devolvido é o que o pool realmente pagaria agora, incluindo hook
     e fee dinâmica. */
  const V4_QUOTER_ABI = [
    {"inputs":[{"components":[{"components":[{"internalType":"Currency","name":"currency0","type":"address"},{"internalType":"Currency","name":"currency1","type":"address"},{"internalType":"uint24","name":"fee","type":"uint24"},{"internalType":"int24","name":"tickSpacing","type":"int24"},{"internalType":"contract IHooks","name":"hooks","type":"address"}],"internalType":"struct PoolKey","name":"poolKey","type":"tuple"},{"internalType":"bool","name":"zeroForOne","type":"bool"},{"internalType":"uint128","name":"exactAmount","type":"uint128"},{"internalType":"bytes","name":"hookData","type":"bytes"}],"internalType":"struct IV4Quoter.QuoteExactSingleParams","name":"params","type":"tuple"}],"name":"quoteExactInputSingle","outputs":[{"internalType":"uint256","name":"amountOut","type":"uint256"},{"internalType":"uint256","name":"gasEstimate","type":"uint256"}],"stateMutability":"nonpayable","type":"function"}
  ];
  /* =====================================================================
     CAMADA DE COMPATIBILIDADE Web3 v4 (unpkg web3@4.0.1)

     O resto deste arquivo foi escrito com o comportamento do Web3 v1
     (uint256 como string, blockNumber como number, receipt.events...).
     O v4 devolve BigInt em quase tudo e removeu receipt.events. Em vez de
     reescrever ~100 chamadas, todo acesso à cadeia passa por aqui:

       newWeb3(provider)        -> instância Web3 com eth.getBlock/getBalance/... normalizados
       newHttpWeb3(url)         -> idem, sobre HttpProvider
       newContract(w, abi, addr)-> contrato cujo .call() devolve strings (como no v1),
                                   getPastEvents() com números normais e
                                   receipts com `events` decodificados
       normReceipt(w3, receipt) -> receipt "estilo v1" (status boolean, números, events)

     Se por algum motivo a página carregar o Web3 v1, WEB3_V4 = false e tudo
     aqui vira passa-direto (nada é alterado).
     ===================================================================== */
  const WEB3_V4 = !!(Web3 && Web3.utils && typeof Web3.utils.toBN !== 'function');
  const MAX_SAFE_BI = BigInt(Number.MAX_SAFE_INTEGER);

  // bigint -> number (ou string, se não couber em 53 bits). Campos de "cadeia"
  // (blockNumber, timestamp, gasUsed, nonce...) eram number no v1.
  function numify(v) {
    if (typeof v !== 'bigint') return v;
    return (v <= MAX_SAFE_BI && v >= -MAX_SAFE_BI) ? Number(v) : v.toString();
  }
  function deepNumify(x) {
    if (typeof x === 'bigint') return numify(x);
    if (x === null || typeof x !== 'object' || x instanceof Uint8Array) return x;
    if (Array.isArray(x)) return x.map(deepNumify);
    const out = {};
    for (const k of Object.keys(x)) out[k] = deepNumify(x[k]);
    return out;
  }
  // bigint -> string em qualquer profundidade (retorno de contrato: o v1 devolvia
  // uint/int como string, e o app faz BigInt(x) / Number(x) / String(x) em cima)
  function deepStr(x) {
    if (typeof x === 'bigint') return x.toString();
    if (x === null || typeof x !== 'object' || x instanceof Uint8Array) return x;
    if (Array.isArray(x)) return x.map(deepStr);
    const out = {};
    for (const k of Object.keys(x)) out[k] = deepStr(x[k]);
    return out;
  }

  /* ---- decodificação de events do receipt (o v4 não devolve mais receipt.events) ---- */
  const _abiSeen = new Set();
  let _evIndex = null; // topic0 -> [fragmento ABI do evento]
  function registerAbi(abi) {
    if (!abi || _abiSeen.has(abi)) return;
    _abiSeen.add(abi);
    _evIndex = null;
  }
  function eventIndex(w3) {
    if (_evIndex) return _evIndex;
    const idx = {};
    _abiSeen.forEach(abi => abi.forEach(item => {
      if (!item || item.type !== 'event') return;
      try {
        const t0 = String(w3.eth.abi.encodeEventSignature(item)).toLowerCase();
        (idx[t0] = idx[t0] || []).push(item);
      } catch (e) { /* fragmento estranho: ignora */ }
    }));
    return (_evIndex = idx);
  }
  function decodeReceiptEvents(w3, receipt) {
    const events = {};
    const idx = eventIndex(w3);
    (receipt.logs || []).forEach(log => {
      const t0 = log && log.topics && log.topics[0];
      const frags = t0 && idx[String(t0).toLowerCase()];
      if (!frags) return;
      const item = frags[0];
      try {
        const rv = deepStr(w3.eth.abi.decodeLog(item.inputs, log.data, log.topics.slice(1)));
        const ev = {
          event: item.name,
          returnValues: rv,
          address: log.address,
          logIndex: numify(log.logIndex),
          blockNumber: numify(log.blockNumber),
          transactionHash: log.transactionHash,
          raw: { data: log.data, topics: log.topics }
        };
        events[item.name] = events[item.name] ? [].concat(events[item.name], ev) : ev; // v1: repetido vira array
      } catch (e) { /* log que não bate com o ABI: ignora */ }
    });
    return events;
  }

  // receipt "estilo v1": status boolean, números normais, logs normalizados e `events`
  function normReceipt(w3, r) {
    if (!r || typeof r !== 'object') return r;
    const out = Object.assign({}, r);
    if (typeof out.status === 'bigint') out.status = out.status === 1n;
    for (const k of Object.keys(out)) if (typeof out[k] === 'bigint') out[k] = numify(out[k]);
    if (Array.isArray(out.logs)) out.logs = out.logs.map(l => (l && typeof l === 'object') ? deepNumify(l) : l);
    try { out.events = decodeReceiptEvents(w3, out); } catch (e) { out.events = {}; }
    return out;
  }

  // evento vindo de getPastEvents: números normais + returnValues em string
  function normEvent(ev) {
    if (!ev || typeof ev !== 'object') return ev;
    const out = Object.assign({}, ev);
    ['blockNumber', 'logIndex', 'transactionIndex'].forEach(k => { if (typeof out[k] === 'bigint') out[k] = Number(out[k]); });
    if (out.returnValues) out.returnValues = deepStr(out.returnValues);
    return out;
  }

  /* ---- transporte RPC resiliente (anti-429) ----
     Toda leitura (com ou sem carteira conectada) passa por aqui:
       - fila global: no máx. 2 requisições simultâneas e ~9 por segundo no total;
       - chamadas idênticas em voo viram uma só; eth_call tem cache de 5s e
         name()/symbol()/decimals() ficam em cache até recarregar a página
         (o cache é limpo quando você envia uma tx e quando o recibo chega);
       - HTTP 429 / 5xx / rede caída: tenta o próximo RPC de CONFIG.READ_RPC_URLS
         (o que deu 429 fica ~6s de castigo) e, se todos falharem, espera e repete;
       - HTTP 413 (range grande demais) e erros reais do nó (revert, params) NÃO são
         repetidos: sobem direto (o getPastEventsSafe reduz o pedaço sozinho). */
  let ArcRpcProvider = null;
  let arcReadRpc = null;
  let arcClearRpcCache = function () {};
  if (WEB3_V4) {
    const HttpP = Web3.providers.HttpProvider;
    const T = { active: 0, max: 4, gap: 70, rr: 0, lastHi: 0, next: 0, queue: [], queueLo: [], cache: new Map(), inflight: new Map(), cool: {} };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const isRL = x => /429|rate.?limit|too many|capacity|exceeded/i.test(String((x && (x.message || (x.error && x.error.message))) || x || ''));
    // erros que significam "ESTE endpoint não atende esse pedido" (plano/token/archive),
    // e não "a chamada está errada" -> vale tentar outro RPC do pool
    const isEndpointRefusal = x => {
      const m = String((x && x.message) || '');
      if (x && (x.code === 3 || /revert/i.test(m))) return false; // revert real: não trocar de RPC
      return /archive|personal token|api[ -]?key|unauthori[sz]ed|forbidden|not authorized|requires? (a )?(paid|token|plan|subscription)|upgrade your|method .*(not found|not supported|not available|not allowed|disabled)|missing trie node|pruned/i.test(m);
    };
    const FOREVER = 1e12;
    const IMMUTABLE = { '0x313ce567': 1, '0x95d89b41': 1, '0x06fdde03': 1 }; // decimals() symbol() name()
    const ttlFor = payload => {
      const m = payload && payload.method;
      if (m === 'eth_call') {
        const c = payload.params && payload.params[0];
        const d = c && (c.data || c.input);
        return d && d.length === 10 && IMMUTABLE[d.toLowerCase()] ? FOREVER : 5000;
      }
      return { eth_blockNumber: 1000, eth_chainId: 60000, net_version: 60000, eth_getCode: 60000 }[m] || 0;
    };
    // duas filas: a da tela (alta) sempre passa na frente da de tarefas de fundo (baixa)
    /* Modo foco: na aba Swap, o que é de fundo (fila baixa) só roda com a fila da tela vazia há ~0,8s,
       e os carregamentos grandes (pré-carga da lista de stocks) esperam via __swapFocusWait. */
    const swapFocus = () => { const v = document.getElementById('viewSwapMock'); return !!(v && v.classList.contains('active')); };
    window.__swapFocus = swapFocus;
    window.__swapFocusWait = () => new Promise(res => { const t = () => (swapFocus() ? setTimeout(t, 700) : res()); t(); });
    const pump = () => {
      while (T.active < T.max) {
        let n = T.queue.shift();
        if (n) T.lastHi = Date.now();
        else if (T.queueLo.length) {
          if (swapFocus() && Date.now() - T.lastHi < 800) { setTimeout(pump, 400); break; }
          n = T.queueLo.shift();
        }
        if (!n) break;
        n();
      }
    };
    setInterval(pump, 1500); // destrava a fila baixa ao sair da aba Swap
    const slot = (fn, low) => new Promise((res, rej) => {
      const run = () => {
        T.active++;
        const now = Date.now();
        const wait = Math.max(0, T.next - now);
        T.next = Math.max(now, T.next) + (low ? 260 : T.gap);
        setTimeout(() => {
          fn().then(res, rej).finally(() => { T.active--; pump(); });
        }, wait);
      };
      (low ? T.queueLo : T.queue).push(run);
      pump();
    });
    const urlList = primary => {
      let extra = [];
      try { if (typeof window.ARC_READ_RPC_ORDER === 'function') extra = window.ARC_READ_RPC_ORDER() || []; } catch (e) { /* ignore */ }
      const all = [primary].concat(extra).filter((u, i, a) => u && a.indexOf(u) === i);
      const now = Date.now();
      const okU = all.filter(u => !(T.cool[u] > now)), cooled = all.filter(u => T.cool[u] > now);
      const n = Math.min(3, okU.length);
      if (n > 1) { T.rr = (T.rr + 1) % n; okU.push.apply(okU, okU.splice(0, T.rr)); } // rodízio entre os 3 mais rápidos: divide a carga e evita 429
      return okU.concat(cooled);
    };
    // fetch direto: o HttpProvider do web3 4.0.1 esconde o status HTTP (429 e 413 viram "invalid json")
    async function rawPost(url, payload) {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 20000) : null;
      try {
        const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: ctrl ? ctrl.signal : undefined });
        if (res.status === 429 || res.status >= 500) throw Object.assign(new Error('RPC HTTP ' + res.status), { httpStatus: res.status, retry: true, rl: res.status === 429 });
        if (res.status === 401 || res.status === 402 || res.status === 403) throw Object.assign(new Error('RPC HTTP ' + res.status + ' (access refused)'), { httpStatus: res.status, retry: false });
        if (res.status === 413) throw Object.assign(new Error('requested range too large (HTTP 413)'), { httpStatus: 413, retry: false });
        let json;
        try { json = await res.json(); } catch (e) { throw Object.assign(new Error('RPC HTTP ' + res.status + ' (invalid response)'), { httpStatus: res.status, retry: res.status >= 400 && res.status !== 400 && res.status !== 404 }); }
        return json;
      } catch (e) {
        if (e && e.name === 'AbortError') throw Object.assign(new Error('RPC request timed out'), { retry: true });
        if (e && e.retry === undefined) e.retry = true; // falha de rede/CORS: tenta outro RPC
        throw e;
      } finally { if (timer) clearTimeout(timer); }
    }
    ArcRpcProvider = class extends HttpP {
      constructor(url, strict, low) { super(url); this._url = url; this._strict = !!strict; this._low = !!low; }
      async _send(payload) {
        const urls = this._strict ? [this._url] : urlList(this._url);
        const rounds = this._strict ? 1 : 3;
        let last = null;
        for (let round = 0; round < rounds; round++) {
          // "retry:false" (ex.: 413) significa "não adianta tentar essa MESMA
          // url de novo com a mesma requisição" -- mas outra url do pool pode
          // ter um limite de range diferente e funcionar. Antes, um 413 na
          // primeira url dava throw() e abortava o loop inteiro sem nem
          // tentar as outras urls configuradas (ex.: nunca caía pro
          // rpc.mainnet.arc.io quando o fallback do QuickNode recusava
          // eth_getLogs). Agora sempre tenta todas as urls desse round antes
          // de desistir; só pula o backoff+retry entre rounds se NENHUMA url
          // tinha chance real de funcionar (todas retry:false).
          let anyRetryable = false;
          for (const u of urls) {
            try {
              const resp = await rawPost(u, payload);
              const err = resp && !Array.isArray(resp) && resp.error;
              if (err && (err.code === -32005 || isRL(err))) { T.cool[u] = Date.now() + 6000; last = Object.assign(new Error(err.message || 'rate limited'), { code: 429 }); anyRetryable = true; continue; }
              if (err && isEndpointRefusal(err)) {
                T.cool[u] = Date.now() + 5 * 60 * 1000; // esse endpoint não serve esse tipo de chamada: pula por 5 min
                last = Object.assign(new Error(err.message || 'endpoint refused the request'), { code: err.code });
                continue; // tenta a próxima URL do pool
              }
              return resp;
            } catch (e) {
              if (e && (e.rl || isRL(e))) T.cool[u] = Date.now() + 6000;
              // 413 costuma ser uma limitação PERMANENTE desse endpoint pra
              // esse tipo de chamada (ex.: eth_getLogs bloqueado no plano
              // gratuito), não um pico passageiro -- por isso o cooldown é
              // bem mais longo que o do 429. Sem isso, um scan com muitas
              // chamadas em sequência (ex.: enrichCreatedAt) gastava uma
              // tentativa (e um 413 no console) NA URL RUIM a cada chamada,
              // antes de cair pra outra. Com o cooldown, as próximas
              // chamadas já pulam direto pra URL que funciona.
              if (e && e.retry === false) T.cool[u] = Date.now() + 5 * 60 * 1000;
              if (!(e && e.retry === false)) anyRetryable = true;
              last = e;
            }
          }
          if (!anyRetryable) break; // nenhuma url tinha chance real (tudo retry:false) -- esperar e tentar de novo não muda nada
          if (round < rounds - 1) await sleep(500 * Math.pow(2, round) + Math.random() * 250);
        }
        throw last || new Error('All RPC endpoints failed.');
      }
      request(payload) {
        if (this._strict) return this._send(payload); // probe de latência: sem cache/fila/failover
        if (Array.isArray(payload)) return slot(() => this._send(payload), this._low);
        const ttl = ttlFor(payload);
        const key = JSON.stringify([payload && payload.method, payload && payload.params]);
        const withId = r => (r && typeof r === 'object' ? Object.assign({}, r, { id: payload.id }) : r);
        if (ttl) { const hit = T.cache.get(key); if (hit && hit.exp > Date.now()) return Promise.resolve(withId(hit.val)); }
        if (T.inflight.has(key)) return T.inflight.get(key).then(withId);
        const method = payload && payload.method;
        const p = slot(() => this._send(payload), this._low).then(r => {
          if (ttl && r && !r.error) T.cache.set(key, { val: r, exp: Date.now() + ttl });
          if (method === 'eth_getTransactionReceipt' && r && r.result) arcClearRpcCache(); // tx minerada: estado mudou
          return r;
        });
        T.inflight.set(key, p);
        const done = () => T.inflight.delete(key);
        p.then(done, done);
        return p;
      }
    };
    arcClearRpcCache = function () { for (const [k, v] of T.cache) { if (v.exp < FOREVER / 2) T.cache.delete(k); } };
    // leitura "crua" (formato EIP-1193) p/ quando a carteira está conectada: só o que
    // assina vai pra carteira; o resto vai pelo transporte acima.
    const readers = {};
    arcReadRpc = async function (method, params) {
      let primary = CONFIG.READ_RPC_URLS[0];
      try { if (typeof window.ARC_READ_RPC_ORDER === 'function') primary = (window.ARC_READ_RPC_ORDER() || [])[0] || primary; } catch (e) { /* ignore */ }
      const prov = readers[primary] || (readers[primary] = new ArcRpcProvider(primary));
      const r = await prov.request({ jsonrpc: '2.0', id: Math.floor(Math.random() * 1e9), method, params: params || [] });
      if (r && r.error) throw Object.assign(new Error(r.error.message || 'RPC error'), { code: r.error.code, data: r.error.data });
      return r.result;
    };
  }

  // web3 4.0.1 deixa uma rejeição "órfã" (cópia) quando uma chamada dá revert / range grande,
  // mesmo com o chamador já tratando o erro. Só esconde esses dois casos do console.
  window.addEventListener('unhandledrejection', ev => {
    const m = String((ev.reason && ev.reason.message) || ev.reason || '');
    if (/Error happened while trying to execute a function inside a smart contract|requested range too large/i.test(m)) {
      ev.preventDefault();
      console.debug('[web3] (tratado pelo app):', m.split('\n')[0]);
    }
  });

  /* ---- instâncias Web3 ---- */
  function patchEthV4(w) {
    const eth = w.eth;
    const wrap = (name, fn) => {
      const orig = eth[name];
      if (typeof orig !== 'function') return;
      eth[name] = function () { return Promise.resolve(orig.apply(eth, arguments)).then(fn); };
    };
    const toStr = v => (typeof v === 'bigint' ? v.toString() : v);
    wrap('getBlockNumber', numify);
    wrap('getChainId', numify);
    wrap('getTransactionCount', numify);
    wrap('getBalance', toStr);          // v1: string
    wrap('getGasPrice', toStr);         // v1: string
    wrap('getBlock', deepNumify);       // v1: number/timestamp/gasUsed... como number
    wrap('getTransactionReceipt', r => (r ? normReceipt(w, r) : r));
    return w;
  }
  function newWeb3(provider) {
    const w = new Web3(provider);
    return WEB3_V4 ? patchEthV4(w) : w;
  }
  function newHttpWeb3(url, strict, low) {
    return newWeb3(ArcRpcProvider ? new ArcRpcProvider(url, strict, low) : new Web3.providers.HttpProvider(url));
  }

  /* ---- provider da carteira ----
     O v4 calcula maxFeePerGas/maxPriorityFeePerGas por conta própria (via RPC) e
     manda junto no eth_sendTransaction. O v1 deixava a carteira decidir a taxa,
     que é o que sempre funcionou nesta rede. Este wrapper remove só os campos de
     taxa/tipo e deixa o resto (from, to, data, value, gas) exatamente como veio. */
  function signerProvider(p) {
    if (!WEB3_V4 || !p || typeof p.request !== 'function') return p;
    return new Proxy(p, {
      get(t, prop) {
        if (prop === 'request') {
          return function (args) {
            // Só o que precisa da carteira vai pra ela. Leituras (eth_call, getLogs,
            // getBalance, receipts...) vão pelo transporte anti-429 em vez de
            // pelo RPC embutido da MetaMask (que estava dando "rate limited").
            if (arcReadRpc && args && args.method && !/^(eth_(requestAccounts|accounts|chainId|sendTransaction|sign\w*|signTypedData\w*)|net_version|personal_\w+|wallet_\w+)$/.test(args.method)) {
              return arcReadRpc(args.method, args.params);
            }
            if (args && args.method === 'eth_sendTransaction' && args.params && args.params[0]) {
              const tx = Object.assign({}, args.params[0]);
              delete tx.maxFeePerGas; delete tx.maxPriorityFeePerGas; delete tx.gasPrice; delete tx.type;
              arcClearRpcCache(); // vai mudar estado on-chain: descarta leituras em cache
              // O v4 manda o calldata em `data` E em `input`. A MetaMask recusa os dois juntos
              // ("Invalid params: input - Expected a value of type `never`"): fica só `data`.
              if (tx.input !== undefined) { if (tx.data === undefined || tx.data === null) tx.data = tx.input; delete tx.input; }
              return t.request(Object.assign({}, args, { params: [tx].concat(args.params.slice(1)) }));
            }
            return t.request(args);
          };
        }
        const v = t[prop];
        return typeof v === 'function' ? v.bind(t) : v;
      }
    });
  }

  /* ---- contratos ---- */
  function wrapMethodCall(m) {
    return new Proxy(m, {
      get(t, prop) {
        if (prop === 'call') return async function () { return deepStr(await t.call.apply(t, arguments)); };
        if (prop === 'estimateGas') return async function () { return numify(await t.estimateGas.apply(t, arguments)); };
        if (prop === 'send') {
          return function () {
            const pe = t.send.apply(t, arguments);
            // o app só escuta pe.on('error'); sem isto o navegador ainda loga "Uncaught (in promise)"
            try { pe.catch(() => {}); } catch (e) { /* ignore */ }
            return pe;
          };
        }
        const v = t[prop];
        return typeof v === 'function' ? v.bind(t) : v;
      }
    });
  }
  function wrapContractV4(c, abi, address) {
    const methods = new Proxy(c.methods, {
      get(t, prop) {
        const v = t[prop];
        if (typeof v !== 'function') return v;
        return function () { return wrapMethodCall(v.apply(t, arguments)); };
      }
    });
    return new Proxy(c, {
      get(t, prop) {
        if (prop === 'methods') return methods;
        if (prop === 'getPastEvents') return async function () { return (await t.getPastEvents.apply(t, arguments)).map(normEvent); };
        // o failover de RPC recria o contrato a partir daqui
        if (prop === 'options') return { address: address, jsonInterface: abi };
        const v = t[prop];
        return typeof v === 'function' ? v.bind(t) : v;
      }
    });
  }
  function newContract(w, abi, address) {
    const c = new w.eth.Contract(abi, address);
    if (!WEB3_V4) return c;
    registerAbi(abi);
    return wrapContractV4(c, abi, address);
  }

  let web3, accounts = [];

  // ---- multi-RPC pool for read-only calls ----
  // Public RPC nodes vary a lot in latency/uptime — some answer in
  // <200ms, others take 10s+ or silently drop requests. Instead of trusting one
  // hardcoded URL, we race all of them once on load and keep using whichever
  // answered first. If the active one errors out mid-session, failoverReadRpc()
  // demotes it and switches to the next-fastest automatically (used inside
  // getPastEventsSafe / loadProjectTrades / loadCurveTrades below).
  let readRpcOrder = CONFIG.READ_RPC_URLS.slice();
  // readWeb3 talks to a public RPC so the token list can load without a wallet connection.
  // Once a wallet connects, web3 (below) is used instead for anything that needs signing.
  let readWeb3 = newHttpWeb3(readRpcOrder[0]);

  const wrongChainRpcs = new Set(); // endpoints que responderam com outra chainId: nunca entram no pool
  async function raceReadRpcs(timeoutMs = 6000) {
    const timed = await Promise.allSettled(CONFIG.READ_RPC_URLS.map(async url => {
      const t0 = performance.now();
      const probe = newHttpWeb3(url, true);
      const got = await Promise.race([
        Promise.all([probe.eth.getBlockNumber(), probe.eth.getChainId()]),
        new Promise((_, rej) => setTimeout(() => rej(new Error('rpc probe timeout')), timeoutMs))
      ]);
      if (CONFIG.CHAIN_ID != null && Number(got[1]) !== Number(CONFIG.CHAIN_ID)) {
        wrongChainRpcs.add(url);
        console.warn('[rpc] descartado (chainId ' + Number(got[1]) + ', esperado ' + Number(CONFIG.CHAIN_ID) + '):', url);
        throw new Error('wrong chain');
      }
      return { url, ms: performance.now() - t0 };
    }));
    const ok = timed.filter(r => r.status === 'fulfilled').map(r => r.value).sort((a, b) => a.ms - b.ms);
    if (!ok.length) {
      // Todos os RPCs falharam no probe. Com os placeholders de CONFIG isso é
      // o esperado; com endereços reais, significa rede fora do ar. Avisa em
      // vez de deixar a lista "carregando" pra sempre.
      console.error('[rpc] nenhum endpoint de CONFIG.READ_RPC_URLS respondeu:', CONFIG.READ_RPC_URLS);
      const area = document.getElementById('tokenListArea');
      if (area && !area.innerHTML.includes('Incomplete configuration')) {
        area.innerHTML = '<div class="empty">Nenhum RPC de <code>CONFIG.READ_RPC_URLS</code> respondeu. Preencha URLs válidas da ARC no topo do &lt;script&gt;.</div>';
      }
      return;
    }
    readRpcOrder = ok.map(o => o.url).concat(CONFIG.READ_RPC_URLS.filter(u => !ok.some(o => o.url === u) && !wrongChainRpcs.has(u)));
    readWeb3 = newHttpWeb3(readRpcOrder[0]);
    console.info('[rpc] using fastest endpoint:', readRpcOrder[0], '(' + Math.round(ok[0].ms) + 'ms)');
  }
  window.ARC_READ_RPC_ORDER = () => readRpcOrder; // js/wallet/wallet.js usa isso p/ as leituras do provider WalletConnect
  raceReadRpcs(); // fire-and-forget on load, doesn't block first paint

  // Demotes a misbehaving RPC to the back of the line and switches readWeb3 (and
  // therefore W3()) to the next candidate. Returns false if there's nowhere left
  // to fail over to (caller should give up / show an error).
  function failoverReadRpc(badUrl) {
    const idx = readRpcOrder.indexOf(badUrl);
    if (idx === -1 || readRpcOrder.length < 2) return false;
    readRpcOrder.push(readRpcOrder.splice(idx, 1)[0]);
    readWeb3 = newHttpWeb3(readRpcOrder[0]);
    console.warn('[rpc] ' + badUrl + ' failed, switching to ' + readRpcOrder[0]);
    return true;
  }

  

  // Use W3() anywhere you need web3.utils / web3.eth.* for READING data — it works
  // whether or not a wallet is connected. Keep using the raw `web3` variable only
  // for things that must be signed (those already require connectWallet first).
  function W3() { return web3 || readWeb3; }

  // Instância de leitura em prioridade BAIXA: tarefas de fundo (ex.: enrichCreatedAt) usam esta,
  // e o transporte sempre atende primeiro o que a tela pediu (preço, transações, saldo).
  let lowWeb3 = null, lowWeb3Url = null;
  function lowW3() {
    const url = readRpcOrder[0];
    if (!lowWeb3 || lowWeb3Url !== url) { lowWeb3 = newHttpWeb3(url, false, true); lowWeb3Url = url; }
    return lowWeb3;
  }

  // ---- fila + backoff pro RPC ----
  // A ARC só tem 1 RPC configurado, então failoverReadRpc() não tem pra onde
  // trocar (readRpcOrder.length < 2) -- o 429 aqui é sempre "rápido demais",
  // nunca "nó ruim". A correção é enfileirar as chamadas (1 de cada vez, com
  // um respiro entre elas) e, se mesmo assim vier 429, esperar com backoff
  // exponencial + jitter antes de tentar de novo, em vez de propagar o erro
  // na primeira tentativa. Toda chamada de leitura que puder disparar em
  // rajada (eth_getLogs, eth_getBlock em lote, etc.) deve passar por rpcCall().
  let rpcQueue = Promise.resolve();
  const RPC_MIN_GAP_MS = 180;  // respiro mínimo entre duas chamadas quaisquer
  const RPC_MAX_RETRIES = 6;

  function isRateLimited(e) {
    if (!e) return false;
    if (e.httpStatus === 429 || e.status === 429 || e.statusCode === 429 || e.code === 429) return true;
    const msg = String(e.message || e.reason || e);
    return /429|rate.?limit(ed)?|too many requests/i.test(msg);
  }

  function rpcCall(fn) {
    const run = () => new Promise((resolve, reject) => {
      let attempt = 0;
      const tryOnce = () => {
        fn().then(resolve).catch(err => {
          if (isRateLimited(err) && attempt < RPC_MAX_RETRIES) {
            attempt++;
            // 400ms, 800ms, 1.6s, 3.2s, 6.4s, 8s (teto) + até 250ms de jitter,
            // pra várias abas/pedidos não colidirem no mesmo instante.
            const backoff = Math.min(8000, 400 * Math.pow(2, attempt)) + Math.random() * 250;
            setTimeout(tryOnce, backoff);
          } else {
            reject(err);
          }
        });
      };
      tryOnce();
    });
    // encadeia na fila: a próxima chamada só começa depois que essa termina
    // (com sucesso ou não) + o respiro mínimo -- isso é o que impede a rajada.
    const result = rpcQueue.then(run);
    rpcQueue = result.catch(() => {}).then(() => new Promise(r => setTimeout(r, RPC_MIN_GAP_MS)));
    return result;
  }

  // Versão enfileirada de getPastEvents -- use no lugar de contract.getPastEvents
  // direto sempre que o resultado não depender de outra chamada já em voo.
  function getPastEventsThrottled(contract, eventName, opts) {
    return rpcCall(() => contract.getPastEvents(eventName, opts));
  }

  // ---- getPastEvents "seguro" para RPC público ----
  // RPCs públicos quase sempre têm um limite de range por chamada de eth_getLogs
  // (ex.: 5k, 10k, 50k blocos). Pedir fromBlock:0..latest direto estoura em
  // "request timed out" ou "query returned more than X results" assim que a
  // chain tem histórico de verdade. Aqui a gente varre em pedaços, e se um
  // pedaço falhar (timeout/limite), divide o range ao meio e tenta de novo —
  // até achar um tamanho de pedaço que o nó aceite.
  let LOG_CHUNK_MAX = 20000;
  async function getPastEventsSafe(contract, eventName, { fromBlock = 0, toBlock = 'latest', filter, maxMs } = {}) {
    const scanT0 = Date.now();
    const latest = toBlock === 'latest' ? await W3().eth.getBlockNumber() : toBlock;
    const start = Number(fromBlock) || 0;
    const end = Number(latest);
    if (start > end) return [];

    const INITIAL_CHUNK = 20000; // ponto de partida razoável pra maioria dos RPCs públicos
    const MIN_CHUNK = 200;       // abaixo disso, desiste desse pedaço e avisa

    let out = [];
    let cursor = start;
    let chunkSize = LOG_CHUNK_MAX; // aprendido: não volta a pedir o tamanho que o RPC já recusou
    let liveContract = contract; // rebuilt against readWeb3 each time we fail over

    while (cursor <= end) {
      if (maxMs && Date.now() - scanT0 > maxMs) throw Object.assign(new Error('log scan timed out'), { scanTimeout: true });
      const chunkEnd = Math.min(cursor + chunkSize - 1, end);
      let success = false, lastErr = null;

      // Try the current chunk on the active RPC; if it errors, fail over across
      // the rest of the pool (same chunk size) before giving up and shrinking —
      // most failures on public nodes are the node being slow/down,
      // not the range actually being too big.
      for (let attempt = 0; attempt < readRpcOrder.length; attempt++) {
        try {
          const evs = await getPastEventsThrottled(liveContract, eventName, { fromBlock: cursor, toBlock: chunkEnd, filter });
          out = out.concat(evs);
          cursor = chunkEnd + 1;
          if (chunkSize < LOG_CHUNK_MAX) chunkSize = Math.min(LOG_CHUNK_MAX, chunkSize * 2);
          success = true;
          break;
        } catch (e) {
          lastErr = e;
          if (!failoverReadRpc(readRpcOrder[0])) break; // no other RPC left to try
          liveContract = newContract(W3(), contract.options.jsonInterface, contract.options.address);
        }
      }

      if (!success) {
        if (chunkSize <= MIN_CHUNK) {
          // não dá pra reduzir mais nem trocar de RPC — propaga o erro pro chamador tratar
          throw new Error('Failed to fetch "' + eventName + '" events between blocks ' + cursor + ' and ' + chunkEnd + ' even at the smallest chunk (' + MIN_CHUNK + ' blocks) across all configured RPCs. Last error: ' + (lastErr && (lastErr.message || lastErr)));
        }
        LOG_CHUNK_MAX = Math.max(MIN_CHUNK, Math.floor(chunkSize / 2)); // teto novo p/ as próximas chamadas
        chunkSize = Math.max(MIN_CHUNK, Math.floor(chunkSize / 4));
      }
    }
    return out;
  }

  const $ = (id) => document.getElementById(id);

  (function setupSidebarSocials() {
    const links = [
      ['socialTwitter', CONFIG.TWITTER_URL],
      ['socialTelegram', CONFIG.TELEGRAM_URL]
    ];
    links.forEach(([id, url]) => {
      const el = $(id);
      if (!el) return;
      if (url) { el.href = url; el.style.display = ''; }
      else { el.style.display = 'none'; }
    });
  })();

  function short(a) { return a.slice(0, 6) + '…' + a.slice(-4); }
  function setStatus(el, text, kind) {
    el.className = 'status' + (kind ? ' ' + kind : '');
    el.textContent = text;
  }

  /* ---------------- view switching ---------------- */

  const mobileMenuBtn = $('mobileMenuBtn');
  const sidebarNavEl = document.querySelector('.sidebar-nav');
  if (mobileMenuBtn && sidebarNavEl) {
    mobileMenuBtn.addEventListener('click', () => {
      const isOpen = sidebarNavEl.classList.toggle('mobile-open');
      mobileMenuBtn.setAttribute('aria-expanded', String(isOpen));
    });
    document.addEventListener('click', (e) => {
      if (!sidebarNavEl.classList.contains('mobile-open')) return;
      if (sidebarNavEl.contains(e.target) || mobileMenuBtn.contains(e.target)) return;
      sidebarNavEl.classList.remove('mobile-open');
      mobileMenuBtn.setAttribute('aria-expanded', 'false');
    });
  }

  // Troca de aba, extraída pra função reutilizável: o menu lateral chama isso
  // no clique de cada .navtab.
  function goToView(view) {
    document.querySelectorAll('.navtab').forEach(t => t.classList.remove('active'));
    const tab = document.querySelector('.navtab[data-view="' + view + '"]');
    if (tab) tab.classList.add('active');
    if (sidebarNavEl && sidebarNavEl.classList.contains('mobile-open')) {
      sidebarNavEl.classList.remove('mobile-open');
      if (mobileMenuBtn) mobileMenuBtn.setAttribute('aria-expanded', 'false');
    }
    $('viewStock').classList.toggle('active', view === 'stock');
    if (view === 'swapmock' && window.swapUndock) window.swapUndock();
    $('viewSwapMock').classList.toggle('active', view === 'swapmock');
    if (view === 'stock') renderStockAssets();
  }

  document.querySelectorAll('.navtab[data-view]').forEach(tab => {
    tab.addEventListener('click', () => goToView(tab.dataset.view));
  });

  /* ---------------- wallet ---------------- */

  /* A conexão em si (carteira injetada tipo MetaMask OU WalletConnect) vive em
     js/wallet/wallet.js, exposta em window.ArcWallet. Aqui só usamos o provider
     EIP-1193 que ela entrega: `new Web3(provider)` funciona igual nos dois
     casos, então nenhuma chamada de contrato precisa saber qual carteira está
     ativa. Como wallet.js é um módulo (adiado), esperamos o evento
     "arcwallet:ready" antes de usar. */

  let walletType = null;      // 'injected' | 'walletconnect' | null
  let wcAvailable = false;    // WalletConnect configurado (Project ID preenchido)?
  let walletBusy = false;
  let walletEventsBound = false;
  let walletReadyPromise = null;

  function whenWalletReady() {
    if (window.ArcWallet) return Promise.resolve(window.ArcWallet);
    if (!walletReadyPromise) {
      walletReadyPromise = new Promise((resolve, reject) => {
        window.addEventListener('arcwallet:ready', () => resolve(window.ArcWallet), { once: true });
        setTimeout(() => {
          if (!window.ArcWallet) reject(new Error('js/wallet/wallet.js did not load. Check that the file exists in the js/wallet/ folder and that the page is served over http(s), not opened as a local file.'));
        }, 12000);
      });
    }
    return walletReadyPromise;
  }

  let solBusy = false;

  // botão desconectado: texto traduzível; conectado: "endereço · Disconnect"
  function setWalletLabel(el, key, address) {
    if (address) el.removeAttribute('data-i18n'); else el.setAttribute('data-i18n', key);
    el.textContent = address ? short(address) + ' · ' + I18N.t('ui.disconnect', 'Disconnect') : I18N.t(key);
  }

  function setEvmOptions(open) {
    $('evmOptions').hidden = !open;
    $('walletBtn').setAttribute('aria-expanded', String(open));
  }

  function updateWalletUi() {
    const on = !!accounts[0];
    const btn = $('walletBtn');
    setWalletLabel(btn, 'ui.connect_evm_wallet', on ? accounts[0] : null);
    if (walletBusy) btn.textContent = 'Connecting…';
    btn.disabled = walletBusy;
    btn.title = on ? 'Disconnect this wallet from the site' : '';
    if (on) { setEvmOptions(false); btn.removeAttribute('aria-expanded'); }
    $('metaMaskBtn').disabled = walletBusy;
    $('walletConnectBtn').disabled = walletBusy;
    $('walletConnectBtn').hidden = !wcAvailable;

    const sol = (window.SOL && window.SOL.account()) || null;
    const solBtn = $('solWalletBtn');
    setWalletLabel($('solWalletLabel'), 'ui.connect_solana_wallet', sol);
    if (solBusy) $('solWalletLabel').textContent = 'Connecting…';
    solBtn.disabled = solBusy;
    solBtn.classList.toggle('primary', !sol);
    const solWc = $('solWcBtn');
    solWc.hidden = !!sol || !(window.ArcWalletSol && window.ArcWalletSol.available());
    solWc.disabled = solBusy;
  }

  async function toggleSolanaWallet(forceWc) {
    if (solBusy || !window.SOL) return;
    solBusy = true; updateWalletUi();
    try {
      if (window.SOL.account()) await window.SOL.disconnect();
      else await window.SOL.connect(null, forceWc);
    } catch (e) {
      // usuário recusou na carteira ou fechou o modal: não é erro
      if (!(e && (e.code === 'USER_CLOSED' || e.code === 4001))) {
        console.error('[sol] connect failed:', e);
        alert((e && e.message) || String(e));
      }
    } finally {
      solBusy = false; updateWalletUi();
    }
  }

  // volta ao estado "desconectado"
  function clearWalletState() {
    accounts = [];
    web3 = null;
    walletType = null;
    updateWalletUi();
    const warn = $('networkWarn'); if (warn) warn.style.display = 'none';
  }

  function bindWalletEvents(wallet) {
    if (walletEventsBound) return; // listeners só uma vez, senão cada reconexão empilha handlers
    walletEventsBound = true;
    wallet.on('accountsChanged', (list) => {
      if (!list || !list.length) { clearWalletState(); return; } // usuário revogou/desconectou pela carteira
      accounts = list.slice();
      updateWalletUi();
    });
    wallet.on('chainChanged', () => { checkNetwork().catch(() => {}); });
    wallet.on('disconnect', () => { clearWalletState(); }); // sessão WalletConnect encerrada/expirada pela carteira
  }

  // Lógica compartilhada de "pós-conexão": atualiza a UI, prepara contratos e
  // recarrega os dados. Usada tanto pelo clique em "Connect wallet" /
  // "WalletConnect" quanto pela reconexão silenciosa no carregamento da página.
  async function finishWalletConnection(connectedAccounts, type) {
    const wallet = await whenWalletReady();
    const provider = wallet.getProvider();
    if (!provider) throw new Error('The wallet connected but did not return a provider.');
    web3 = newWeb3(signerProvider(provider));
    accounts = connectedAccounts.slice();
    walletType = type || wallet.getType();
    updateWalletUi();
    try { await checkNetwork(); } catch (e) { console.warn('[wallet] could not check the network:', e); }
    bindWalletEvents(wallet);

  }

  // kind: 'auto' (carteira do navegador; se não houver, WalletConnect) |
  //       'injected' | 'walletconnect'
  async function connectWallet(kind) {
    if (walletBusy) return;
    walletBusy = true; updateWalletUi();
    try {
      const wallet = await whenWalletReady();
      const r = await wallet.connect(kind || 'auto');
      await finishWalletConnection(r.accounts, r.type);
    } catch (e) {
      // usuário fechou o modal do WalletConnect ou recusou na carteira: não é erro
      if (e && (e.code === 'USER_CLOSED' || e.code === 4001)) return;
      console.error('[wallet] connect failed:', e);
      alert((e && e.message) || String(e));
    } finally {
      walletBusy = false; updateWalletUi();
    }
  }

  async function disconnectWallet() {
    try {
      const wallet = await whenWalletReady();
      await wallet.disconnect();
    } catch (e) { console.warn('[wallet] disconnect:', e); }
    clearWalletState();
  }

  // Reconexão silenciosa (sem popup): a carteira injetada usa eth_accounts
  // (≠ eth_requestAccounts, que abre popup) e o WalletConnect restaura a sessão
  // salva. Se o usuário clicou em Disconnect antes, wallet.js respeita e não
  // reconecta.
  async function tryAutoReconnectWallet() {
    try {
      const wallet = await whenWalletReady();
      wcAvailable = wallet.isWalletConnectConfigured();
      updateWalletUi();
      const r = await wallet.autoReconnect();
      if (r && r.accounts && r.accounts.length) await finishWalletConnection(r.accounts, r.type);
    } catch (e) {
      console.warn('Failed to silently reconnect the wallet:', e);
    }
  }

  async function checkNetwork() {
    const warn = $('networkWarn');
    if (!warn) return;
    // CHAIN_ID = 0 significa "ainda não sei o chainId da ARC" — nesse caso o
    // aviso fica desligado em vez de acusar rede errada pra todo mundo.
    if (!CONFIG.CHAIN_ID || !web3) { warn.style.display = 'none'; return; }
    const chainId = await web3.eth.getChainId();
    const swapNetId = window.__swapNet && window.__swapNet.chainId;
    const wrong = Number(chainId) !== Number(CONFIG.CHAIN_ID) && !(swapNetId && Number(chainId) === Number(swapNetId));
    warn.innerHTML = (I18N.t("js.wrong_network_connect_to")+" ") + CONFIG.NETWORK_NAME +
      ' (chainId ' + CONFIG.CHAIN_ID + ') para usar estes contratos ' +
      ("<button id=\"switchNetBtn\" class=\"mini-btn\" style=\"margin-left:8px\">"+I18N.t("js.switch_network")+"</button>");
    warn.style.display = wrong ? 'block' : 'none';
    const b = $('switchNetBtn');
    if (b) b.addEventListener('click', switchToArcNetwork);
  }

  // Pede pra carteira trocar pra ARC. Se a rede ainda não estiver cadastrada
  // (erro 4902), tenta adicioná-la com os dados do CONFIG. Sem EXPLORER_BASE
  // ou com CHAIN_ID = 0 isso não tem como funcionar — por isso o aviso.
  async function switchToArcNetwork() {
    const wallet = window.ArcWallet;
    const provider = wallet && wallet.getProvider();
    if (!provider) return;
    if (!CONFIG.CHAIN_ID) { alert('CONFIG.CHAIN_ID is still 0 — set the real ARC chainId at the top of the <script>.'); return; }
    const hexId = '0x' + Number(CONFIG.CHAIN_ID).toString(16);
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexId }] });
    } catch (e) {
      if (e && (e.code === 4902 || (e.data && e.data.originalError && e.data.originalError.code === 4902))) {
        try {
          await provider.request({
            method: 'wallet_addEthereumChain',
            params: [{
              chainId: hexId,
              chainName: CONFIG.NETWORK_NAME,
              nativeCurrency: { name: CONFIG.NATIVE_SYMBOL, symbol: CONFIG.NATIVE_SYMBOL, decimals: CONFIG.NATIVE_DECIMALS || 18 },
              rpcUrls: CONFIG.READ_RPC_URLS,
              blockExplorerUrls: CONFIG.EXPLORER_BASE ? [CONFIG.EXPLORER_BASE] : []
            }]
          });
        } catch (e2) { alert('Could not add the network: ' + (e2.message || e2)); }
      } else if (!(e && e.code === 4001)) {
        alert('Could not switch networks: ' + (e.message || e));
      }
    }
    try { await checkNetwork(); } catch (e) { /* o evento chainChanged também refaz a checagem */ }
  }

  function getPoolManager() {
    // só leitura (extsload/eventos): sempre pelo RPC público. Com a carteira numa
    // outra rede (ex.: BSC) o extsload falhava e o preço virava "No liquidity yet".
    return newContract(readWeb3, POOL_MANAGER_ABI, CONFIG.POOL_MANAGER_ADDRESS);
  }
  function getErc20(addr) { return newContract(web3 || readWeb3, ERC20_ABI, addr); }
  // web3.utils.toWei/fromWei só sabem trabalhar com 18 decimais, então usamos BigInt pra qualquer decimais.
  function toUnits(amountStr, decimals) {
    const s = String(amountStr).trim();
    if (!s) return '0';
    const neg = s.startsWith('-');
    const [whole, frac = ''] = (neg ? s.slice(1) : s).split('.');
    const fracPadded = (frac + '0'.repeat(decimals)).slice(0, decimals);
    const raw = (whole || '0') + fracPadded;
    const val = BigInt(raw || '0');
    return (neg ? -val : val).toString();
  }
  function fromUnits(raw, decimals) {
    let v = BigInt(raw);
    const neg = v < 0n;
    if (neg) v = -v;
    const base = 10n ** BigInt(decimals);
    const whole = v / base;
    const frac = (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
    const out = frac ? whole.toString() + '.' + frac : whole.toString();
    return (neg ? '-' : '') + out;
  }

  /* ================= helpers Uniswap V4 =================

     Em V4 não existe getReserves(): o preço de um pool é o sqrtPriceX96
     guardado no slot0 dentro do PoolManager. A StateLibrary oficial calcula o
     slot como keccak256(abi.encodePacked(poolId, POOLS_SLOT)) e lê via
     extsload(). É exatamente isso que as funções abaixo fazem em JS.

     slot0 empacota, do bit 0 pra cima:
       sqrtPriceX96 (160) | tick (24) | protocolFee (24) | lpFee (24)
     ====================================================== */

  const ZERO_BYTES32 = '0x0000000000000000000000000000000000000000000000000000000000000000';
  const Q96 = 2n ** 96n;

  function isZeroAddr(a) { return !a || /^0x0{40}$/i.test(a); }
  function isZeroPoolId(id) { return !id || id === ZERO_BYTES32 || /^0x0+$/.test(id); }

  function poolStateSlot(poolId) {
    return W3().utils.keccak256(
      W3().utils.encodePacked(
        { value: poolId, type: 'bytes32' },
        { value: CONFIG.POOLS_MAPPING_SLOT, type: 'uint256' }
      )
    );
  }

  // Devolve sqrtPriceX96 como BigInt, ou 0n se o pool não existir / o slot
  // configurado estiver errado / o RPC recusar a chamada.
  // extsload pelo RPC de leitura. O transporte (fila anti-429 + troca de RPC em
  // 429/5xx) já faz o failover; aqui NÃO rotacionamos RPCs por conta própria —
  // fazer isso nas ~14 sondas paralelas do probePoolKey multiplicava as chamadas
  // e travava a cotação. Em modo `retry` (preço da tela de swap) tentamos mais
  // uma vez, mas só para falha de rede: revert/erro de contrato sobe direto.
  const isContractRevert = (e) => !!e && (e.name === 'ContractExecutionError' || /revert/i.test(String(e.message || e)));
  async function pmExtsload(slot, retry) {
    const call = () => newContract(readWeb3, POOL_MANAGER_ABI, CONFIG.POOL_MANAGER_ADDRESS).methods.extsload(slot).call();
    try { return await call(); }
    catch (e) {
      if (!retry || isContractRevert(e)) throw e;
      await new Promise((r) => setTimeout(r, 800));
      return await call();
    }
  }

  // strict=true: propaga o erro de RPC (usado pelo preço da tela de swap).
  // strict=false (padrão): devolve 0n em caso de falha, como antes.
  async function readPoolSqrtPrice(poolId, strict) {
    if (isZeroPoolId(poolId) || isZeroAddr(CONFIG.POOL_MANAGER_ADDRESS)) return 0n;
    try {
      const raw = await pmExtsload(poolStateSlot(poolId), !!strict);
      const word = BigInt(raw);
      return word & ((1n << 160n) - 1n);
    } catch (e) {
      console.warn('[price] extsload no PoolManager falhou (pool ' + String(poolId).slice(0, 10) + '…):', e && e.message ? e.message : e);
      if (strict) throw e;
      return 0n;
    }
  }

  // Converte sqrtPriceX96 em "quanto de quote vale 1 token", já ajustado por
  // decimais (o ativo de cotação pode ter decimais diferentes de 18).
  // sqrtPriceX96 codifica amount1/amount0 em unidades BRUTAS.
  function sqrtPriceToQuotePerToken(sqrtPriceX96, tokenIsCurrency0, quoteDecimals) {
    if (!sqrtPriceX96 || sqrtPriceX96 === 0n) return null;
    const SCALE = 10n ** 30n; // precisão intermediária folgada
    // price1per0 (bruto) * SCALE
    const price1per0 = (sqrtPriceX96 * sqrtPriceX96 * SCALE) / (Q96 * Q96);
    if (price1per0 === 0n) return null;
    // quoteBruto por tokenBruto
    const quotePerTokenRaw = tokenIsCurrency0
      ? Number(price1per0) / Number(SCALE)
      : Number(SCALE) / Number(price1per0);
    if (!isFinite(quotePerTokenRaw) || quotePerTokenRaw <= 0) return null;
    // ajuste de decimais: bruto -> humano
    return quotePerTokenRaw * Math.pow(10, 18 - (quoteDecimals != null ? quoteDecimals : 18));
  }

  $('solWalletBtn').addEventListener('click', () => toggleSolanaWallet(false));
  $('solWcBtn').addEventListener('click', () => toggleSolanaWallet(true));
  $('walletBtn').addEventListener('click', () => { if (accounts[0]) disconnectWallet(); else setEvmOptions($('evmOptions').hidden); });
  $('metaMaskBtn').addEventListener('click', () => connectWallet('metamask'));
  $('walletConnectBtn').addEventListener('click', () => connectWallet('walletconnect'));
  if (window.SOL) window.SOL.onChange(updateWalletUi);
  updateWalletUi();

  /* ---------------- tema claro/escuro (escuro por padrão) ---------------- */
  (function setupThemeToggle() {
    const btn = $('themeToggle');
    if (!btn) return;
    const current = () => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    btn.addEventListener('click', () => {
      const next = current() === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('arc.theme', next); } catch (e) { /* modo privado: só não persiste */ }
      const m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute('content', next === 'light' ? '#f5f5f4' : '#0a0a0a');
    });
  })();

  // a barra de navegação vira só-ícones no mobile: garante rótulo acessível/tooltip
  document.querySelectorAll('.navtab').forEach(el => {
    const label = el.querySelector('span');
    if (label && !el.getAttribute('aria-label')) { el.setAttribute('aria-label', label.textContent.trim()); el.title = label.textContent.trim(); }
  });

  /* ---------------- launch sequence ---------------- */

  /* ---------------- envio de transação tolerante a "already known" ----------------
     RPCs em geral às vezes retransmitem a mesma tx já assinada;
     o nó responde "already known" pra segunda tentativa. Isso NÃO significa que a
     transação falhou — ela já está na mempool (ou já minerada). Sem esse tratamento,
     o web3.js derruba o hash que ele mesmo capturou e mostra um erro pro usuário
     mesmo a compra tendo ido pra frente. Aqui, ao ver esse erro, em vez de rejeitar
     a promise a gente espera a confirmação do hash que já temos. */
  function isDuplicateTxError(err) {
    const msg = (err && err.message) || String(err);
    return /already known|known transaction|nonce too low|replacement transaction underpriced/i.test(msg);
  }

  function sendTx(promiEvent, onDuplicate) {
    return new Promise((resolve, reject) => {
      let hash = null;
      let settled = false;
      promiEvent
        .on('transactionHash', (h) => { hash = h; })
        .on('receipt', (receipt) => { if (!settled) { settled = true; resolve(WEB3_V4 ? normReceipt(W3(), receipt) : receipt); } })
        .on('error', (err) => {
          if (settled) return;
          settled = true;
          if (isDuplicateTxError(err)) {
            if (onDuplicate) onDuplicate(hash);
            if (hash) {
              // temos o hash — só espera confirmar, sem reenviar nada
              waitForReceipt(hash).then(resolve).catch(reject);
            } else {
              // caso mais comum: a MetaMask nem chegou a devolver um hash antes
              // de recusar o reenvio. Sinaliza isso pro chamador, que precisa
              // confirmar por outro caminho (nonce + estado on-chain).
              reject(Object.assign(new Error('Duplicate transaction with no hash available.'), { duplicateNoHash: true }));
            }
          } else {
            reject(err);
          }
        });
    });
  }

  async function waitForReceipt(hash, timeoutMs = 180000, intervalMs = 3000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const receipt = await W3().eth.getTransactionReceipt(hash).catch(() => null);
      if (receipt) return receipt;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error('The transaction ' + hash + ' was already sent but hasn\'t confirmed after a few minutes. Check the hash on the network explorer before trying again — resending now could duplicate the action.');
  }

  // espera o nonce (nº de transações confirmadas) da carteira avançar além do
  // valor registrado antes do envio — sinal de que ALGUMA transação daquele
  // "slot" foi minerada (a original, já que o nó recusou o reenvio por já
  // conhecê-la, não uma tx nova).
  async function waitForNonceAdvance(account, baselineNonce, timeoutMs = 180000, intervalMs = 3000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const current = await W3().eth.getTransactionCount(account, 'latest').catch(() => baselineNonce);
      if (Number(current) > Number(baselineNonce)) return current;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error('The network didn\'t confirm the pending transaction after a few minutes. Check your wallet/the explorer before trying again — resending now could duplicate the action.');
  }

  // roda uma etapa do lançamento tolerando "already known" mesmo sem hash:
  // se o envio falhar por duplicidade, espera o nonce avançar e confirma o
  // sucesso da etapa checando o estado on-chain (verifyFn), em vez de reenviar.
  async function runStep(status, account, sendFn, dupMessage, verifyFn) {
    const nonceBefore = await W3().eth.getTransactionCount(account, 'pending');
    try {
      return await sendFn();
    } catch (e) {
      if (!e.duplicateNoHash && !isDuplicateTxError(e)) throw e;
      setStatus(status, dupMessage + ' Confirming on-chain instead of resending...', 'pending');
      await waitForNonceAdvance(account, nonceBefore);
      if (verifyFn) {
        const result = await verifyFn();
        if (!result) {
          throw new Error('The wallet\'s nonce advanced, but the on-chain effect of this step could not be confirmed. Check the explorer before trying again.');
        }
        return result;
      }
      return null;
    }
  }

  /* ================= custom-error decoding =================
     Every revert in this stack is a custom error (4-byte selector), so a raw
     wallet error reads as an opaque blob. This is the same selector table the
     standalone SwapRouter debugger uses, so the site and the debugger report
     the exact same cause for the exact same failure. */

  const ERROR_MAP = {
    /* --- erros genéricos --- */
    "ae18210a": { name: "NotPoolManager", types: [] },
    "203d82d8": { name: "Expired", types: [] },
    "1f2a2005": { name: "ZeroAmount", types: [] },
    "0bba69fb": { name: "BadValue", types: [] },
    "4e86d23a": { name: "TooLittleReceived", types: ["uint256", "uint256"] },
    "90b8ec18": { name: "TransferFailed", types: [] },
    "f4b3b1bc": { name: "NativeTransferFailed", types: [] },
    "ab143c06": { name: "Reentrancy", types: [] },
    "d92e233d": { name: "ZeroAddress", types: [] },
    "e450d38c": { name: "ERC20InsufficientBalance", types: ["address", "uint256", "uint256"] },
    "96c6fd1e": { name: "ERC20InvalidSender", types: ["address"] },
    "ec442f05": { name: "ERC20InvalidReceiver", types: ["address"] },
    "fb8f41b2": { name: "ERC20InsufficientAllowance", types: ["address", "uint256", "uint256"] },
    "e602df05": { name: "ERC20InvalidApprover", types: ["address"] },
    "94280d62": { name: "ERC20InvalidSpender", types: ["address"] },
    "fb7f5079": { name: "SafeTransferFailed", types: [] },
    "118cdaa7": { name: "OwnableUnauthorizedAccount", types: ["address"] },
    "1e4fbdf7": { name: "OwnableInvalidOwner", types: ["address"] },
    "3ee5aeb5": { name: "ReentrancyGuardReentrantCall", types: [] },
    "ffcc84f9": { name: "FullMathOverflow", types: [] },
    "ce8ef7fc": { name: "InvalidTick", types: [] },
    "31efafe8": { name: "InvalidSqrtPrice", types: [] },
    "b03425ae": { name: "LiquidityOverflow", types: [] },
    "7e1d4950": { name: "V4Settler_NotPoolManager", types: [] },
  };

  const ERROR_HINTS = {
    ERC20InsufficientAllowance: 'The spender was not approved for enough. Approve again and retry.',
    ERC20InsufficientBalance: 'Your wallet does not hold enough of this token.',
    SafeTransferFailed: 'An ERC20 transfer returned false or reverted.',
    ReentrancyGuardReentrantCall: 'Reentrant call blocked by the contract guard.'
  };

  // web3 buries revert data in a different place depending on provider and on
  // whether it came from eth_call or from eth_sendTransaction, so try them all
  // and fall back to fishing the hex out of the message.
  function extractRevertData(err) {
    if (!err) return null;
    const seen = new Set();
    const stack = [err];
    while (stack.length) {
      const node = stack.shift();
      if (!node || seen.has(node)) continue;
      if (typeof node === 'string') {
        if (/^0x[0-9a-fA-F]{8,}$/.test(node)) return node;
        continue;
      }
      if (typeof node !== 'object') continue;
      seen.add(node);
      ['data', 'error', 'innerError', 'cause', 'originalError', 'value', 'result'].forEach(k => {
        if (node[k] !== undefined) stack.push(node[k]);
      });
    }
    const msg = (err && (err.message || err.reason)) ? String(err.message || err.reason) : '';
    const m = msg.match(/0x[0-9a-fA-F]{8,}/);
    return m ? m[0] : null;
  }

  // Turns any thrown error into a sentence a human can act on.
  function decodeRevert(err) {
    const fallback = (err && (err.message || err.reason)) ? String(err.message || err.reason) : String(err);
    const data = extractRevertData(err);
    if (!data || data.length < 10) return fallback;
    const selector = data.slice(2, 10).toLowerCase();

    if (selector === '08c379a0') {
      try {
        return 'Reverted: ' + W3().eth.abi.decodeParameter('string', '0x' + data.slice(10));
      } catch (e) { return 'Reverted with an Error(string) that could not be decoded.'; }
    }
    if (selector === '4e487b71') {
      try {
        const code = W3().eth.abi.decodeParameter('uint256', '0x' + data.slice(10));
        return 'Panic(' + code + ') — EVM-level failure (overflow, division by zero, bad array index).';
      } catch (e) { return 'Panic() — EVM-level failure.'; }
    }

    const known = ERROR_MAP[selector];
    if (!known) return 'Reverted with an unknown custom error (selector 0x' + selector + '). ' + fallback;

    let label = known.name + '()';
    if (known.types.length) {
      try {
        const args = W3().eth.abi.decodeParameters(known.types, '0x' + data.slice(10));
        label = known.name + '(' + known.types.map((_, i) => String(args[i])).join(', ') + ')';
      } catch (e) { label = known.name + '(...)'; }
    }
    const hint = ERROR_HINTS[known.name];
    return label + (hint ? ' — ' + hint : '');
  }

  /* ================= slippage and quoting =================
     The SwapRouter reverts with SwapRouter_ZeroMinOut() whenever minOut == 0,
     so the front-end has to price the order before sending it. Every trade
     below therefore runs the exact same call through eth_call first (no gas,
     no signature), takes the amountOut that simulation returns, and sends the
     real transaction with minOut = amountOut - slippage. That is exactly what
     the debugger does when it says "simulation passed". */

  // plain-text amount for status lines (fmt() returns HTML with <sub>)
  function fmtAmount(raw, decimals) {
    const x = Number(fromUnits(raw, decimals));
    if (!isFinite(x)) return String(raw);
    if (x !== 0 && Math.abs(x) < 0.000001) return x.toExponential(4);
    return x.toLocaleString('en-US', { maximumFractionDigits: 6 });
  }

  // Runs the trade as eth_call and returns the expected output. minOut is 1
  // here (the smallest value the contract accepts) so the simulation only
  // fails on a real problem, never on slippage.
  async function simulateOut(method, opts) {
    const out = await method.call(opts);
    return (out && out.toString) ? out.toString() : String(out);
  }

  // deadline "fresco": calculado na hora de cada envio, não reaproveitado de
  // etapas anteriores. Reaproveitar um deadline calculado minutos atrás é o
  // motivo mais comum da compra inicial reverter com EXPIRED no router —
  // a tx é minerada (o nonce avança) mas falha, sem aumentar o saldo.
  function freshDeadline(secondsFromNow = 1200) {
    return Math.floor(Date.now() / 1000) + secondsFromNow;
  }

  /* ---------------- stock assets ---------------- */

  let stockClassFilter = 'all';

  function renderStockAssets() {
    const list = CONFIG.STOCK_ASSETS || [];
    $('stockCountBadge').textContent = list.length + ' asset' + (list.length === 1 ? '' : 's');

    const filtersBox = $('stockFilters');
    const classes = [...new Set(list.map(a => a.assetClass).filter(Boolean))];
    if (classes.length) {
      filtersBox.style.display = 'flex';
      filtersBox.innerHTML = ['all', ...classes].map(c =>
        '<button class="tf-chip' + (stockClassFilter === c ? ' active' : '') + '" data-stock-class="' + c + '">' +
          (c === 'all' ? 'All' : c) +
        '</button>'
      ).join('');
      filtersBox.querySelectorAll('[data-stock-class]').forEach(btn => {
        btn.addEventListener('click', () => { stockClassFilter = btn.dataset.stockClass; renderStockAssets(); });
      });
    } else {
      filtersBox.style.display = 'none';
      filtersBox.innerHTML = '';
    }

    const area = $('stockListArea');
    if (!list.length) {
      area.innerHTML = ("<div class=\"empty\">"+I18N.t("js.no_stock_assets_are_configured")+"<br>") +
        '<span style="color:var(--ink-faint);font-size:11.5px">Once tokenized stock assets are added to CONFIG.STOCK_ASSETS, they will show up here with contract, chain and verification status.</span></div>';
      return;
    }

    const shown = stockClassFilter === 'all' ? list : list.filter(a => a.assetClass === stockClassFilter);
    if (!shown.length) {
      area.innerHTML = ("<div class=\"empty\">"+I18N.t("js.no_assets_in_this_class")+"</div>");
      return;
    }

    area.innerHTML = '<div class="stock-list">' + shown.map(a => {
      const explorerUrl = (CONFIG.EXPLORER_BASE && a.address) ? CONFIG.EXPLORER_BASE.replace(/\/+$/, '') + '/address/' + a.address : '';
      return '<div class="stock-row" data-stock-addr="' + (a.address || '') + '">' +
        (a.logoUrl ? '<img class="stock-row-logo" src="' + a.logoUrl + '" alt="" onerror="this.outerHTML=\'<div class=&quot;stock-row-logo&quot;></div>\'" />' : '<div class="stock-row-logo"></div>') +
        '<div class="stock-row-main">' +
          '<div class="stock-row-top">' +
            '<span class="stock-row-name">' + (a.name || '?') + '</span>' +
            '<span class="tc-sym">' + (a.symbol || '') + '</span>' +
            (a.verified ? '<span class="stock-verified">✓ verified</span>' : '') +
          '</div>' +
          '<div class="stock-row-desc">' + (a.description || (I18N.t("js.no_description_yet"))) + '</div>' +
        '</div>' +
        '<div class="stock-row-meta">' +
          '<span class="field-note">' + (a.chain || CONFIG.NETWORK_NAME || '') + '</span>' +
          (a.address ?
            '<span class="stock-row-contract">' + short(a.address) +
              '<button type="button" class="stock-copy-btn" data-copy="' + a.address + '">copy</button>' +
              (explorerUrl ? '<a href="' + explorerUrl + '" target="_blank" rel="noopener" class="stock-copy-btn" style="text-decoration:none">explorer</a>' : '') +
            '</span>'
          : '') +
        '</div>' +
      '</div>';
    }).join('') + '</div>';

    area.querySelectorAll('.stock-copy-btn[data-copy]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(btn.dataset.copy).then(() => {
          const old = btn.textContent; btn.textContent = 'copied'; setTimeout(() => { btn.textContent = old; }, 1200);
        }).catch(() => {});
      });
    });
  }

  /* ---------------- boot ---------------- */
  (function bootFooter() {
    const foot = $('footNetwork');
    if (foot) foot.textContent = CONFIG.CHAIN_ID ? CONFIG.NETWORK_NAME + ' · chainId ' + CONFIG.CHAIN_ID : '';
    if (isZeroAddr(CONFIG.POOL_MANAGER_ADDRESS)) console.warn('[config] POOL_MANAGER_ADDRESS ainda zerado');
    if (!CONFIG.CHAIN_ID) console.warn('[config] CHAIN_ID ainda zerado');
  })();
  tryAutoReconnectWallet(); // se a wallet já estava autorizada antes do refresh, reconecta sem popup
