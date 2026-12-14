<?php
/**
 * pricescall.php — agregador de preços com várias fontes e fallback em cascata.
 *
 * Moedas (ETH, BNB):   CoinGecko → CoinMarketCap → Binance → Coinbase → on-chain (Chainlink/PancakeSwap na BSC,
 *                      pool ETH/USDG da Uniswap V4 na Robinhood Chain)
 * Stock tokens:        pools da Uniswap V4 (extsload no PoolManager), V3 (getPool/slot0/liquidity + saldos) e V2 (getPair/getReserves)
 *                      na Robinhood Chain; vale o pool mais profundo (V3/V2: liquidez TOTAL do pool, como no explorer) → preço da ação subjacente (Stooq/Yahoo) → último preço bom (stale)
 *                      304 tokens da Robinhood Chain (lista gerada a partir do tokens3.js de 2026-10-04).
 *
 * Como funciona: cada fonte tem TTL próprio (protege a cota grátis do CoinGecko/CMC) e as respostas ficam num
 * state.json. Muitos visitantes = o mesmo número de chamadas externas. Só UM processo atualiza por vez (flock);
 * os outros recebem o último valor na hora.
 *
 * Uso:   GET  /pricescall.php                      → todos os preços
 *        GET  /pricescall.php?symbols=ETH,NVDA     → só esses (não diferencia maiúscula/minúscula: aNVDA = ANVDA)
 *        GET  /pricescall.php?force=1&key=ADMIN    → ignora o cache (precisa de admin_key)
 *        GET  /pricescall.php?debug=1&key=ADMIN    → estado interno (fontes, pools, RPCs)
 *        GET  /pricescall.php?diag=NVDA&key=ADMIN  → TODOS os pools do token (V4/V3/V2, qualquer cotação) e por que cada um foi aceito/recusado
 *        CLI: php pricescall.php refresh | loop [seg] | discover | status | diag SIMBOLO      (cron: * * * * * php .../pricescall.php loop 15)
 *
 * Requisitos: PHP 7.4+ (64 bits), extensões curl e json. Chaves/ajustes: pricescall.config.php (ver .sample) ou
 * variáveis de ambiente CMC_API_KEY, CG_API_KEY, PRICESCALL_ADMIN_KEY.
 */
declare(strict_types=1);
require_once __DIR__ . '/pricescall_qv.php';
const PC_VERSION = '1.4.0';
const PC_NATIVE  = '0x0000000000000000000000000000000000000000';
$GLOBALS['pc_t0'] = microtime(true);
$GLOBALS['pc_budget'] = 20.0;

/* ════════════════════════════ 1. CONFIG ════════════════════════════ */

function default_config(): array
{
    return [
        // CORS: só estas origens (sem barra no final) recebem Access-Control-Allow-Origin.
        'allowed_origins' => [
            'http://127.0.0.1:5500/',
            'http://localhost:5500',
            'https://paynch.app',
            'https://www.paynch.app',
            'https://ginnanrh.xyz/',
        ],
        'admin_key'     => '',            // vazio = force/debug desativados
        'data_dir'      => '',            // vazio = ./pricescall_data (bloqueada por .htaccess)
        'keys'          => ['coingecko' => '', 'cmc' => '', 'stooq' => '', 'finnhub' => ''],   // CoinGecko "Demo" (opcional) e CMC (necessária)
        'ttl_response'  => 8,             // segundos que a resposta pronta vale
        'serve_stale_s' => 90,            // se a resposta tem até isso, entrega na hora e atualiza depois de responder
        'time_budget_s' => 20,            // teto de tempo de uma atualização
        'http'          => ['timeout' => 7, 'connect_timeout' => 3],
        'rpc_batch_size' => 30,           // reduzido sozinho (e lembrado) se o RPC responder 413
        'backoff_max'   => 600,
        'warn_dev_pct'  => 5.0,           // diverge mais que isso entre fontes → aviso em "warn"
        'stooq_chunk'   => 40,            // tickers por requisição ao Stooq (vários por chamada)
        'finnhub_per_run' => 40,          // máximo de consultas ao Finnhub por atualização (1 por ticker; plano grátis = 60/min)
        'yahoo_per_run' => 20,            // máximo de consultas ao Yahoo por atualização (é 1 requisição por ticker)

        'endpoints' => [
            'coingecko' => 'https://api.coingecko.com/api/v3',
            'cmc'       => 'https://pro-api.coinmarketcap.com',
            'binance'   => ['https://data-api.binance.vision', 'https://api.binance.com'],
            'coinbase'  => 'https://api.coinbase.com',
            'stooq'     => 'https://stooq.com',
            'yahoo'     => 'https://query1.finance.yahoo.com',
            'yahoo2'    => 'https://query2.finance.yahoo.com',   // espelho do Yahoo, tentado se o query1 falhar
            'finnhub'   => 'https://finnhub.io/api/v1',
        ],

        // ttl = intervalo mínimo entre chamadas à fonte · max_age = idade máxima do dado para ainda valer.
        // CoinGecko Demo ≈ 10.000 chamadas/mês e CMC Basic ≈ 10.000 créditos/mês: ttl 300s/600s cabe folgado.
        'src' => [
            'coingecko' => ['ttl' => 300, 'max_age' => 1800],
            'cmc'       => ['ttl' => 600, 'max_age' => 3600],
            'binance'   => ['ttl' => 20,  'max_age' => 300],
            'coinbase'  => ['ttl' => 30,  'max_age' => 300],
            'chainlink' => ['ttl' => 30,  'max_age' => 900],
            'pancakev2' => ['ttl' => 30,  'max_age' => 300],
            'v4pool'    => ['ttl' => 15,  'max_age' => 120],
            'v3pool'    => ['ttl' => 15,  'max_age' => 120],
            'v2pool'    => ['ttl' => 15,  'max_age' => 120],
            'stooq'     => ['ttl' => 300, 'max_age' => 259200],
            'yahoo'     => ['ttl' => 300, 'max_age' => 259200],
            'finnhub'   => ['ttl' => 60,  'max_age' => 259200],
            'cgaddr'    => ['ttl' => 3600, 'max_age' => 86400],
        ],
        // Ordem de preferência (a primeira fonte utilizável vence). Reordene à vontade.
        'coin_priority'  => ['coingecko', 'cmc', 'binance', 'coinbase', 'chainlink', 'pancakev2', 'v4pool'],
                'token_priority' => ['v4pool', 'coingecko', 'cmc', 'binance', 'coinbase', 'cgaddr', 'stooq', 'finnhub', 'yahoo'],

        'chains' => [
            'robinhood' => [
                'id' => 4663,
                'private_rpcs' => [],      // ex.: a URL do QuickNode (com a chave) — fica só no servidor
                'rpcs' => [
                   // 'https://rpc.mainnet.chain.robinhood.com',
                    'https://rpc-robinhood.globalstake.io',
                    'https://robinhood-mainnet.gateway.tatum.io',
                    'https://rpc.mainnet.chain.robinhood.com',
                    'https://robinhood-rpc.publicnode.com',
                    'https://lb.routeme.sh/rpc/evm/4663',
                    'https://robinhood.rpc.blxrbdn.com',
                    'https://rpc-robinhood.blockmachine.io',
                    'https://robinhood.api.pocket.network',
                    'https://rpc.nodeflare.app/robinhood/public',
                    'https://rpc.ordofi.network',
                ],
            ],
            'bsc' => [
                'id' => 56,
                'private_rpcs' => [],
                'rpcs' => [
                    'https://bsc-dataseed.binance.org/',
                    'https://bsc-dataseed1.defibit.io/',
                    'https://bsc-dataseed1.ninicoin.io/',
                    'https://bsc-rpc.publicnode.com',
                ],
            ],
        ],

        // Uniswap V4 na Robinhood Chain (mesmos valores do CONFIG do front)
        'v4' => [
            'chain'        => 'robinhood',
            'pool_manager' => '0x8366a39CC670B4001A1121B8F6A443A643e40951',
            'pools_slot'   => 6,
            'usdg'         => '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
            'weth'         => '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73',
            'stable_usd'   => ['USDG' => 1.0],
            'tiers1'       => [[100, 1], [500, 10], [3000, 60], [10000, 200], [2500, 50], [2500, 25]],
            'tiers2'       => [[200, 4], [400, 8], [1000, 20], [5000, 100], [20000, 400], [8388608, 60], [8388608, 10], [8388608, 1], [8388608, 200], [2000, 20], [9900, 99], [29900, 299], [50000, 500]],
            'min_depth_usd'    => 200.0,   // pool mais raso que isso → usa a referência (se houver) e avisa
            'discover_per_run' => 6,       // tokens descobertos por atualização (CLI "discover" ignora o limite)
            'rediscover_s'     => 21600,
            'neg_retry_s'      => 7200,    // token sem pool: tenta de novo só a cada 2h (são ~300 tokens)
            'liq_ttl'          => 900,
        ],

        // Uniswap V3 na Robinhood Chain (deployments oficiais da Uniswap). Mesma cotação (USDG/WETH) e mesmos limites do V4.
        // Descoberta: factory.getPool(token, cotação, fee) para cada fee; guarda o pool mais profundo. 'enabled' => false desliga.
        'v3' => [
            'enabled'          => true,
            'factory'          => '0x1f7d7550B1b028f7571E69A784071F0205FD2EfA',
            'fees'             => [100, 500, 3000, 10000],
            'discover_per_run' => 10,
        ],

        // Uniswap V2 na Robinhood Chain (docs oficiais da Uniswap; confirmado no explorer como UniswapV2Factory).
        // Descoberta: factory.getPair(token, cotação); preço e liquidez vêm de getReserves(). Taxa fixa de 0,3%.
        'v2' => [
            'enabled'          => true,
            'factory'          => '0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f',
            'router'           => '0x89e5db8b5aa49aa85ac63f691524311aeb649eba',   // referência (execução ainda não usa)
            'discover_per_run' => 10,
        ],

        // Outras cotações em dólar para V3/V2 (ex.: USDC, USDT da Robinhood Chain). Use `diag SIMBOLO` para ver contra quais
        // tokens os pools existem e coloque aqui só stablecoins: 'USDC' => ['address' => '0x…', 'usd' => 1.0]
        'extra_quotes' => [],

        // Moedas. onchain = fontes de fallback lidas direto nas redes.
        'coins' => [
            'ETH' => [
                'cg' => 'ethereum', 'cmc' => 1027, 'binance' => 'ETHUSDT', 'coinbase' => 'ETH-USD',
                'min' => 10, 'max' => 1000000,
                'onchain' => [
                    ['type' => 'chainlink', 'chain' => 'bsc', 'feed' => '0x9ef1B8c0E4F7dc8bF5719Ea496883DC6401d5b2e', 'decimals' => 8],
                    ['type' => 'univ2', 'chain' => 'bsc', 'router' => '0x10ED43C718714eb63d5aA57B78B54704E256024E',
                     'path' => ['0x2170Ed0880ac9A755fd29B2688956BD959F933F8', '0xbb4CdB9CBd36B01bD1cBaEBF2de08d9173bc095c', '0x55d398326f99059fF775485246999027B3197955'],
                     'dec_in' => 18, 'dec_out' => 18],
                    ['type' => 'v4pair', 'base' => PC_NATIVE],   // ETH nativo × USDG na Robinhood Chain
                ],
            ],
            'BNB' => [
                'cg' => 'binancecoin', 'cmc' => 1839, 'binance' => 'BNBUSDT', 'coinbase' => 'BNB-USD',
                'min' => 10, 'max' => 100000,
                'onchain' => [
                    ['type' => 'chainlink', 'chain' => 'bsc', 'feed' => '0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE', 'decimals' => 8],
                    ['type' => 'univ2', 'chain' => 'bsc', 'router' => '0x10ED43C718714eb63d5aA57B78B54704E256024E',
                     'path' => ['0xbb4CdB9CBd36B01bD1cBaEBF2de08d9173bc095c', '0x55d398326f99059fF775485246999027B3197955'],
                     'dec_in' => 18, 'dec_out' => 18],
                ],
            ],
        ],

        // Stock tokens da Robinhood Chain — GERADO do tokens3.js (RWA.tokens com chain = robinhood), atualizado em 2026-10-04.
        // Chave = símbolo do token (NVDA = Robinhood Token; aNVDA = aStock; ASPCX = Anchored). Nomes são únicos.
        // "ref" = ticker da ação (Stooq/Yahoo); null = sem referência (tickers sintéticos: Anchored e StoxFi).
        // "issuer" e "swap" são só informativos. Opcional por token: 'cg' => 'id-coingecko', 'cmc' => id.
        'tokens' => [
            'NVDA' => ['address' => '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec', 'name' => 'NVIDIA', 'ref' => 'NVDA', 'issuer' => 'robinhood'],
            'TSLA' => ['address' => '0x322f0929c4625ed5bad873c95208d54e1c003b2d', 'name' => 'Tesla', 'ref' => 'TSLA', 'issuer' => 'robinhood'],
            'AAPL' => ['address' => '0xaf3d76f1834a1d425780943c99ea8a608f8a93f9', 'name' => 'Apple', 'ref' => 'AAPL', 'issuer' => 'robinhood'],
            'AMZN' => ['address' => '0x12f190a9f9d7d37a250758b26824b97ce941bf54', 'name' => 'Amazon', 'ref' => 'AMZN', 'issuer' => 'robinhood'],
            'MSFT' => ['address' => '0xe93237c50d904957cf27e7b1133b510c669c2e74', 'name' => 'Microsoft', 'ref' => 'MSFT', 'issuer' => 'robinhood'],
            'SPCX' => ['address' => '0x4a0e65a3eccec6dbe60ae065f2e7bb85fae35eea', 'name' => 'SpaceX', 'ref' => 'SPCX', 'issuer' => 'robinhood'],
            'META' => ['address' => '0xc0d6457c16cc70d6790dd43521c899c87ce02f35', 'name' => 'Meta Platforms', 'ref' => 'META', 'issuer' => 'robinhood'],
            'GOOGL' => ['address' => '0x2e0847e8910a9732eb3fb1bb4b70a580adad4fe3', 'name' => 'Alphabet', 'ref' => 'GOOGL', 'issuer' => 'robinhood'],
            'AMD' => ['address' => '0x86923f96303d656e4aa86d9d42d1e57ad2023fdc', 'name' => 'AMD', 'ref' => 'AMD', 'issuer' => 'robinhood'],
            'PLTR' => ['address' => '0x894e1ec2d74ffe5aef8dc8a9e84686accb964f2a', 'name' => 'Palantir', 'ref' => 'PLTR', 'issuer' => 'robinhood'],
            'NFLX' => ['address' => '0xe0444ef8bf4ed74f74fd73686e2ddf4c1c5591e8', 'name' => 'Netflix', 'ref' => 'NFLX', 'issuer' => 'robinhood'],
            'INTC' => ['address' => '0xc72b96e0e48ecd4dc75e1e45396e26300bc39681', 'name' => 'Intel', 'ref' => 'INTC', 'issuer' => 'robinhood'],
            'GME' => ['address' => '0x1b0e319c6a659f002271b69db8a7df2f911c153e', 'name' => 'GameStop', 'ref' => 'GME', 'issuer' => 'robinhood'],
            'COIN' => ['address' => '0x6330d8c3178a418788df01a47479c0ce7ccf450b', 'name' => 'Coinbase', 'ref' => 'COIN', 'issuer' => 'robinhood'],
            'MSTR' => ['address' => '0xec262a75e413fafd0df80480274532c79d42da09', 'name' => 'Strategy', 'ref' => 'MSTR', 'issuer' => 'robinhood'],
            'AVGO' => ['address' => '0x156e175dd063a8ce274c50654ef40e0032b3fbcf', 'name' => 'Broadcom', 'ref' => 'AVGO', 'issuer' => 'robinhood'],
            'SPY' => ['address' => '0x117cc2133c37b721f49de2a7a74833232b3b4c0c', 'name' => 'SPDR S&P 500 ETF', 'ref' => 'SPY', 'issuer' => 'robinhood'],
            'QQQ' => ['address' => '0xd5f3879160bc7c32ebb4dc785f8a4f505888de68', 'name' => 'Invesco QQQ', 'ref' => 'QQQ', 'issuer' => 'robinhood'],
            'SGOV' => ['address' => '0x92fd66527192e3e61d4ddd13322aa222de86f9b5', 'name' => 'iShares 0-3 Month Treasury', 'ref' => 'SGOV', 'issuer' => 'robinhood'],
            'CRCL' => ['address' => '0xdf0992e440dd0be65bd8439b609d6d4366bf1cb5', 'name' => 'Circle Internet Group', 'ref' => 'CRCL', 'issuer' => 'robinhood', 'swap' => false],
            'MU' => ['address' => '0xff080c8ce2e5feadaca0da81314ae59d232d4afd', 'name' => 'Micron Technology', 'ref' => 'MU', 'issuer' => 'robinhood', 'swap' => false],
            'ABCL' => ['address' => '0x3139d77ace0cbaa5bdfd38bd1f1911a794af0b0e', 'name' => 'AbCellera Biologics Inc.', 'ref' => 'ABCL', 'issuer' => 'robinhood'],
            'ADBE' => ['address' => '0x232b8ed6377be97813853b0ac104c4cda8378d1b', 'name' => 'Adobe Inc.', 'ref' => 'ADBE', 'issuer' => 'robinhood'],
            'AEIS' => ['address' => '0xfaf9cb261b5fcc1f404bb10cd39c5c6c1974e612', 'name' => 'Advanced Energy Industries, Inc.', 'ref' => 'AEIS', 'issuer' => 'robinhood'],
            'AEHR' => ['address' => '0x5f604fba1162193a4388a5dfa56f556f3e133cc2', 'name' => 'Aehr Test Systems', 'ref' => 'AEHR', 'issuer' => 'robinhood'],
            'AVAV' => ['address' => '0xf6290b5e7c26502e2da514c31509849718ea76a5', 'name' => 'AeroVironment, Inc.', 'ref' => 'AVAV', 'issuer' => 'robinhood'],
            'BABA' => ['address' => '0xad25ac6c84d497db898fa1e8387bf6af3532a1c4', 'name' => 'Alibaba', 'ref' => 'BABA', 'issuer' => 'robinhood'],
            'AMBA' => ['address' => '0x99d9d8663545151603863c5acbd6fc3218899009', 'name' => 'Ambarella, Inc.', 'ref' => 'AMBA', 'issuer' => 'robinhood'],
            'AMC' => ['address' => '0x05a3d1cd21d0c88145e82600e62e7e496e0f222b', 'name' => 'AMC Entertainment Holdings, Inc.', 'ref' => 'AMC', 'issuer' => 'robinhood'],
            'AMKR' => ['address' => '0xdd356aa38f40a7b7076755ac854b6fbb1f0d305b', 'name' => 'Amkor Technology, Inc.', 'ref' => 'AMKR', 'issuer' => 'robinhood'],
            'APLD' => ['address' => '0xb8dbf92f9741c9ac1c32115e78581f23509916fd', 'name' => 'Applied Digital', 'ref' => 'APLD', 'issuer' => 'robinhood'],
            'AMAT' => ['address' => '0x36046893810a7e7fce501229d57dc3fc8c8716d0', 'name' => 'Applied Materials', 'ref' => 'AMAT', 'issuer' => 'robinhood'],
            'AAOI' => ['address' => '0x521cf887e6531c6f667b5bc4d896e5d9bfe8eb2e', 'name' => 'Applied Optoelectronics', 'ref' => 'AAOI', 'issuer' => 'robinhood'],
            'APP' => ['address' => '0xa249baf1063af884807c1e1400aef7784836917e', 'name' => 'Applovin Corporation', 'ref' => 'APP', 'issuer' => 'robinhood'],
            'ANET' => ['address' => '0x28babd556b60e53663b8615036479a29c2cdd1bf', 'name' => 'Arista Networks', 'ref' => 'ANET', 'issuer' => 'robinhood'],
            'ASML' => ['address' => '0x47f93d52cbec7c6d2cfc080e154002370a60daea', 'name' => 'ASML Holding NV', 'ref' => 'ASML', 'issuer' => 'robinhood'],
            'ALAB' => ['address' => '0x748c32c3ca24edf31ea597db1f3d330a7a6da3dc', 'name' => 'Astera Labs, Inc.', 'ref' => 'ALAB', 'issuer' => 'robinhood'],
            'ASTS' => ['address' => '0x1af6446f07eb1d97c546afc8c9544cbdf3ad5137', 'name' => 'AST SpaceMobile', 'ref' => 'ASTS', 'issuer' => 'robinhood'],
            'TEAM' => ['address' => '0x5b97476b922f3305131b8f0b9d333172e87f4aae', 'name' => 'Atlassian Corporation', 'ref' => 'TEAM', 'issuer' => 'robinhood'],
            'AUR' => ['address' => '0x373c06c4f7bde527d7dae4ba169e42b55e393ced', 'name' => 'Aurora Innovation, Inc.', 'ref' => 'AUR', 'issuer' => 'robinhood'],
            'AXON' => ['address' => '0xc27dbd474af5181c5a8777903690d8d262d12648', 'name' => 'Axon Enterprise, Inc.', 'ref' => 'AXON', 'issuer' => 'robinhood'],
            'AXTI' => ['address' => '0x141eea040c2250eec0314e336975e81f85f6585e', 'name' => 'AXT Inc', 'ref' => 'AXTI', 'issuer' => 'robinhood'],
            'BB' => ['address' => '0x48e39e56acdba37b09020c0b734a613c9a2f100a', 'name' => 'BlackBerry Limited', 'ref' => 'BB', 'issuer' => 'robinhood'],
            'BE' => ['address' => '0x822cc93ffd030293e9842c30bbd678f530701867', 'name' => 'Bloom Energy', 'ref' => 'BE', 'issuer' => 'robinhood'],
            'BA' => ['address' => '0x4d21483a44bf67a86b77e3da301411880797d452', 'name' => 'Boeing', 'ref' => 'BA', 'issuer' => 'robinhood'],
            'CCL' => ['address' => '0x9651342cea770ae9a2969ba2a52611523146aef9', 'name' => 'Carnival Corporation', 'ref' => 'CCL', 'issuer' => 'robinhood'],
            'CVNA' => ['address' => '0xa4f319104089fe321dc8093c6e707d4fe190a988', 'name' => 'Carvana Co.', 'ref' => 'CVNA', 'issuer' => 'robinhood'],
            'CLS' => ['address' => '0xbf449977089c718c004a66c554b26b94ef3ad4de', 'name' => 'Celestica, Inc.', 'ref' => 'CLS', 'issuer' => 'robinhood'],
            'CELH' => ['address' => '0x8cf07c5a878945185d327aaa6e33faa95f95e7bf', 'name' => 'Celsius', 'ref' => 'CELH', 'issuer' => 'robinhood'],
            'CBRS' => ['address' => '0x5c90450bbb4273d7b2f17cf6917aeb237a569679', 'name' => 'Cerebras Systems', 'ref' => 'CBRS', 'issuer' => 'robinhood'],
            'CIEN' => ['address' => '0x44f6d488021f8233b9416294d1fe9b1fee28382d', 'name' => 'Ciena Corporation', 'ref' => 'CIEN', 'issuer' => 'robinhood'],
            'CSCO' => ['address' => '0xf543967eebb6f1917992ef0e68de63ab07a5a0da', 'name' => 'Cisco Systems, Inc.', 'ref' => 'CSCO', 'issuer' => 'robinhood'],
            'CLSK' => ['address' => '0xcbb95bbf36099d34da091dc6fa6f49efa257cee3', 'name' => 'CleanSpark', 'ref' => 'CLSK', 'issuer' => 'robinhood'],
            'NET' => ['address' => '0x116f00968269b7bfbad4109ce591d6e74c0601d4', 'name' => 'Cloudflare, Inc.', 'ref' => 'NET', 'issuer' => 'robinhood'],
            'CLOV' => ['address' => '0x62200915e7deab1ec7f79fb246dadbb80eacddd0', 'name' => 'Clover Health Investments, Corp.', 'ref' => 'CLOV', 'issuer' => 'robinhood'],
            'CTSH' => ['address' => '0x63d5a3b6939a33f1e75d8bcd85759858239600db', 'name' => 'Cognizant Technology Solutions Corporation Class A', 'ref' => 'CTSH', 'issuer' => 'robinhood'],
            'COHR' => ['address' => '0x92f9f459f1a9a5ad266b182be7bffd1c6c666894', 'name' => 'Coherent Corp.', 'ref' => 'COHR', 'issuer' => 'robinhood'],
            'FIX' => ['address' => '0x93dbb1d2dc5d63f4abacff30485273f538df68ac', 'name' => 'Comfort Systems USA, Inc.', 'ref' => 'FIX', 'issuer' => 'robinhood'],
            'CEG' => ['address' => '0xae517a2903e68bd929dfd15be875f8369d53e94a', 'name' => 'Constellation Energy Corporation', 'ref' => 'CEG', 'issuer' => 'robinhood'],
            'CRWV' => ['address' => '0x5f10a1c971b69e47e059e1dc91901b59b3fb49c3', 'name' => 'CoreWeave', 'ref' => 'CRWV', 'issuer' => 'robinhood'],
            'GLW' => ['address' => '0x7c04e6a3368f2a1de3874f0e80d2e0a1a9915da6', 'name' => 'Corning', 'ref' => 'GLW', 'issuer' => 'robinhood'],
            'COST' => ['address' => '0x4ea005168d7f09a7a0ba9d1def21a479950e44c2', 'name' => 'Costco', 'ref' => 'COST', 'issuer' => 'robinhood'],
            'CRDO' => ['address' => '0x4d67253bc223e6b0e104f1084c1fb2b669ddc41b', 'name' => 'Credo Technology Group Holding Ltd Ordinary Shares', 'ref' => 'CRDO', 'issuer' => 'robinhood'],
            'DDOG' => ['address' => '0x27c99fbde9d0d2aa4f4bfb4943f237843ddf6958', 'name' => 'Datadog', 'ref' => 'DDOG', 'issuer' => 'robinhood'],
            'DELL' => ['address' => '0x941ae714ec6d8130c7b75d67160ca08f1e7d11dd', 'name' => 'Dell', 'ref' => 'DELL', 'issuer' => 'robinhood'],
            'DOCN' => ['address' => '0xc02f12b9fe9e707079ec0d546f3050d3f6c1f8bd', 'name' => 'DigitalOcean Holdings, Inc.', 'ref' => 'DOCN', 'issuer' => 'robinhood'],
            'QBTS' => ['address' => '0xc583c60aef9dc401da72cec1b404743a93cea1cc', 'name' => 'D-Wave Quantum', 'ref' => 'QBTS', 'issuer' => 'robinhood'],
            'SATS' => ['address' => '0x95052ddcd5dc25641657424a8cf04834997e1730', 'name' => 'EchoStar', 'ref' => 'SATS', 'issuer' => 'robinhood'],
            'ELF' => ['address' => '0x39ec44bee4f6a116c6f9b8de566848a985c53c60', 'name' => 'e.l.f. Beauty', 'ref' => 'ELF', 'issuer' => 'robinhood'],
            'LLY' => ['address' => '0x8005d266423c7ea827372c9c864491e5786600ea', 'name' => 'Eli Lilly', 'ref' => 'LLY', 'issuer' => 'robinhood'],
            'P' => ['address' => '0x1cdad396db64bda184d5182a97dd9b3c62100b7d', 'name' => 'Everpure', 'ref' => 'P', 'issuer' => 'robinhood'],
            'XOM' => ['address' => '0xf9b46d3d1b22199d4d1025a9cedb540a33f1a2d5', 'name' => 'Exxon Holdings Corporation', 'ref' => 'XOM', 'issuer' => 'robinhood'],
            'FICO' => ['address' => '0xa48f22a46c0f1c46ca7d111cb6c137c271987180', 'name' => 'Fair Isaac Corporation', 'ref' => 'FICO', 'issuer' => 'robinhood'],
            'FIG' => ['address' => '0x41f4267525a8aff329540ef24fd83d9044758b33', 'name' => 'Figma, Inc.', 'ref' => 'FIG', 'issuer' => 'robinhood'],
            'FLY' => ['address' => '0x03bc731ffb162cdd7b98d3c6542bfc291126075d', 'name' => 'Firefly Aerospace Inc.', 'ref' => 'FLY', 'issuer' => 'robinhood'],
            'FISV' => ['address' => '0x9ece29a4a2397c0a35fb5fa8ee2b9509130a98cc', 'name' => 'Fiserv, Inc.', 'ref' => 'FISV', 'issuer' => 'robinhood'],
            'FLNC' => ['address' => '0x282e87451e10fa6679bc7d76c69be44cd3fc777c', 'name' => 'Fluence Energy', 'ref' => 'FLNC', 'issuer' => 'robinhood'],
            'F' => ['address' => '0x25c288e6d899b9bc30160965ad9644c67e73be0c', 'name' => 'Ford Motor', 'ref' => 'F', 'issuer' => 'robinhood'],
            'FTNT' => ['address' => '0x3fb8976980d486084b2eb4a404bd12e72823958f', 'name' => 'Fortinet, Inc.', 'ref' => 'FTNT', 'issuer' => 'robinhood'],
            'FUTU' => ['address' => '0xeb30663bdff0622ef4e4e5cbb4e975f19f33f51d', 'name' => 'Futu Holdings', 'ref' => 'FUTU', 'issuer' => 'robinhood'],
            'GLXY' => ['address' => '0x2d427692e928fa156ec22acfabafa0447c5805b7', 'name' => 'Galaxy Digital Inc.', 'ref' => 'GLXY', 'issuer' => 'robinhood'],
            'GE' => ['address' => '0x63b814ddbd6bf339f25fed8c36158a008d5b373e', 'name' => 'GE Aerospace', 'ref' => 'GE', 'issuer' => 'robinhood'],
            'GEV' => ['address' => '0x94b8aae43a1ccc08aa64b7d1f29b4d920af4a0c9', 'name' => 'GE Vernova Inc.', 'ref' => 'GEV', 'issuer' => 'robinhood'],
            'HPE' => ['address' => '0x59dd09d4900c2e4b5f75b7c0d4e6796fcc234cb1', 'name' => 'Hewlett Packard Enterprise Company', 'ref' => 'HPE', 'issuer' => 'robinhood'],
            'HIMS' => ['address' => '0xccee82fe024c36fa15e1005ede3e9e4787e23d09', 'name' => 'Hims & Hers Health, Inc.', 'ref' => 'HIMS', 'issuer' => 'robinhood'],
            'HWM' => ['address' => '0xaea445c5f3db1a462998ccc422a875a361ee5d99', 'name' => 'Howmet Aerospace Inc.', 'ref' => 'HWM', 'issuer' => 'robinhood'],
            'HII' => ['address' => '0xeb61c0ed490a367d4e3631ccf8a74b3bfc7e775d', 'name' => 'Huntington Ingalls Industries, Inc.', 'ref' => 'HII', 'issuer' => 'robinhood'],
            'IBRX' => ['address' => '0x7c148f74ac7445d1f28366b7fcdc6792a9fcd0cf', 'name' => 'ImmunityBio, Inc.', 'ref' => 'IBRX', 'issuer' => 'robinhood'],
            'INFQ' => ['address' => '0xb853bc83a753342a4f8320ea680b4b1e84118d21', 'name' => 'Infleqtion, Inc.', 'ref' => 'INFQ', 'issuer' => 'robinhood'],
            'INOD' => ['address' => '0xf1953dab6fad537488d5a022361ffaa8b4c95ec6', 'name' => 'Innodata', 'ref' => 'INOD', 'issuer' => 'robinhood'],
            'IBM' => ['address' => '0x980dcf6766fa79f5cf0c4aadb3ab477ff15a9619', 'name' => 'International Business Machines Corporation', 'ref' => 'IBM', 'issuer' => 'robinhood'],
            'LUNR' => ['address' => '0xa5d4968421ba94814be3b136b15cf422101ac1a3', 'name' => 'Intuitive Machines', 'ref' => 'LUNR', 'issuer' => 'robinhood'],
            'INTU' => ['address' => '0x56d23bee5f41a7120170b0c603dae30128e460e9', 'name' => 'Intuit', 'ref' => 'INTU', 'issuer' => 'robinhood'],
            'SPMO' => ['address' => '0xad622320e520de39e72d41ef07438c3fd3354875', 'name' => 'Invesco S&P 500 Momentum ETF', 'ref' => 'SPMO', 'issuer' => 'robinhood'],
            'IONQ' => ['address' => '0x558378e000d634a36593e338ebacdd6207640efe', 'name' => 'IonQ', 'ref' => 'IONQ', 'issuer' => 'robinhood'],
            'IREN' => ['address' => '0xf0ab0c93be6f41369d302e55db1a96b3c430212d', 'name' => 'IREN Limited', 'ref' => 'IREN', 'issuer' => 'robinhood'],
            'SHY' => ['address' => '0xbe274710bf3d9567e1b290ef6a5f9f90ca016fd8', 'name' => 'iShares 1-3 Year Treasury Bond ETF', 'ref' => 'SHY', 'issuer' => 'robinhood'],
            'INDA' => ['address' => '0xacef2e09adb47ad6abebad9ff06689e60615c2b6', 'name' => 'iShares MSCI India ETF', 'ref' => 'INDA', 'issuer' => 'robinhood'],
            'EWY' => ['address' => '0x7f0abef0c07280f82c6a08ead09ded6bae2c13fc', 'name' => 'iShares MSCI South Korea fund', 'ref' => 'EWY', 'issuer' => 'robinhood'],
            'EWT' => ['address' => '0x1c690498150252222c275a5ced69d3a6b1f52d5e', 'name' => 'iShares MSCI Taiwan ETF', 'ref' => 'EWT', 'issuer' => 'robinhood'],
            'SOXX' => ['address' => '0x75742c18bc1f1c5c5f448f4c9d9c6f66dafaaa38', 'name' => 'iShares Semiconductor ETF', 'ref' => 'SOXX', 'issuer' => 'robinhood'],
            'SLV' => ['address' => '0x411efb0e7f985935daec3d4c3ebaea0d0ad7d89f', 'name' => 'iShares Silver Trust', 'ref' => 'SLV', 'issuer' => 'robinhood'],
            'JBL' => ['address' => '0xeaf2512dfc1beac608f8794b3793cd4e02894aa6', 'name' => 'Jabil Inc.', 'ref' => 'JBL', 'issuer' => 'robinhood'],
            'JOBY' => ['address' => '0xb334c5ce741b80b5b671f47f5c269cb193fe8e24', 'name' => 'Joby Aviation, Inc.', 'ref' => 'JOBY', 'issuer' => 'robinhood'],
            'JNJ' => ['address' => '0x03dfbbe0ac4e7bcdafd08ed41a400326b77d8c80', 'name' => 'Johnson & Johnson', 'ref' => 'JNJ', 'issuer' => 'robinhood'],
            'KLAC' => ['address' => '0x96b933c74ecb4a0926b9210cef7b743ef46be2e9', 'name' => 'KLA Corporation', 'ref' => 'KLAC', 'issuer' => 'robinhood'],
            'KSS' => ['address' => '0x12e3c047bf9aecaf9ddc98c05c31bfd1dd043993', 'name' => 'Kohl\'s Corporation', 'ref' => 'KSS', 'issuer' => 'robinhood'],
            'KTOS' => ['address' => '0x7fd06a4d81ccfa3f351394e144d5191874c31313', 'name' => 'Kratos Defense & Security Solutions, Inc.', 'ref' => 'KTOS', 'issuer' => 'robinhood'],
            'LHX' => ['address' => '0x48d60243c66437c6ac3c2495be94747aed5dfe25', 'name' => 'L3Harris Technologies, Inc.', 'ref' => 'LHX', 'issuer' => 'robinhood'],
            'LRCX' => ['address' => '0x57b0030166db0c31690d1a5aa167e2e26e2c29a4', 'name' => 'Lam Research Corporation', 'ref' => 'LRCX', 'issuer' => 'robinhood'],
            'LMT' => ['address' => '0x329fcaceb9ad6f9580dd5f643fed0646900d043c', 'name' => 'Lockheed Martin Corp.', 'ref' => 'LMT', 'issuer' => 'robinhood'],
            'LULU' => ['address' => '0x4e62068525ab11fe768e29dfd00ef909b9803016', 'name' => 'Lululemon', 'ref' => 'LULU', 'issuer' => 'robinhood'],
            'LITE' => ['address' => '0x8ef20885f94e3d9bc7eb3080279188bd5ed7c08c', 'name' => 'Lumentum', 'ref' => 'LITE', 'issuer' => 'robinhood'],
            'MTSI' => ['address' => '0xc93f4d80e268ab922e871bd169156c3cc41894e6', 'name' => 'MACOM Technology Solutions Holdings, Inc.', 'ref' => 'MTSI', 'issuer' => 'robinhood'],
            'MRVL' => ['address' => '0x62fd0668e10d8b72339be2dcf7643001688ff13b', 'name' => 'Marvell Technology', 'ref' => 'MRVL', 'issuer' => 'robinhood'],
            'MXL' => ['address' => '0x48961813349333209994750ffa89b3c5c22ec969', 'name' => 'MaxLinear', 'ref' => 'MXL', 'issuer' => 'robinhood'],
            'MRNA' => ['address' => '0x43b07d15ce533bec5476d70c22a78a1b2b662155', 'name' => 'Moderna, Inc.', 'ref' => 'MRNA', 'issuer' => 'robinhood'],
            'MOD' => ['address' => '0xc6cbad1016b38b797610c25e1dc7d95988b1f362', 'name' => 'Modine Manufacturing Co', 'ref' => 'MOD', 'issuer' => 'robinhood'],
            'MDB' => ['address' => '0xddf2266b79abf0b48898959b0ed6e6adf512be74', 'name' => 'MongoDB', 'ref' => 'MDB', 'issuer' => 'robinhood'],
            'MPWR' => ['address' => '0x52d50d0280ad1054b43f052bd70a49a212a1b128', 'name' => 'Monolithic Power Systems, Inc.', 'ref' => 'MPWR', 'issuer' => 'robinhood'],
            'NNE' => ['address' => '0xbef75684c43c4ea7bd18dd532a2244674ee8b926', 'name' => 'Nano Nuclear Energy', 'ref' => 'NNE', 'issuer' => 'robinhood'],
            'NAVN' => ['address' => '0xf7181b63fdb858558a74ba96bc42732684cd7965', 'name' => 'Navan, Inc.', 'ref' => 'NAVN', 'issuer' => 'robinhood'],
            'NVTS' => ['address' => '0xbe6702d7b70315376dc48a3293f24f0982f86386', 'name' => 'Navitas Semiconductor', 'ref' => 'NVTS', 'issuer' => 'robinhood'],
            'NBIS' => ['address' => '0x9d9c6684f596f66a64c030b93a886d51fd4d7931', 'name' => 'Nebius Group', 'ref' => 'NBIS', 'issuer' => 'robinhood'],
            'NU' => ['address' => '0x408c14038a04f7bd235329e26d2bf569ee20e250', 'name' => 'Nu', 'ref' => 'NU', 'issuer' => 'robinhood'],
            'SMR' => ['address' => '0x1eebee7f74517e0279dfb09d25b0407beec3fdd6', 'name' => 'NuScale Power Corporation', 'ref' => 'SMR', 'issuer' => 'robinhood'],
            'OKLO' => ['address' => '0x8b2f88497f15a18e9d4ffa1a8ffb8538399ae774', 'name' => 'Oklo Inc.', 'ref' => 'OKLO', 'issuer' => 'robinhood'],
            'ON' => ['address' => '0xbbd09f72b025360fee5c928053dca6248d35be54', 'name' => 'ON Semiconductor Corporation', 'ref' => 'ON', 'issuer' => 'robinhood'],
            'ONTO' => ['address' => '0x8ff63eaeee3fe54ba450c4f5538064ec5a893aef', 'name' => 'Onto Innovation Inc.', 'ref' => 'ONTO', 'issuer' => 'robinhood'],
            'ORCL' => ['address' => '0xb0992820e760d836549ba69bc7598b4af75dee03', 'name' => 'Oracle', 'ref' => 'ORCL', 'issuer' => 'robinhood'],
            'OUST' => ['address' => '0x40e7a279850e443f582059ae5dc1c3b6563e6395', 'name' => 'Ouster, Inc.', 'ref' => 'OUST', 'issuer' => 'robinhood'],
            'PANW' => ['address' => '0xb039597ed45cba7b6e2fb9e8be51802969cee5be', 'name' => 'Palo Alto Networks, Inc.', 'ref' => 'PANW', 'issuer' => 'robinhood'],
            'PENG' => ['address' => '0x9b23573b156b52565012f5ce02cdf60afbaa70be', 'name' => 'Penguin Solutions', 'ref' => 'PENG', 'issuer' => 'robinhood'],
            'PR' => ['address' => '0x4189f0c66ebbb0bfef1c31f763131361ef32f77c', 'name' => 'Permian Resources', 'ref' => 'PR', 'issuer' => 'robinhood'],
            'PFE' => ['address' => '0x7066a64c24e4206cd62e83bf198c1e7eb361f51e', 'name' => 'Pfizer Inc.', 'ref' => 'PFE', 'issuer' => 'robinhood'],
            'PL' => ['address' => '0xaa4d64474c172010ab57719cb9951e6142a100d3', 'name' => 'Planet Labs PBC', 'ref' => 'PL', 'issuer' => 'robinhood'],
            'POET' => ['address' => '0xcf6b2d875361be807eafa57458c80f28521f9333', 'name' => 'POET Technologies', 'ref' => 'POET', 'issuer' => 'robinhood'],
            'POWL' => ['address' => '0x237c16d66590f67b886d978acd362eaead8b18c7', 'name' => 'Powell Industries, Inc.', 'ref' => 'POWL', 'issuer' => 'robinhood'],
            'QCOM' => ['address' => '0x0f17206447090e464c277571124dd2688e48aea9', 'name' => 'Qualcomm', 'ref' => 'QCOM', 'issuer' => 'robinhood'],
            'PWR' => ['address' => '0x9ab02ead789b6903c3c44d0ed32f9c707cdf12fd', 'name' => 'Quanta Services, Inc.', 'ref' => 'PWR', 'issuer' => 'robinhood'],
            'QUBT' => ['address' => '0x59818904ab4ce163b3ce4ffb64f2d6ca02c434b4', 'name' => 'Quantum Computing', 'ref' => 'QUBT', 'issuer' => 'robinhood'],
            'RCAT' => ['address' => '0xfde6b5d9bb419b10c23268c74e369abff39c0460', 'name' => 'Red Cat Holdings, Inc.', 'ref' => 'RCAT', 'issuer' => 'robinhood'],
            'RDDT' => ['address' => '0x05b37fb53a299a1b874a619e1c4c404d52c36f4c', 'name' => 'Reddit', 'ref' => 'RDDT', 'issuer' => 'robinhood'],
            'RDW' => ['address' => '0x92ef19e82bd8ff36661de838d5eae7e5cef0effe', 'name' => 'Redwire', 'ref' => 'RDW', 'issuer' => 'robinhood'],
            'RGTI' => ['address' => '0x284358abc07f9359f19f4b5b4ac91901be2597ba', 'name' => 'Rigetti Computing', 'ref' => 'RGTI', 'issuer' => 'robinhood'],
            'RIVN' => ['address' => '0xb1bf26c1d20ff267a4f93550d1e0d06ac40a114b', 'name' => 'Rivian Automotive', 'ref' => 'RIVN', 'issuer' => 'robinhood'],
            'RBLX' => ['address' => '0xf0c4bf4c582cb3836e98394b1d4e7b7281101be8', 'name' => 'Roblox', 'ref' => 'RBLX', 'issuer' => 'robinhood'],
            'RKLB' => ['address' => '0x3b14c39e89d60d627b42a1a4ca45b5bb45fc12e2', 'name' => 'Rocket Lab Corporation', 'ref' => 'RKLB', 'issuer' => 'robinhood'],
            'CRM' => ['address' => '0xd95b44124e475743a7589e68f3d74008a5536d44', 'name' => 'Salesforce, Inc.', 'ref' => 'CRM', 'issuer' => 'robinhood'],
            'SNDK' => ['address' => '0xb90a19ff0af67f7779aff50a882a9cff42446400', 'name' => 'Sandisk Corporation', 'ref' => 'SNDK', 'issuer' => 'robinhood'],
            'SCHD' => ['address' => '0xd63abb2c13d7a8421a8017a712802053568e3c1d', 'name' => 'Schwab US Dividend Equity ETF', 'ref' => 'SCHD', 'issuer' => 'robinhood'],
            'SLS' => ['address' => '0x285b231728c7e4333799183df1094d775246a535', 'name' => 'SELLAS Life Sciences Group, Inc.', 'ref' => 'SLS', 'issuer' => 'robinhood'],
            'NOW' => ['address' => '0x0c3260af4b8f13a69c4c2dfb84fd667890cdfa14', 'name' => 'ServiceNow', 'ref' => 'NOW', 'issuer' => 'robinhood'],
            'SHOP' => ['address' => '0xf53f66751b1eff985311b693531e3290f600c410', 'name' => 'Shopify', 'ref' => 'SHOP', 'issuer' => 'robinhood'],
            'SIMO' => ['address' => '0x77e655e37f4d913fb9540e0d541d824171a60e81', 'name' => 'Silicon Motion Technology Corporation ADS', 'ref' => 'SIMO', 'issuer' => 'robinhood'],
            'SKYHY' => ['address' => '0x84cab63bc87912e71ad199ff14a0ba45de68fef8', 'name' => 'SK Hynix', 'ref' => 'SKYHY', 'issuer' => 'robinhood'],
            'SNAP' => ['address' => '0xf6589f11bc40b669e584073f428b05562f568733', 'name' => 'Snap Inc.', 'ref' => 'SNAP', 'issuer' => 'robinhood'],
            'SNOW' => ['address' => '0xba0cab75495255d0cb58e22b648bfed4ecd1f47e', 'name' => 'Snowflake Inc.', 'ref' => 'SNOW', 'issuer' => 'robinhood'],
            'SOFI' => ['address' => '0x98e75885157c80992a8d41b696d8c9c6fb30a926', 'name' => 'SoFi Technologies', 'ref' => 'SOFI', 'issuer' => 'robinhood'],
            'SOUN' => ['address' => '0x6e3dfd9f7e1649baa14d25cac18c94d62db10a54', 'name' => 'SoundHound AI, Inc', 'ref' => 'SOUN', 'issuer' => 'robinhood'],
            'GLD' => ['address' => '0xc9a981fee1f9dec688bb123ccdecc63d0debfc4e', 'name' => 'SPDR Gold Shares', 'ref' => 'GLD', 'issuer' => 'robinhood'],
            'XLK' => ['address' => '0x15cd20759ce7f3285c29a319de2d1a2e098c6f43', 'name' => 'State Street Technology Select Sector SPDR ETF', 'ref' => 'XLK', 'issuer' => 'robinhood'],
            'RUN' => ['address' => '0x756bc80af765c82da966a788858d65adf14f3793', 'name' => 'Sunrun Inc.', 'ref' => 'RUN', 'issuer' => 'robinhood'],
            'SMCI' => ['address' => '0xc01aa1fecec0605b13bc84874ff7256c0f5f562a', 'name' => 'Super Micro Computer', 'ref' => 'SMCI', 'issuer' => 'robinhood'],
            'TE' => ['address' => '0xb1969f6604ca1ae7a2cd3f1827876e914594ca2d', 'name' => 'T1 Energy Inc.', 'ref' => 'TE', 'issuer' => 'robinhood'],
            'TSM' => ['address' => '0x58ffe4a942d3885baa22d7520691f611ef09e7aa', 'name' => 'Taiwan Semiconductor Manufacturing', 'ref' => 'TSM', 'issuer' => 'robinhood'],
            'TTWO' => ['address' => '0x5e81213613b6b86eab4c6c50d718d34359459786', 'name' => 'Take-Two Interactive Software', 'ref' => 'TTWO', 'issuer' => 'robinhood'],
            'TEM' => ['address' => '0xb1cc0ec7db69cf43539119814df40071b9d61793', 'name' => 'Tempus AI, Inc.', 'ref' => 'TEM', 'issuer' => 'robinhood'],
            'TER' => ['address' => '0x2778c5024d5ca2cdb0f8ead671ffc69963adcd9c', 'name' => 'Teradyne, Inc.', 'ref' => 'TER', 'issuer' => 'robinhood'],
            'WULF' => ['address' => '0x348be1a8663f15edde5cdf8a96bb69078f7ab6fd', 'name' => 'TeraWulf Inc.', 'ref' => 'WULF', 'issuer' => 'robinhood'],
            'TTD' => ['address' => '0x0b5fb4031cae9163db10b169ee72685f0edc8545', 'name' => 'The Trade Desk, Inc.', 'ref' => 'TTD', 'issuer' => 'robinhood'],
            'TSEM' => ['address' => '0x89776d4cd68193597a2fc132cfac1fde36ccea8a', 'name' => 'Tower Semiconductor', 'ref' => 'TSEM', 'issuer' => 'robinhood'],
            'DJT' => ['address' => '0x1d11f0496982706c5e14a514d4e79f2e6bde4516', 'name' => 'Trump Media & Technology Group Corp.', 'ref' => 'DJT', 'issuer' => 'robinhood'],
            'PATH' => ['address' => '0xfb2664f07b6aadd29ea7a59d8859b1aeb8645cda', 'name' => 'UiPath, Inc.', 'ref' => 'PATH', 'issuer' => 'robinhood'],
            'UNH' => ['address' => '0xcf364ea52787e289de6f32077834056e3e70d6a8', 'name' => 'UnitedHealth Group Incorporated', 'ref' => 'UNH', 'issuer' => 'robinhood'],
            'UMC' => ['address' => '0x0e6e67ba88e7b5d9b67636a215c76779b948de79', 'name' => 'United Microelectronics', 'ref' => 'UMC', 'issuer' => 'robinhood'],
            'USO' => ['address' => '0xa30fa36db767ad9ed3f7a60fc79526fb4d56d344', 'name' => 'United States Oil Fund', 'ref' => 'USO', 'issuer' => 'robinhood'],
            'UPS' => ['address' => '0xf23250dac154d05bb671cb0d0ebef3c635c79ce2', 'name' => 'UPS', 'ref' => 'UPS', 'issuer' => 'robinhood'],
            'USAR' => ['address' => '0xd917b029c761d264c6a312bbbcda868658ef86a6', 'name' => 'USA Rare Earth', 'ref' => 'USAR', 'issuer' => 'robinhood'],
            'SMH' => ['address' => '0x072f979c2cac8e1391b0162a87fee094bf8744a0', 'name' => 'VanEck Semiconductor ETF', 'ref' => 'SMH', 'issuer' => 'robinhood'],
            'VTI' => ['address' => '0x0594134df3f171a354d9c85ebd65b7a6148f6d09', 'name' => 'Vanguard Morningstar Total Stock Market ETF', 'ref' => 'VTI', 'issuer' => 'robinhood'],
            'VRT' => ['address' => '0xfa78c12e6488814a0262e4e802749a4a737d5fb7', 'name' => 'Vertiv Holdings Co', 'ref' => 'VRT', 'issuer' => 'robinhood'],
            'VSAT' => ['address' => '0x26dcbfb34fc83cabd6990f449674efdc6097ff85', 'name' => 'ViaSat, Inc.', 'ref' => 'VSAT', 'issuer' => 'robinhood'],
            'VICR' => ['address' => '0x6006ed4b2f94110851ff7509d97d034f0eed9226', 'name' => 'Vicor Corporation', 'ref' => 'VICR', 'issuer' => 'robinhood'],
            'VST' => ['address' => '0x561e2a49212b7ccf47f2744ccb83e200722fadbc', 'name' => 'Vistra Corp.', 'ref' => 'VST', 'issuer' => 'robinhood'],
            'BULL' => ['address' => '0xcef9027c7d6985b85f0ba431125073529a947a68', 'name' => 'Webull Corporation', 'ref' => 'BULL', 'issuer' => 'robinhood'],
            'WDC' => ['address' => '0xf52597345a8edf418bc4071b4a35112472277d3e', 'name' => 'Western Digital Corporation', 'ref' => 'WDC', 'issuer' => 'robinhood'],
            'WYFI' => ['address' => '0x9e7abd3c9139d14e4c86dce0e455aab7a0c2fb3e', 'name' => 'WhiteFiber, Inc.', 'ref' => 'WYFI', 'issuer' => 'robinhood'],
            'WDAY' => ['address' => '0x82da4646242e1d962e96e932269dc644c94a9caa', 'name' => 'Workday', 'ref' => 'WDAY', 'issuer' => 'robinhood'],
            'XNDU' => ['address' => '0xa8eb3bccbf2017ee7cbfb652eb51cf2e1b153289', 'name' => 'Xanadu Quantum', 'ref' => 'XNDU', 'issuer' => 'robinhood'],
            'ZM' => ['address' => '0x44c4f142009036cf477ed2d09932051843137cf1', 'name' => 'Zoom', 'ref' => 'ZM', 'issuer' => 'robinhood'],
            'ZS' => ['address' => '0x7dc013eb55e436f30d7ed1afe4e36d6e45e3c3f7', 'name' => 'Zscaler', 'ref' => 'ZS', 'issuer' => 'robinhood'],
            'aFLWS' => ['address' => '0x3a013978cbd3ed7b270c92009e6a6d1be8e6ac25', 'name' => '1-800-Flowers.Com Inc', 'ref' => 'FLWS', 'issuer' => 'astock'],
            'aAMD' => ['address' => '0xbdf82c0dafcf73834d10639c0f0bf14b84808c43', 'name' => 'AMD', 'ref' => 'AMD', 'issuer' => 'astock'],
            'aGOOGL' => ['address' => '0xbde676cdf5564ef64ccd8555aa9b56867d8d1ad5', 'name' => 'Alphabet', 'ref' => 'GOOGL', 'issuer' => 'astock'],
            'aAMZN' => ['address' => '0x06f272082339a90e81e1dcb8ab892fd1a8c5e4c0', 'name' => 'Amazon', 'ref' => 'AMZN', 'issuer' => 'astock'],
            'aAAPL' => ['address' => '0x17683e492d0c8910f7c0157d04af31cb7a23ad71', 'name' => 'Apple', 'ref' => 'AAPL', 'issuer' => 'astock'],
            'aANET' => ['address' => '0xb8e03ad48dddc2e415715f6dbefb51839e756c25', 'name' => 'Arista Networks', 'ref' => 'ANET', 'issuer' => 'astock'],
            'aARKQ' => ['address' => '0x4ebaf539fb82f35d09f24c709b4c7b9a56777c03', 'name' => 'ARK Autonomous Technology', 'ref' => 'ARKQ', 'issuer' => 'astock'],
            'aARM' => ['address' => '0x37bb22af99a6c2b23cfc2ea0ccb7151752a0fd5a', 'name' => 'Arm Holdings', 'ref' => 'ARM', 'issuer' => 'astock'],
            'aASML' => ['address' => '0xfae6ba6d36a6388c5a944a9366e55b6597e4f8af', 'name' => 'ASML', 'ref' => 'ASML', 'issuer' => 'astock'],
            'aBETR' => ['address' => '0xd70b950fd70e96933ebd991005fe6f37aef1354f', 'name' => 'Better Home & Finance Holding Co', 'ref' => 'BETR', 'issuer' => 'astock'],
            'aAVGO' => ['address' => '0x4dfbcd033662bc41de8996886e751613c2b8e8e5', 'name' => 'Broadcom', 'ref' => 'AVGO', 'issuer' => 'astock'],
            'aAI' => ['address' => '0x59a036fc042b5b15cb36a4e1fe1bccfcf18f8d63', 'name' => 'C3.ai Inc', 'ref' => 'AI', 'issuer' => 'astock'],
            'aCCJ' => ['address' => '0xdaba319970c3502e152088e45e5a803e78cf51d8', 'name' => 'Cameco', 'ref' => 'CCJ', 'issuer' => 'astock'],
            'aCD' => ['address' => '0xa69b48373f8a34a6a53dbe188db3a664a4e6a7fc', 'name' => 'Chaince Digital Holdings Inc', 'ref' => 'CD', 'issuer' => 'astock'],
            'aCIEN' => ['address' => '0xd90007e68aa0557e3e9fbf17140d00611dc793ec', 'name' => 'Ciena', 'ref' => 'CIEN', 'issuer' => 'astock'],
            'aCRCL' => ['address' => '0x72e4f625b68f8d7a08dfb5a88065d6bb90052098', 'name' => 'Circle Internet Group', 'ref' => 'CRCL', 'issuer' => 'astock'],
            'aCSCO' => ['address' => '0x991c1f370adbab08e1f7978b01cb1dc022b902bb', 'name' => 'Cisco', 'ref' => 'CSCO', 'issuer' => 'astock'],
            'aCOIN' => ['address' => '0xd8c1dae1c55b2fa349f78ce34553e075aad6b8a2', 'name' => 'Coinbase', 'ref' => 'COIN', 'issuer' => 'astock'],
            'aMRNX' => ['address' => '0x69825e4cf138fe7441a75af72da1ae8f9e720434', 'name' => 'Defiance Daily Target 2X Long MRNA ETF', 'ref' => 'MRNX', 'issuer' => 'astock'],
            'aQTUM' => ['address' => '0x472a83495b50ce62b124cabfef7a7c0db067c1e7', 'name' => 'Defiance Quantum', 'ref' => 'QTUM', 'issuer' => 'astock'],
            'aDELL' => ['address' => '0x87db2ceac8b2321443d0bfef67340096867c91ba', 'name' => 'Dell Technologies', 'ref' => 'DELL', 'issuer' => 'astock'],
            'aSOXL' => ['address' => '0x6910acdc21a86dad4fde233764fdac4f4ce187e8', 'name' => 'Direxion Daily Semiconductor Bull 3x', 'ref' => 'SOXL', 'issuer' => 'astock'],
            'aQBTS' => ['address' => '0xdfa678fa8d208ed3125e84a184fb39f2a22817a4', 'name' => 'D-Wave Quantum', 'ref' => 'QBTS', 'issuer' => 'astock'],
            'aETN' => ['address' => '0x678ed8ccc3f3d8ff2873d6beab5748e4321c1670', 'name' => 'Eaton', 'ref' => 'ETN', 'issuer' => 'astock'],
            'aEBAY' => ['address' => '0x33f74ac6aa7a73aca8ab09c52d9158061f634ff3', 'name' => 'eBay', 'ref' => 'EBAY', 'issuer' => 'astock'],
            'aFLNC' => ['address' => '0xfa63f789664f761e38e39f83a3617dbc1c8e0226', 'name' => 'Fluence Energy Inc', 'ref' => 'FLNC', 'issuer' => 'astock'],
            'aFORM' => ['address' => '0xbe10e0c583e46ff8d9a5a6ab578a89b7e49ad005', 'name' => 'FormFactor', 'ref' => 'FORM', 'issuer' => 'astock'],
            'aFLKR' => ['address' => '0x4f9b7d336b1972dd4c93ca250121aacaa6b083aa', 'name' => 'Franklin FTSE South Korea', 'ref' => 'FLKR', 'issuer' => 'astock'],
            'aGME' => ['address' => '0x8e18ac2b7ebdd781e7a15c333f3b80eed8de4a27', 'name' => 'GameStop', 'ref' => 'GME', 'issuer' => 'astock'],
            'aWGS' => ['address' => '0xd13163b837a3736c0ac4da9239b108fe0e04dbae', 'name' => 'GeneDx Holdings Corp', 'ref' => 'WGS', 'issuer' => 'astock'],
            'aGEV' => ['address' => '0xdbd41398c970a1649c7eec1d72c9d50e0aa3b095', 'name' => 'GE Vernova', 'ref' => 'GEV', 'issuer' => 'astock'],
            'aAIQ' => ['address' => '0x1d236e2ef49bf8b425a5d81332230fdfdaa20aee', 'name' => 'Global X AI & Technology', 'ref' => 'AIQ', 'issuer' => 'astock'],
            'aBOTZ' => ['address' => '0xfd8ae3a6e660efdfce2ae9bdcdcb81c9a959a846', 'name' => 'Global X Robotics & AI', 'ref' => 'BOTZ', 'issuer' => 'astock'],
            'aURA' => ['address' => '0x7e952b8c28d855804c7fe8d64ecac30ace16c4da', 'name' => 'Global X Uranium', 'ref' => 'URA', 'issuer' => 'astock'],
            'aCONI' => ['address' => '0x2c82e424f8b36352bae1bcd585c82938b8b78ec8', 'name' => 'GraniteShares 2x Short COIN Daily ETF', 'ref' => 'CONI', 'issuer' => 'astock'],
            'aNVD' => ['address' => '0x9b4d9b20eac87c4da9912cdbdc111d991eef0681', 'name' => 'GraniteShares 2x Short NVDA Daily ETF', 'ref' => 'NVD', 'issuer' => 'astock'],
            'aSKDD' => ['address' => '0x215cce3e783fc7fafbed758d55ef5b654fd69a34', 'name' => 'GraniteShares 2x Short SK Hynix Daily ETF', 'ref' => 'SKDD', 'issuer' => 'astock'],
            'aGRPN' => ['address' => '0x8eee4aab4acbe84182c0f2cdbc906e39c6b076e8', 'name' => 'Groupon Inc', 'ref' => 'GRPN', 'issuer' => 'astock'],
            'aHTZ' => ['address' => '0x9b76297343f272481f23dd0bbd4f20a9a227b392', 'name' => 'Hertz Global Holdings Inc', 'ref' => 'HTZ', 'issuer' => 'astock'],
            'aIBRX' => ['address' => '0xe8bc8f7ce09d0b3b9f2cc017bbbf0ef0535ca573', 'name' => 'Immunitybio Inc', 'ref' => 'IBRX', 'issuer' => 'astock'],
            'aINDI' => ['address' => '0x7fe49b79e7acf9fbd840c8f11035c618425c36ca', 'name' => 'indie Semiconductor Inc', 'ref' => 'INDI', 'issuer' => 'astock'],
            'aINTC' => ['address' => '0x126250964e05b9e34d025e9d3b309349cf92402a', 'name' => 'Intel', 'ref' => 'INTC', 'issuer' => 'astock'],
            'aQQQ' => ['address' => '0x1446501e886c7f830db9b494a1890cbccc072f57', 'name' => 'Invesco QQQ', 'ref' => 'QQQ', 'issuer' => 'astock'],
            'aIONQ' => ['address' => '0xc8c3bbd0af3f10293d75dd468c51f3f81fc22fee', 'name' => 'IONQ', 'ref' => 'IONQ', 'issuer' => 'astock'],
            'aTLT' => ['address' => '0x5da938ad48c46bd22ca362a91517ce2c16367d09', 'name' => 'iShares 20+ Year Treasury Bond', 'ref' => 'TLT', 'issuer' => 'astock'],
            'aEWY' => ['address' => '0xa01a050440b8d77fc868ff33d290a2dab5b79366', 'name' => 'iShares MSCI South Korea', 'ref' => 'EWY', 'issuer' => 'astock'],
            'aSLV' => ['address' => '0xa6d6d48d778539103d379a66697acc22dd7b1d3c', 'name' => 'iShares Silver Trust', 'ref' => 'SLV', 'issuer' => 'astock'],
            'aLCID' => ['address' => '0x490c6311948ae3e3a6a96d3842e333302034d4d3', 'name' => 'Lucid Group Inc', 'ref' => 'LCID', 'issuer' => 'astock'],
            'aMRVL' => ['address' => '0x870e3495f5d7f0872ad7c0fbdd163016ae9122b5', 'name' => 'Marvell Technology', 'ref' => 'MRVL', 'issuer' => 'astock'],
            'aMETA' => ['address' => '0xa1847139cbd660abc2f7b889d7cbcf18c56407fb', 'name' => 'Meta Platforms', 'ref' => 'META', 'issuer' => 'astock'],
            'aMU' => ['address' => '0xc54ce75193a68602bc01ffd2b112da3948eb14a7', 'name' => 'Micron Technology', 'ref' => 'MU', 'issuer' => 'astock'],
            'aMSFT' => ['address' => '0x73e9eb2c7a4b4e8c68232b31ea0f1246963d0375', 'name' => 'Microsoft', 'ref' => 'MSFT', 'issuer' => 'astock'],
            'aMRNA' => ['address' => '0xda230a7ec7aff66e62ff3e225c3d9c42093c23ae', 'name' => 'Moderna Inc', 'ref' => 'MRNA', 'issuer' => 'astock'],
            'aNBIS' => ['address' => '0x822594e4bc4c8237e77e5620744d3f383e77d4fe', 'name' => 'Nebius Group', 'ref' => 'NBIS', 'issuer' => 'astock'],
            'aNEGG' => ['address' => '0x6031e48580fd0d8ed23d6a9ad89b69758adcf7b2', 'name' => 'Newegg Commerce Inc', 'ref' => 'NEGG', 'issuer' => 'astock'],
            'aNVDA' => ['address' => '0x701193374879131f923532987c7ef363a91a80eb', 'name' => 'NVIDIA', 'ref' => 'NVDA', 'issuer' => 'astock'],
            'aONDS' => ['address' => '0x049cbb2180dcced2b69fcad0a98f6d046cce1c6e', 'name' => 'Ondas Inc', 'ref' => 'ONDS', 'issuer' => 'astock'],
            'aORKA' => ['address' => '0x344fca3683cd01aa5833e67179f826080bda98fc', 'name' => 'Oruka Therapeutics Inc', 'ref' => 'ORKA', 'issuer' => 'astock'],
            'aPLTR' => ['address' => '0xb95956daace89226185fb696c2cc3f0d9bbfd4e3', 'name' => 'Palantir', 'ref' => 'PLTR', 'issuer' => 'astock'],
            'aPANW' => ['address' => '0xb66340a2bc5f95b127534ba5f24827802b9bc7ee', 'name' => 'Palo Alto Networks Inc', 'ref' => 'PANW', 'issuer' => 'astock'],
            'aWOOF' => ['address' => '0x2f5d2eace3890e5e53dd4e5462ba252c3746feef', 'name' => 'Petco Health and Wellness Company Inc', 'ref' => 'WOOF', 'issuer' => 'astock'],
            'aPUMP' => ['address' => '0xab7d864bc08f4322de2f94fabaf14d71a687d7c5', 'name' => 'Propetro Holding Corp', 'ref' => 'PUMP', 'issuer' => 'astock'],
            'aTQQQ' => ['address' => '0xb57b6c37526cecdddbf92da1783b7f4b4b53d45f', 'name' => 'ProShares UltraPro QQQ', 'ref' => 'TQQQ', 'issuer' => 'astock'],
            'aSQQQ' => ['address' => '0x3d054231ed348b1c52684e2477f935fe06dafd85', 'name' => 'ProShares UltraPro Short QQQ', 'ref' => 'SQQQ', 'issuer' => 'astock'],
            'aTBT' => ['address' => '0xc614d4ad49ec4f4854d70cb4fd788ddb5c3fe41e', 'name' => 'ProShares UltraShort 20+ Year Treasury', 'ref' => 'TBT', 'issuer' => 'astock'],
            'aSDS' => ['address' => '0x9b5803e173b3118d70a17c3be0babdd912a4000e', 'name' => 'ProShares UltraShort S&P500', 'ref' => 'SDS', 'issuer' => 'astock'],
            'aPCT' => ['address' => '0x13077a525ae6ca771e04fc91871b2f8f55ecfe3a', 'name' => 'Purecycle Technologies Inc', 'ref' => 'PCT', 'issuer' => 'astock'],
            'aQUBT' => ['address' => '0x11917c87b177e134116d1a538acc9f832b76d0f2', 'name' => 'Quantum Computing Inc', 'ref' => 'QUBT', 'issuer' => 'astock'],
            'aRXT' => ['address' => '0xb2eaa18aaab01d049edf2b845c9ea0480f72c18a', 'name' => 'Rackspace Technology Inc', 'ref' => 'RXT', 'issuer' => 'astock'],
            'aMETC' => ['address' => '0x297df276f30a22c1f94eab7daf1e280e54bc439a', 'name' => 'Ramaco Resources Inc', 'ref' => 'METC', 'issuer' => 'astock'],
            'aRXRX' => ['address' => '0xa886aaac8752548cbd9ffd7940b99b9b46eab219', 'name' => 'Recursion Pharmaceuticals Inc', 'ref' => 'RXRX', 'issuer' => 'astock'],
            'aRDDT' => ['address' => '0x167ef0d9ae3d001146865ec8aa4a7a78b048b615', 'name' => 'Reddit', 'ref' => 'RDDT', 'issuer' => 'astock'],
            'aRGTI' => ['address' => '0xc3b236fb3cd15e3d996f3b49c0ee034bc18accf9', 'name' => 'Rigetti Computing', 'ref' => 'RGTI', 'issuer' => 'astock'],
            'aHOOD' => ['address' => '0x5a4860addcc094fce026384caeecb1e634dd9af4', 'name' => 'Robinhood Markets', 'ref' => 'HOOD', 'issuer' => 'astock'],
            'aBOT' => ['address' => '0x5f3b897deea4ea0cb6aefe50bd2ae556cf6f4b63', 'name' => 'RoboStrategy Inc', 'ref' => 'BOT', 'issuer' => 'astock'],
            'aRKLB' => ['address' => '0x8bce7712ca1efc613ce73f9471ad2388dac09413', 'name' => 'Rocket Lab', 'ref' => 'RKLB', 'issuer' => 'astock'],
            'aMEME' => ['address' => '0x6f75b1b886bd1b1295325c9619f9f6b9fb760588', 'name' => 'Roundhill Meme Stock ETF', 'ref' => 'MEME', 'issuer' => 'astock'],
            'aCRM' => ['address' => '0x8339d77b003589cf90f17729595afe05ad951ac5', 'name' => 'Salesforce', 'ref' => 'CRM', 'issuer' => 'astock'],
            'aSNDK' => ['address' => '0x57e2613fa6193c11913299cbdc1c8cb4916c15e8', 'name' => 'SanDisk', 'ref' => 'SNDK', 'issuer' => 'astock'],
            'aSTX' => ['address' => '0xc060d393df9ca0e96fb5434ff3223c085c4b2e2a', 'name' => 'Seagate Technology', 'ref' => 'STX', 'issuer' => 'astock'],
            'aSERV' => ['address' => '0x1076356059c5fe9fad3a053c4c84a32efd116274', 'name' => 'Serve Robotics Inc', 'ref' => 'SERV', 'issuer' => 'astock'],
            'aNOW' => ['address' => '0x6b97a52c6877faf6f3836377b37e4a0a27edde01', 'name' => 'ServiceNow', 'ref' => 'NOW', 'issuer' => 'astock'],
            'aSOUN' => ['address' => '0x3197fb576b8daa0a5a9c1c5923e91a4d41d25d71', 'name' => 'SoundHound AI Inc', 'ref' => 'SOUN', 'issuer' => 'astock'],
            'aALLW' => ['address' => '0x057a4712d82d83909b149f6e4390e5298ffdeb3c', 'name' => 'SPDR Bridgewater All Weather', 'ref' => 'ALLW', 'issuer' => 'astock'],
            'aGLD' => ['address' => '0x3e4a2f26fc4f92d92d7cd1e49ddade32869d00a4', 'name' => 'SPDR Gold Shares', 'ref' => 'GLD', 'issuer' => 'astock'],
            'aSPY' => ['address' => '0x4716cfb68c73bff797eea4f94ffad8d198aefc4b', 'name' => 'SPDR S&P 500 ETF', 'ref' => 'SPY', 'issuer' => 'astock'],
            'aMSTR' => ['address' => '0x294f40996134d067b56dcbacbf6a36396bbbea7a', 'name' => 'Strategy', 'ref' => 'MSTR', 'issuer' => 'astock'],
            'aSMCI' => ['address' => '0xfd38813a547b30155914383919cebe83a98435fa', 'name' => 'Super Micro Computer', 'ref' => 'SMCI', 'issuer' => 'astock'],
            'aXLK' => ['address' => '0xf63ad58f1d4d1276ea0de2490689942303d2d446', 'name' => 'Technology Select Sector SPDR', 'ref' => 'XLK', 'issuer' => 'astock'],
            'aTSLA' => ['address' => '0x10fad4a60adb421f8f5ca6f9f2eaf2dbc110e146', 'name' => 'Tesla', 'ref' => 'TSLA', 'issuer' => 'astock'],
            'aSPCG' => ['address' => '0xa67f4594e3c8441a58d1df95f1ab7d3d65367afd', 'name' => 'Tradr 2X Short SpaceX Daily ETF', 'ref' => 'SPCG', 'issuer' => 'astock'],
            'aTSLZ' => ['address' => '0x3f670133caa4d10cf726028a68602114c1a3f15c', 'name' => 'Tradr 2X Short TSLA Daily ETF', 'ref' => 'TSLZ', 'issuer' => 'astock'],
            'aBNO' => ['address' => '0xc924b71a10c356c15e3d7cb76ac8efe8f5522347', 'name' => 'US Brent Oil Fund', 'ref' => 'BNO', 'issuer' => 'astock'],
            'aUSO' => ['address' => '0x7388ed3371407471d48637b4ad8445b8d4fc3f8f', 'name' => 'US Oil Fund', 'ref' => 'USO', 'issuer' => 'astock'],
            'aGDX' => ['address' => '0x7b17054c9621930f3cdd38177217c2b73956856a', 'name' => 'VanEck Gold Miners ETF', 'ref' => 'GDX', 'issuer' => 'astock'],
            'aSMH' => ['address' => '0x74110fb3858d91418227007851362672514925ef', 'name' => 'VanEck Semiconductor', 'ref' => 'SMH', 'issuer' => 'astock'],
            'aVRT' => ['address' => '0x0b45e5afea928030988704ef60995d8925b91cd6', 'name' => 'Vertiv', 'ref' => 'VRT', 'issuer' => 'astock'],
            'aVST' => ['address' => '0x49cccd75b2b0fb9ccd8c1d2a5d313e050c52fa89', 'name' => 'Vistra', 'ref' => 'VST', 'issuer' => 'astock'],
            'aWMT' => ['address' => '0xbdcd7e902861094164d4b4048ac62d3897a32721', 'name' => 'Walmart', 'ref' => 'WMT', 'issuer' => 'astock'],
            'aWDH' => ['address' => '0x6458d4844ccaad06dbf566d1df93d8815f89d9b0', 'name' => 'Waterdrop Inc', 'ref' => 'WDH', 'issuer' => 'astock'],
            'aWTF' => ['address' => '0xe1e495fa46eed2b6da96fcedc051de23166fa892', 'name' => 'Waton Financial Limited', 'ref' => 'WTF', 'issuer' => 'astock'],
            'aBULL' => ['address' => '0xff7fb9f9044523dfcab1f65f204ac79e6327a1cc', 'name' => 'Webull Corp', 'ref' => 'BULL', 'issuer' => 'astock'],
            'aWEN' => ['address' => '0x4644fd1eab16a21969b4c16be8a2d5c986033f2a', 'name' => 'Wendy\'s', 'ref' => 'WEN', 'issuer' => 'astock'],
            'aWDC' => ['address' => '0x49e30f2d4a1b9a1766f0675adaf04f70681fbb63', 'name' => 'Western Digital', 'ref' => 'WDC', 'issuer' => 'astock'],
            'aWYFI' => ['address' => '0xa359b67304f183d3308577d856eed0d98dfb715d', 'name' => 'WhiteFiber Inc', 'ref' => 'WYFI', 'issuer' => 'astock'],
            'aWRLD' => ['address' => '0x72584a4d919b7969ce030fb58f7f56e2137af9b0', 'name' => 'World Acceptance Corp', 'ref' => 'WRLD', 'issuer' => 'astock'],
            'aXRX' => ['address' => '0x5c55e3da9d7bbfad6c5fdb4b6b4dac85c9d6e5c7', 'name' => 'Xerox Holdings Corp', 'ref' => 'XRX', 'issuer' => 'astock'],
            'aXPOF' => ['address' => '0x5d04786d76a9ea0c91c6a2f25fd4922846527c4c', 'name' => 'Xponential Fitness Inc', 'ref' => 'XPOF', 'issuer' => 'astock'],
            'ASKHY' => ['address' => '0x6e8568ba7b43138d9210959a9523155e274550c9', 'name' => 'SK Hynix', 'ref' => null, 'issuer' => 'anchored'],
            'ASPCX' => ['address' => '0x12473790e09d415abac7441401f7abec64fa959c', 'name' => 'SpaceX', 'ref' => null, 'issuer' => 'anchored'],
            'ABIL' => ['address' => '0x4fc5b9f8933597d3ecf84d0611687e1dc8dd576f', 'name' => 'SPDR Bloomberg 1-3 Month T-Bill ETF', 'ref' => null, 'issuer' => 'anchored'],
            'STOX' => ['address' => '0xacf8c17cf8cbcff88c6cd36aad1cccf29781bdbb', 'name' => 'StoxFi', 'ref' => null, 'issuer' => 'outros'],
        ],

        // Chaves manuais de pool (se um pool usa hook, a descoberta automática não o acha): 'endereço-do-token' => [c0, c1, fee, tickSpacing, hooks]
        'pool_overrides' => [],
    ];
}

function is_list(array $a): bool { return $a === [] || array_keys($a) === range(0, count($a) - 1); }

function cfg_merge(array $a, array $b): array
{
    foreach ($b as $k => $v) {
        if (is_array($v) && isset($a[$k]) && is_array($a[$k]) && !is_list($v) && !is_list($a[$k])) { $a[$k] = cfg_merge($a[$k], $v); }
        else { $a[$k] = $v; }
    }
    return $a;
}

/** Cabeçalho de autenticação da Coingecko conforme o plano (vazio se não há chave). */
function cg_headers(array $cfg): array
{
    $k = (string)($cfg['keys']['coingecko'] ?? '');
    if ($k === '') { return []; }
    return [($cfg['cg_plan'] ?? 'pro') === 'demo' ? 'x-cg-demo-api-key: ' . $k : 'x-cg-pro-api-key: ' . $k];
}

/** Onde está o pricescall.config.php: PRICESCALL_CONFIG; senão ao lado deste arquivo; senão UMA PASTA ACIMA (em hospedagem compartilhada, fora do public_html, onde ninguém acessa pela web). '' = não existe. */
function config_path(): string
{
    $env = getenv('PRICESCALL_CONFIG');
    if ($env) { return is_file($env) ? $env : ''; }
    foreach ([__DIR__ . '/pricescall.config.php', dirname(__DIR__) . '/pricescall.config.php'] as $f) { if (@is_file($f)) { return $f; } }
    return '';
}

function cfg_load(): array
{
    $cfg = default_config();
    $f = config_path();
    if ($f !== '') { $o = include $f; if (is_array($o)) { $cfg = cfg_merge($cfg, $o); } }
    if (($v = getenv('CMC_API_KEY')))          { $cfg['keys']['cmc'] = $v; }
    if (($v = getenv('CG_API_KEY')))           { $cfg['keys']['coingecko'] = $v; }
    if (($v = getenv('PRICESCALL_ADMIN_KEY'))) { $cfg['admin_key'] = $v; }
    // Plano da chave Coingecko: 'pro' (Analyst/Lite/Pro: pro-api + x-cg-pro-api-key; padrão) ou 'demo' (gratuita: api.coingecko.com + x-cg-demo-api-key).
    // Chave Demo não vale no pro-api: com chave Demo defina CG_PLAN=demo. Sem chave a chamada segue sem cabeçalho, no host público.
    $cfg['cg_plan'] = strtolower(trim((string)(getenv('CG_PLAN') ?: ($cfg['cg_plan'] ?? 'pro')))) === 'demo' ? 'demo' : 'pro';
    if (($cfg['keys']['coingecko'] ?? '') !== '' && $cfg['cg_plan'] === 'pro' && ($cfg['endpoints']['coingecko'] ?? '') === 'https://api.coingecko.com/api/v3') {
        $cfg['endpoints']['coingecko'] = 'https://pro-api.coingecko.com/api/v3';
    }
    foreach ($cfg['tokens'] as $s => $t) { $cfg['tokens'][$s]['address'] = strtolower($t['address']); }
    foreach ($cfg['extra_quotes'] ?? [] as $qs => $q) { if (isset($q['usd'], $q['address'])) { $cfg['v4']['stable_usd'][$qs] = (float)$q['usd']; } }
    return $cfg;
}

/* ════════════════════════════ 2. KECCAK-256 ════════════════════════════ */
// O sha3-256 nativo do PHP NÃO serve: o Ethereum usa Keccak (padding 0x01). Implementação validada contra ethers.js.
function keccak256_hex(string $in): string {
    static $RC = null, $ROT = null;
    if ($RC === null) {
        $RC = [];
        foreach (['0000000000000001','0000000000008082','800000000000808a','8000000080008000','000000000000808b','0000000080000001','8000000080008081','8000000000008009','000000000000008a','0000000000000088','0000000080008009','000000008000000a','000000008000808b','800000000000008b','8000000000008089','8000000000008003','8000000000008002','8000000000000080','000000000000800a','800000008000000a','8000000080008081','8000000000008080','0000000080000001','8000000080008008'] as $h) {
            $RC[] = unpack('J', hex2bin($h))[1];
        }
        $ROT = [0,1,62,28,27, 36,44,6,55,20, 3,10,43,25,39, 41,45,15,21,8, 18,2,61,56,14];
    }
    $rate = 136;
    $in .= "\x01";
    $in .= str_repeat("\0", ($rate - (strlen($in) % $rate)) % $rate);
    $in[strlen($in) - 1] = chr(ord($in[strlen($in) - 1]) | 0x80);
    $A = array_fill(0, 25, 0);
    $len = strlen($in);
    for ($off = 0; $off < $len; $off += $rate) {
        $lanes = array_values(unpack('P17', substr($in, $off, $rate)));
        for ($i = 0; $i < 17; $i++) { $A[$i] ^= $lanes[$i]; }
        for ($r = 0; $r < 24; $r++) {
            $C = [];
            for ($x = 0; $x < 5; $x++) { $C[$x] = $A[$x] ^ $A[$x + 5] ^ $A[$x + 10] ^ $A[$x + 15] ^ $A[$x + 20]; }
            for ($x = 0; $x < 5; $x++) {
                $c = $C[($x + 1) % 5];
                $d = $C[($x + 4) % 5] ^ (($c << 1) | (($c >> 63) & 1));
                for ($y = 0; $y < 25; $y += 5) { $A[$y + $x] ^= $d; }
            }
            $B = [];
            for ($x = 0; $x < 5; $x++) {
                for ($y = 0; $y < 5; $y++) {
                    $n = $ROT[$x + 5 * $y]; $v = $A[$x + 5 * $y];
                    $B[$y + 5 * ((2 * $x + 3 * $y) % 5)] = $n === 0 ? $v : (($v << $n) | (($v >> (64 - $n)) & ((1 << $n) - 1)));
                }
            }
            for ($y = 0; $y < 25; $y += 5) {
                for ($x = 0; $x < 5; $x++) {
                    $A[$y + $x] = $B[$y + $x] ^ ((~$B[$y + (($x + 1) % 5)]) & $B[$y + (($x + 2) % 5)]);
                }
            }
            $A[0] ^= $RC[$r];
        }
    }
    return bin2hex(pack('P4', $A[0], $A[1], $A[2], $A[3]));
}

/* ════════════════════════════ 3. UTILITÁRIOS ════════════════════════════ */

function over_budget(): bool { return (microtime(true) - $GLOBALS['pc_t0']) > $GLOBALS['pc_budget']; }

function p32(string $hex): string { return str_pad(strtolower((string)preg_replace('/^0x/i', '', $hex)), 64, '0', STR_PAD_LEFT); }

function selector(string $sig): string { return substr(keccak256_hex($sig), 0, 8); }

function hex_add(string $hex, int $n): string
{
    $hex = str_pad($hex, 64, '0', STR_PAD_LEFT);
    $carry = $n;
    for ($i = 63; $i >= 0 && $carry > 0; $i--) {
        $v = hexdec($hex[$i]) + $carry;
        $hex[$i] = dechex($v % 16);
        $carry = intdiv($v, 16);
    }
    return $hex;
}

function note(array &$S, string $msg): void
{
    $S['errs'][] = [time(), substr($msg, 0, 200)];
    if (count($S['errs']) > 30) { $S['errs'] = array_slice($S['errs'], -30); }
}

function data_dir(array $cfg): string
{
    $d = $cfg['data_dir'] !== '' ? $cfg['data_dir'] : (__DIR__ . '/pricescall_data');
    if (!is_dir($d)) { @mkdir($d, 0750, true); }
    if (!is_dir($d) || !is_writable($d)) {
        $d = sys_get_temp_dir() . '/pricescall_' . substr(md5(__DIR__), 0, 8);
        @mkdir($d, 0750, true);
    }
    $ht = $d . '/.htaccess';
    if (!is_file($ht)) {
        @file_put_contents($ht, "<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n");
    }
    return $d;
}

function state_default(): array { return ['q' => [], 'rpc' => [], 'pools' => [], 'pools3' => [], 'pools2' => [], 'dec' => [], 'last' => [], 'out' => null, 'errs' => []]; }

function state_load(string $dir): array
{
    $f = $dir . '/state.json';
    $j = is_file($f) ? json_decode((string)@file_get_contents($f), true) : null;
    return is_array($j) ? array_replace(state_default(), $j) : state_default();
}

function state_save(string $dir, array $S): void
{
    $tmp = $dir . '/state.' . getmypid() . '.tmp';
    if (@file_put_contents($tmp, json_encode($S, JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR)) !== false) { @rename($tmp, $dir . '/state.json'); }
}

/* ════════════════════════════ 4. HTTP (curl_multi com espelhos) ════════════════════════════ */

/** $reqs: id => ['urls'=>[url,...espelhos], 'method'=>'GET|POST', 'headers'=>[], 'body'=>string]  →  id => ['code','body','err','ms','url'] */
function http_multi(array $reqs, array $cfg): array
{
    $out = [];
    foreach ($reqs as $id => $_) { $out[$id] = ['code' => 0, 'body' => null, 'err' => 'not_run', 'ms' => 0, 'url' => null]; }
    $todo = $reqs;
    for ($attempt = 0; $todo && $attempt < 3; $attempt++) {
        if (over_budget()) { break; }
        $mh = curl_multi_init();
        $hs = [];
        foreach ($todo as $id => $sp) {
            $urls = (array)$sp['urls'];
            if (!isset($urls[$attempt])) { unset($todo[$id]); continue; }
            $ch = curl_init($urls[$attempt]);
            $h = array_merge(['Accept: application/json, text/csv, */*'], $sp['headers'] ?? []);
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => true, CURLOPT_MAXREDIRS => 3,
                CURLOPT_TIMEOUT => (int)$cfg['http']['timeout'], CURLOPT_CONNECTTIMEOUT => (int)$cfg['http']['connect_timeout'],
                CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; pricescall/' . PC_VERSION . ')', CURLOPT_ENCODING => '',
                CURLOPT_HTTPHEADER => $h,
            ]);
            if (($sp['method'] ?? 'GET') === 'POST') { curl_setopt($ch, CURLOPT_POST, true); curl_setopt($ch, CURLOPT_POSTFIELDS, (string)($sp['body'] ?? '')); }
            curl_multi_add_handle($mh, $ch);
            $hs[$id] = [$ch, microtime(true), $urls[$attempt]];
        }
        if (!$hs) { curl_multi_close($mh); break; }
        $running = 0;
        do {
            $st = curl_multi_exec($mh, $running);
            if ($running > 0 && curl_multi_select($mh, 0.5) === -1) { usleep(10000); }
        } while ($running > 0 && $st === CURLM_OK);
        foreach ($hs as $id => $x) {
            [$ch, $t0, $url] = $x;
            $body = curl_multi_getcontent($ch);
            $code = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            $err = curl_error($ch);
            $out[$id] = ['code' => $code, 'body' => is_string($body) ? $body : null, 'err' => $err !== '' ? $err : null, 'ms' => (int)((microtime(true) - $t0) * 1000), 'url' => $url];
            curl_multi_remove_handle($mh, $ch);
            curl_close($ch);
            if ($err === '' && $code >= 200 && $code < 300) { unset($todo[$id]); }
        }
        curl_multi_close($mh);
    }
    return $out;
}

function http_ok(array $r): bool { return $r['err'] === null && $r['code'] >= 200 && $r['code'] < 300 && $r['body'] !== null; }
function http_why(array $r): string { return $r['err'] !== null ? substr($r['err'], 0, 80) : ('HTTP ' . $r['code']); }

/* ════════════════════════════ 5. JSON-RPC (batch + failover + saúde por endpoint) ════════════════════════════ */

function rpc_urls(array $S, array $cfg, string $chain): array
{
    $c = $cfg['chains'][$chain];
    $all = array_values(array_unique(array_merge($c['private_rpcs'] ?? [], $c['rpcs'])));
    $now = time(); $ok = []; $cool = [];
    foreach ($all as $u) { if (($S['rpc'][$u]['cool'] ?? 0) > $now) { $cool[] = $u; } else { $ok[] = $u; } }
    return array_merge($ok, $cool);
}

function rpc_fail(array &$S, string $u, string $kind): void
{
    $e = $S['rpc'][$u] ?? [];
    $n = ($e['fails'] ?? 0) + 1;
    $base = ['limit' => 20, 'down' => 45, 'denied' => 1800][$kind] ?? 45;
    $S['rpc'][$u] = array_merge($e, ['fails' => $n, 'cool' => time() + min(1800, $base * (2 ** min($n - 1, 5))), 'last' => $kind]);
}

function rpc_good(array &$S, string $u): void
{
    if (isset($S['rpc'][$u])) { $S['rpc'][$u]['fails'] = 0; $S['rpc'][$u]['cool'] = 0; }
}

/** Erro "de endpoint" (vale tentar outro RPC) × erro "da chamada" (revert etc.: não adianta trocar). */
function rpc_transient(string $msg): bool { return (bool)preg_match('/rate|limit|capacity|exceed|too many|timeout|temporar|unavailable|overload/i', $msg); }

/** $calls: lista de ['m'=>método,'p'=>params]  →  lista de ['ok'=>bool,'r'=>mixed,'e'=>?string] (mesma ordem) */
function rpc_batch(array &$S, array $cfg, string $chain, array $calls): array
{
    $res = [];
    foreach ($calls as $i => $_) { $res[$i] = ['ok' => false, 'r' => null, 'e' => 'not_attempted']; }
    $pending = array_keys($calls);
    $tried = 0;
    foreach (rpc_urls($S, $cfg, $chain) as $url) {
        if (!$pending || over_budget() || $tried >= 4) { break; }
        $tried++;
        $bs = (int)($S['rpc'][$url]['bs'] ?? $cfg['rpc_batch_size']);
        $queue = array_chunk($pending, max(1, $bs));
        $still = [];
        $dead = false;
        $anyOk = false;
        while ($queue) {
            $idxs = array_shift($queue);
            if ($dead || over_budget()) { $still = array_merge($still, $idxs); continue; }
            $payload = [];
            foreach ($idxs as $k => $i) { $payload[] = ['jsonrpc' => '2.0', 'id' => $k + 1, 'method' => $calls[$i]['m'], 'params' => $calls[$i]['p']]; }
            $body = count($payload) === 1 ? $payload[0] : $payload;
            $r = http_multi(['x' => ['urls' => [$url], 'method' => 'POST', 'headers' => ['Content-Type: application/json'], 'body' => json_encode($body)]], $cfg)['x'];
            $kind = 'ok';
            $j = null;
            if ($r['err'] !== null || $r['code'] >= 500 || $r['code'] === 0) { $kind = 'down'; }
            elseif ($r['code'] === 429) { $kind = 'limit'; }
            elseif ($r['code'] === 413) { $kind = 'size'; }
            elseif (in_array($r['code'], [401, 402, 403], true)) { $kind = 'denied'; }
            elseif ($r['code'] >= 400) { $kind = 'down'; }
            else {
                $j = json_decode((string)$r['body'], true);
                if (!is_array($j)) { $kind = 'down'; }
                elseif (isset($j['error']) && !isset($j['result']) && !isset($j[0]) && (count($payload) > 1 || !isset($j['id']))) {      // erro no lote inteiro
                    $m = (string)($j['error']['message'] ?? '');
                    $kind = rpc_transient($m) ? 'limit' : (preg_match('/batch|too large|size|payload/i', $m) ? 'size' : 'down');
                }
            }
            if ($kind === 'size' && count($idxs) > 1) {      // lote grande demais: divide ao meio e lembra o limite
                $half = intdiv(count($idxs) + 1, 2);
                $S['rpc'][$url]['bs'] = $half;
                array_unshift($queue, array_slice($idxs, $half));
                array_unshift($queue, array_slice($idxs, 0, $half));
                continue;
            }
            if ($kind !== 'ok') {
                rpc_fail($S, $url, $kind === 'size' ? 'down' : $kind);
                note($S, "rpc $chain " . parse_url($url, PHP_URL_HOST) . " $kind (" . http_why($r) . ')');
                $dead = true;
                $still = array_merge($still, $idxs);
                continue;
            }
            $items = isset($j[0]) ? $j : [$j];
            $seen = [];
            $transient = false;
            foreach ($items as $it) {
                if (!is_array($it) || !isset($it['id'])) { continue; }
                $k = (int)$it['id'] - 1;
                if (!isset($idxs[$k])) { continue; }
                $i = $idxs[$k];
                $seen[$k] = true;
                if (isset($it['error'])) {
                    $m = (string)($it['error']['message'] ?? 'rpc error');
                    if (rpc_transient($m)) { $transient = true; $still[] = $i; }
                    else { $res[$i] = ['ok' => false, 'r' => null, 'e' => substr($m, 0, 120)]; }
                } else { $res[$i] = ['ok' => true, 'r' => $it['result'] ?? null, 'e' => null]; $anyOk = true; }
            }
            foreach ($idxs as $k => $i) { if (!isset($seen[$k])) { $still[] = $i; } }
            if ($transient) { rpc_fail($S, $url, 'limit'); $dead = true; }
        }
        if ($anyOk && !$dead) { rpc_good($S, $url); }
        $pending = array_values(array_unique($still));
    }
    return $res;
}

function call_eth_call(string $to, string $data): array { return ['m' => 'eth_call', 'p' => [['to' => $to, 'data' => $data], 'latest']]; }

function need_decimals(array &$S, array $cfg, string $chain, array $addrs): void
{
    $calls = []; $keys = [];
    foreach (array_unique(array_map('strtolower', $addrs)) as $a) {
        $k = $chain . ':' . $a;
        if ($a === PC_NATIVE || isset($S['dec'][$k])) { continue; }
        $keys[] = $k;
        $calls[] = call_eth_call($a, '0x' . selector('decimals()'));
    }
    if (!$calls) { return; }
    foreach (rpc_batch($S, $cfg, $chain, $calls) as $i => $r) {
        if ($r['ok'] && is_string($r['r']) && preg_match('/^0x0{60}[0-9a-f]{4}$/i', $r['r'])) {
            $d = (int)hexdec(substr($r['r'], -4));
            if ($d <= 36) { $S['dec'][$keys[$i]] = $d; }
        }
    }
}

function dec_of(array $S, string $chain, string $addr): ?int
{
    $a = strtolower($addr);
    return $a === PC_NATIVE ? 18 : ($S['dec'][$chain . ':' . $a] ?? null);
}

/* ════════════════════════════ 6. FONTES: ciclo de vida (ttl, backoff, validade) ════════════════════════════ */

function src_due(array $S, array $cfg, string $asset, string $src, int $now): bool
{
    $e = $S['q'][$asset][$src] ?? null;
    if (!$e) { return true; }
    if (($e['next'] ?? 0) > $now) { return false; }
    return $now - (int)($e['tried'] ?? 0) >= (int)($cfg['src'][$src]['ttl'] ?? 60);
}

function src_ok(array &$S, string $asset, string $src, float $v, array $extra = []): void
{
    $now = time();
    $S['q'][$asset][$src] = array_merge(['v' => $v, 't' => $now, 'tried' => $now, 'fail' => 0, 'next' => 0, 'err' => null], $extra);
}

function src_fail(array &$S, array $cfg, string $asset, string $src, string $why): void
{
    $now = time();
    $e = $S['q'][$asset][$src] ?? [];
    $n = ($e['fail'] ?? 0) + 1;
    $base = max(30, (int)($cfg['src'][$src]['ttl'] ?? 30));
    $S['q'][$asset][$src] = array_merge($e, ['tried' => $now, 'fail' => $n, 'err' => substr($why, 0, 100), 'next' => $now + min((int)$cfg['backoff_max'], $base * (2 ** min($n - 1, 5)))]);
}

function usable(array $S, array $cfg, string $asset, string $src, int $now): ?array
{
    $e = $S['q'][$asset][$src] ?? null;
    if (!$e || !isset($e['v'])) { return null; }
    return ($now - (int)$e['t']) <= (int)($cfg['src'][$src]['max_age'] ?? 300) ? $e : null;
}

function valid_price($p, array $def = []): bool
{
    if (!is_numeric($p)) { return false; }
    $p = (float)$p;
    return is_finite($p) && $p > 0 && $p >= (float)($def['min'] ?? 0) && $p <= (float)($def['max'] ?? 1e15);
}

function all_assets(array $cfg): array { return $cfg['coins'] + $cfg['tokens']; }

function quote_usd(array $cfg, string $qs, ?float $ethUsd): ?float
{
    if (isset($cfg['v4']['stable_usd'][$qs])) { return (float)$cfg['v4']['stable_usd'][$qs]; }
    return ($qs === 'ETH' || $qs === 'WETH') ? $ethUsd : null;
}

/** Converte o valor guardado em USD (entradas v4pool vêm em unidades da cotação). */
function entry_usd(array $cfg, array $e, ?float $ethUsd): ?float
{
    if (!isset($e['qs'])) { return (float)$e['v']; }
    $qu = quote_usd($cfg, (string)$e['qs'], $ethUsd);
    return $qu === null ? null : (float)$e['v'] * $qu;
}

/* ════════════════════════════ 7. FASE HTTP: CoinGecko, CMC, Binance, Coinbase (em paralelo) ════════════════════════════ */

function phase_http_apis(array &$S, array $cfg, int $now): void
{
    $assets = all_assets($cfg);
    $ep = $cfg['endpoints'];
    $reqs = []; $ids = [];
    $mk = function (string $field) use ($assets) { $m = []; foreach ($assets as $sym => $d) { if (!empty($d[$field])) { $m[$sym] = $d[$field]; } } return $m; };
    $anyDue = function (array $map, string $src) use ($S, $cfg, $now) { foreach ($map as $sym => $_) { if (src_due($S, $cfg, $sym, $src, $now)) { return true; } } return false; };

    $cg = $mk('cg');
    if ($cg && $anyDue($cg, 'coingecko')) {
        $h = cg_headers($cfg);
        $reqs['coingecko'] = ['urls' => [$ep['coingecko'] . '/simple/price?vs_currencies=usd&ids=' . rawurlencode(implode(',', array_unique($cg)))], 'headers' => $h];
        $ids['coingecko'] = $cg;
    }
    $cmc = $mk('cmc');
    if ($cmc && $cfg['keys']['cmc'] !== '' && $anyDue($cmc, 'cmc')) {
        $reqs['cmc'] = ['urls' => [$ep['cmc'] . '/v2/cryptocurrency/quotes/latest?convert=USD&id=' . implode(',', array_unique($cmc))], 'headers' => ['X-CMC_PRO_API_KEY: ' . $cfg['keys']['cmc']]];
        $ids['cmc'] = $cmc;
    }
    $bn = $mk('binance');
    if ($bn && $anyDue($bn, 'binance')) {
        $q = '/api/v3/ticker/price?symbols=' . rawurlencode(json_encode(array_values(array_unique($bn))));
        $reqs['binance'] = ['urls' => array_map(function ($b) use ($q) { return $b . $q; }, (array)$ep['binance'])];
        $ids['binance'] = $bn;
    }
    foreach ($mk('coinbase') as $sym => $pair) {
        if (src_due($S, $cfg, $sym, 'coinbase', $now)) {
            $reqs['coinbase:' . $sym] = ['urls' => [$ep['coinbase'] . '/v2/prices/' . rawurlencode($pair) . '/spot']];
            $ids['coinbase:' . $sym] = [$sym => $pair];
        }
    }
    if (!$reqs) { return; }

    foreach (http_multi($reqs, $cfg) as $id => $r) {
        $src = strpos($id, ':') !== false ? substr($id, 0, strpos($id, ':')) : $id;
        $j = http_ok($r) ? json_decode((string)$r['body'], true) : null;
        foreach ($ids[$id] as $sym => $ident) {
            $v = null;
            if (is_array($j)) {
                if ($src === 'coingecko')    { $v = $j[$ident]['usd'] ?? null; }
                elseif ($src === 'cmc') {
                    $d = $j['data'][(string)$ident] ?? null;
                    if (is_array($d) && isset($d[0])) { $d = $d[0]; }
                    $v = $d['quote']['USD']['price'] ?? null;
                }
                elseif ($src === 'binance')  { foreach ($j as $row) { if (is_array($row) && ($row['symbol'] ?? '') === $ident) { $v = $row['price'] ?? null; } } }
                elseif ($src === 'coinbase') { $v = $j['data']['amount'] ?? null; }
            }
            if (valid_price($v, $assets[$sym])) { src_ok($S, $sym, $src, (float)$v); }
            else { src_fail($S, $cfg, $sym, $src, http_ok($r) ? 'resposta sem preço válido' : http_why($r)); }
        }
    }
}

/* ════════════════════════════ 8. FASE RPC: Chainlink / PancakeSwap V2 (BSC) ════════════════════════════ */

function phase_onchain_coins(array &$S, array $cfg, array $syms, int $now): void
{
    $calls = []; $meta = [];
    foreach ($syms as $sym) {
        foreach ($cfg['coins'][$sym]['onchain'] ?? [] as $oc) {
            if (!in_array($oc['type'], ['chainlink', 'univ2'], true)) { continue; }
            $src = $oc['type'] === 'chainlink' ? 'chainlink' : 'pancakev2';
            if (!src_due($S, $cfg, $sym, $src, $now)) { continue; }
            if ($oc['type'] === 'chainlink') {
                $calls[] = call_eth_call($oc['feed'], '0x' . selector('latestRoundData()'));
            } else {
                $amt = pow10_hex((int)$oc['dec_in']);
                $data = '0x' . selector('getAmountsOut(uint256,address[])') . p32($amt) . p32('40') . p32(dechex(count($oc['path'])));
                foreach ($oc['path'] as $a) { $data .= p32($a); }
                $calls[] = call_eth_call($oc['router'], $data);
            }
            $meta[] = [$sym, $src, $oc, $oc['chain']];
        }
    }
    if (!$calls) { return; }
    $res = rpc_batch($S, $cfg, 'bsc', $calls);
    foreach ($res as $i => $r) {
        [$sym, $src, $oc] = $meta[$i];
        $v = null; $why = $r['e'] ?? 'sem resposta';
        if ($r['ok'] && is_string($r['r']) && strlen($r['r']) >= 2 + 64) {
            $w = str_split(substr($r['r'], 2), 64);
            if ($src === 'chainlink' && count($w) >= 4) {
                $neg = hexdec($w[1][0]) >= 8;
                $age = $now - (int)hexdec(substr($w[3], -16));
                if ($neg) { $why = 'resposta negativa'; }
                elseif ($age > 3600) { $why = 'feed desatualizado (' . $age . 's)'; }
                else { $v = hexdec(ltrim($w[1], '0') ?: '0') / pow(10, (int)$oc['decimals']); }
            } elseif ($src === 'pancakev2' && count($w) >= 3) {
                $n = (int)hexdec(substr($w[1], -8));
                if (count($w) >= 2 + $n && $n >= 2) {
                    $out = hexdec(ltrim($w[1 + $n], '0') ?: '0') / pow(10, (int)$oc['dec_out']);
                    $in = 1.0;                                   // amountIn = 1 unidade inteira
                    $hops = $n - 1;
                    $v = $out / $in / pow(0.9975, $hops);        // tira a taxa de 0,25% por salto → preço médio
                }
            }
        }
        if (valid_price($v, $cfg['coins'][$sym])) { src_ok($S, $sym, $src, (float)$v); }
        else { src_fail($S, $cfg, $sym, $src, (string)$why); }
    }
}

/** 10^n em hexadecimal sem bcmath/gmp (n ≤ 18 cabe em int64). */
function pow10_hex(int $n): string { $v = 1; for ($i = 0; $i < $n; $i++) { $v *= 10; } return dechex($v); }

/* ════════════════════════════ 9. UNISWAP V4 (extsload no PoolManager) ════════════════════════════ */

function cur_sort(string $a, string $b): array
{
    $a = strtolower($a); $b = strtolower($b);
    if ($a === PC_NATIVE) { return [$a, $b]; }
    if ($b === PC_NATIVE) { return [$b, $a]; }
    return strcmp($a, $b) < 0 ? [$a, $b] : [$b, $a];
}

function v4_key(string $base, string $quote, int $fee, int $ts): array
{
    [$c0, $c1] = cur_sort($base, $quote);
    return ['c0' => $c0, 'c1' => $c1, 'fee' => $fee, 'ts' => $ts, 'hooks' => PC_NATIVE];
}

function v4_pool_id(array $k): string
{
    return keccak256_hex(hex2bin(p32($k['c0']) . p32($k['c1']) . p32(dechex((int)$k['fee'])) . p32(dechex((int)$k['ts'])) . p32($k['hooks'])));
}

function v4_slot(string $poolId, int $mapSlot, int $off = 0): string
{
    $s = keccak256_hex(hex2bin($poolId) . hex2bin(p32(dechex($mapSlot))));
    return $off ? hex_add($s, $off) : $s;
}

function call_extsload(string $pm, string $slotHex): array { return call_eth_call($pm, '0x' . selector('extsload(bytes32)') . $slotHex); }

/** sqrtPriceX96 (160 bits baixos da palavra do slot0) como float, ou null se o pool não foi inicializado. */
function sqrt_from_word($w): ?float
{
    if (!is_string($w) || !preg_match('/^0x[0-9a-f]{64}$/i', $w)) { return null; }
    $h = substr($w, -40);
    if (trim($h, '0') === '') { return null; }
    return (float)hexdec($h) / pow(2, 96);
}

function liq_from_word($w): ?float
{
    if (!is_string($w) || !preg_match('/^0x[0-9a-f]{64}$/i', $w)) { return null; }
    return (float)hexdec(substr($w, -32));
}

/** @return array [preço da base em unidades da cotação, profundidade estimada em unidades da cotação] */
function v4_calc(float $sq, ?float $liq, bool $baseIsC0, int $dBase, int $dQuote): array
{
    $raw = $sq * $sq;                                      // amount1/amount0 bruto
    $p = ($baseIsC0 ? $raw : 1 / $raw) * pow(10, $dBase - $dQuote);
    $depth = 0.0;
    if ($liq !== null && $liq > 0) {
        $reserve = $baseIsC0 ? $liq * $sq : $liq / $sq;    // reserva virtual do lado da cotação (como no front)
        $depth = 2 * $reserve / pow(10, $dQuote);
    }
    return [$p, $depth];
}

function v4_quote_addrs(array $v): array { return ['USDG' => strtolower($v['usdg']), 'ETH' => PC_NATIVE, 'WETH' => strtolower($v['weth'])]; }

/** Jobs: pid => ['base'=>addr, 'asset'=>símbolo, 'quotes'=>['USDG','ETH','WETH']] */
function v4_jobs(array $cfg, array $needPairs): array
{
    $jobs = [];
    foreach ($cfg['tokens'] as $sym => $t) { $jobs['tok:' . $t['address']] = ['base' => $t['address'], 'asset' => $sym, 'quotes' => ['USDG', 'ETH', 'WETH']]; }
    foreach ($needPairs as $sym) {
        foreach ($cfg['coins'][$sym]['onchain'] ?? [] as $oc) {
            if ($oc['type'] === 'v4pair') { $jobs['pair:' . $sym] = ['base' => strtolower($oc['base']), 'asset' => $sym, 'quotes' => ['USDG']]; }
        }
    }
    return $jobs;
}

function v4_discover(array &$S, array $cfg, array $jobs, ?float $ethUsd): void
{
    $v = $cfg['v4']; $pm = $v['pool_manager']; $now = time();
    $qa = v4_quote_addrs($v);
    $found = []; $rpcErr = []; $done = [];
    foreach ([$v['tiers1'], $v['tiers2']] as $tiers) {
        $cands = [];
        foreach ($jobs as $pid => $j) {
            if (isset($done[$pid])) { continue; }
            foreach ($j['quotes'] as $qs) {
                foreach ($tiers as $t) {
                    $key = v4_key($j['base'], $qa[$qs], (int)$t[0], (int)$t[1]);
                    $cands[] = ['pid' => $pid, 'qs' => $qs, 'key' => $key, 'id' => v4_pool_id($key)];
                }
            }
        }
        if (!$cands || over_budget()) { break; }
        $res = rpc_batch($S, $cfg, $v['chain'], array_map(function ($c) use ($pm, $v) { return call_extsload($pm, v4_slot($c['id'], (int)$v['pools_slot'])); }, $cands));
        $hits = [];
        foreach ($res as $i => $r) {
            $c = $cands[$i];
            if (!$r['ok']) { $rpcErr[$c['pid']] = true; continue; }
            $sq = sqrt_from_word($r['r']);
            if ($sq === null) { continue; }
            $c['sq'] = $sq; $hits[] = $c;
        }
        if ($hits) {
            $res2 = rpc_batch($S, $cfg, $v['chain'], array_map(function ($c) use ($pm, $v) { return call_extsload($pm, v4_slot($c['id'], (int)$v['pools_slot'], 3)); }, $hits));
            foreach ($hits as $i => $c) {
                $c['liq'] = $res2[$i]['ok'] ? liq_from_word($res2[$i]['r']) : null;
                if ($c['liq'] === null) { $rpcErr[$c['pid']] = true; }
                $found[$c['pid']][] = $c;
                                if (($c['liq'] ?? 0) > 0) { $dB0 = dec_of($S, $v['chain'], $jobs[$c['pid']]['base']); $dQ0 = dec_of($S, $v['chain'], $qa[$c['qs']]); if ($dB0 !== null && $dQ0 !== null) { [, $dq0] = v4_calc($c['sq'], $c['liq'], strtolower($c['key']['c0']) === strtolower($jobs[$c['pid']]['base']), $dB0, $dQ0); if ($dq0 * (quote_usd($cfg, $c['qs'], $ethUsd) ?? 0.0) >= (float)$v['min_depth_usd']) { $done[$c['pid']] = true; } }  }
            }
        }
    }
    foreach ($jobs as $pid => $j) {
        $best = null;
        foreach ($found[$pid] ?? [] as $c) {
            $dB = dec_of($S, $v['chain'], $j['base']); $dQ = dec_of($S, $v['chain'], $qa[$c['qs']]);
            if ($dB === null || $dQ === null) { $rpcErr[$pid] = true; continue; }
            [, $depthQ] = v4_calc($c['sq'], $c['liq'], strtolower($c['key']['c0']) === strtolower($j['base']), $dB, $dQ);
            $qu = quote_usd($cfg, $c['qs'], $ethUsd) ?? 0.0;
            $c['depth_usd'] = $depthQ * $qu;
            if ($best === null || $c['depth_usd'] > $best['depth_usd'] || ($c['depth_usd'] == $best['depth_usd'] && ($c['liq'] ?? 0) > ($best['liq'] ?? 0))) { $best = $c; }
        }
                if ($best) { $alts = []; foreach ($found[$pid] ?? [] as $c) { if (($c['liq'] ?? 0) > 0) { $alts[] = ['key' => $c['key'], 'qs' => $c['qs'], 'liq' => (float)$c['liq']]; } } $S['pools'][$pid] = ['key' => $best['key'], 'id' => $best['id'], 'qs' => $best['qs'], 'at' => $now, 'liq' => (float)$best['liq'], 'liq_t' => $now, 'alts' => array_slice($alts, 0, 8)]; }
        elseif (empty($rpcErr[$pid])) { $S['pools'][$pid] = ['neg' => $now]; }
    }
}

function v4_read(array &$S, array $cfg, array $jobs, int $now): void
{
    $v = $cfg['v4']; $pm = $v['pool_manager']; $qa = v4_quote_addrs($v);
    $calls = []; $meta = [];
    foreach ($jobs as $pid => $j) {
        $rec = $S['pools'][$pid] ?? null;
        if (!$rec || empty($rec['key']) || !src_due($S, $cfg, $j['asset'], 'v4pool', $now)) { continue; }
        $calls[] = call_extsload($pm, v4_slot($rec['id'], (int)$v['pools_slot'])); $meta[] = [$pid, 'p'];
        if ($now - (int)($rec['liq_t'] ?? 0) >= (int)$v['liq_ttl']) { $calls[] = call_extsload($pm, v4_slot($rec['id'], (int)$v['pools_slot'], 3)); $meta[] = [$pid, 'l']; }
    }
    if (!$calls) { return; }
    $by = [];
    foreach (rpc_batch($S, $cfg, $v['chain'], $calls) as $i => $r) { $by[$meta[$i][0]][$meta[$i][1]] = $r; }
    foreach ($by as $pid => $x) {
        $j = $jobs[$pid]; $rec = $S['pools'][$pid]; $asset = $j['asset'];
        if (!isset($x['p']) || !$x['p']['ok']) { src_fail($S, $cfg, $asset, 'v4pool', 'rpc: ' . ($x['p']['e'] ?? '?')); continue; }
        $sq = sqrt_from_word($x['p']['r']);
        if ($sq === null) { $S['pools'][$pid] = ['neg' => $now]; src_fail($S, $cfg, $asset, 'v4pool', 'pool sumiu (sqrtPrice 0)'); continue; }
        if (isset($x['l']) && $x['l']['ok'] && ($l = liq_from_word($x['l']['r'])) !== null) { $S['pools'][$pid]['liq'] = $l; $S['pools'][$pid]['liq_t'] = $now; $rec['liq'] = $l; }
        $dB = dec_of($S, $v['chain'], $j['base']); $dQ = dec_of($S, $v['chain'], $qa[$rec['qs']]);
        if ($dB === null || $dQ === null) { src_fail($S, $cfg, $asset, 'v4pool', 'decimals desconhecidos'); continue; }
        [$p, $depthQ] = v4_calc($sq, (float)$rec['liq'], strtolower($rec['key']['c0']) === strtolower($j['base']), $dB, $dQ);
        if (!valid_price($p)) { src_fail($S, $cfg, $asset, 'v4pool', 'preço inválido do pool'); continue; }
        src_ok($S, $asset, 'v4pool', $p, ['qs' => $rec['qs'], 'dq' => $depthQ, 'fee' => $rec['key']['fee']]);
    }
}

/* ════════════════════════════ 9b. UNISWAP V3 (getPool + slot0 + liquidity) ════════════════════════════ */

/** Cotações aceitas nos pools V3/V2: USDG, WETH e as stablecoins extras do config (extra_quotes). */
function pool_quote_addrs(array $cfg): array
{
    $q = ['USDG' => strtolower($cfg['v4']['usdg']), 'WETH' => strtolower($cfg['v4']['weth'])];
    foreach ($cfg['extra_quotes'] ?? [] as $qs => $e) { if (!empty($e['address'])) { $q[(string)$qs] = strtolower((string)$e['address']); } }
    return $q;
}
function v3_quote_addrs(array $cfg): array { return pool_quote_addrs($cfg); }

/** sqrtPriceX96 = primeira palavra do slot0() (7 palavras). null se o pool não foi inicializado. */
function v3_sqrt_from_slot0($w): ?float
{
    if (!is_string($w) || !preg_match('/^0x[0-9a-f]{64,}$/i', $w)) { return null; }
    $h = substr($w, 26, 40);                               // 160 bits baixos da 1ª palavra
    if (trim($h, '0') === '') { return null; }
    return (float)hexdec($h) / pow(2, 96);
}

/** Endereço devolvido por getPool/getPair; null = não existe (endereço zero). */
function addr_from_word($w): ?string
{
    if (!is_string($w) || !preg_match('/^0x[0-9a-f]{64}$/i', $w)) { return null; }
    $a = '0x' . strtolower(substr($w, -40));
    return $a === PC_NATIVE ? null : $a;
}

/** N-ésima palavra de 32 bytes do retorno de uma eth_call, como float (usa os `$hexDigits` baixos). */
function word_f($w, int $i, int $hexDigits = 48): ?float
{
    if (!is_string($w) || !preg_match('/^0x[0-9a-f]*$/i', $w)) { return null; }
    $h = substr($w, 2 + 64 * $i, 64);
    if (strlen($h) < 64) { return null; }
    $h = ltrim(substr($h, 64 - $hexDigits), '0');
    return $h === '' ? 0.0 : (float)hexdec($h);
}

/** Saldo ERC-20 do pool: eth_call balanceOf(pool) no contrato do token. */
function call_balance_of(string $token, string $holder): array { return call_eth_call($token, '0x' . selector('balanceOf(address)') . p32($holder)); }

/** Liquidez TOTAL do pool em unidades da cotação (saldo da cotação + saldo da base × preço) — o que o explorer mostra. */
function pool_tvl_quote(float $balQ, float $balB, float $pQuotePerBase, int $dB, int $dQ): float
{
    return $balQ / pow(10, $dQ) + ($balB / pow(10, $dB)) * $pQuotePerBase;
}

/** Falha "de infraestrutura" (RPC não respondeu: tentar de novo depois) × resposta definitiva (revert etc.). */
function rpc_unsure(array $r): bool { return !$r['ok'] && ($r['e'] ?? '') === 'not_attempted'; }

function v3_discover(array &$S, array $cfg, array $jobs, ?float $ethUsd): void
{
    $c3 = $cfg['v3']; $chain = $cfg['v4']['chain']; $now = time();
    $qa = pool_quote_addrs($cfg);
    $cands = [];
    foreach ($jobs as $pid => $j) {
        foreach ($qa as $qs => $qaddr) { foreach ($c3['fees'] as $fee) { $cands[] = ['pid' => $pid, 'qs' => $qs, 'fee' => (int)$fee]; } }
    }
    if (!$cands || over_budget()) { return; }
    $sel = selector('getPool(address,address,uint24)');
    $res = rpc_batch($S, $cfg, $chain, array_map(function ($c) use ($c3, $jobs, $qa, $sel) {
        return call_eth_call($c3['factory'], '0x' . $sel . p32($jobs[$c['pid']]['base']) . p32($qa[$c['qs']]) . p32(dechex($c['fee'])));
    }, $cands));
    $rpcErr = []; $hits = [];
    foreach ($res as $i => $r) {
        $c = $cands[$i];
        if (!$r['ok']) { if (rpc_unsure($r)) { $rpcErr[$c['pid']] = true; } continue; }
        $a = addr_from_word($r['r']);
        if ($a === null) { continue; }
        $c['addr'] = $a; $hits[] = $c;
    }
    $found = [];
    if ($hits) {
        $calls = [];
        foreach ($hits as $c) {   // 4 leituras por pool: slot0, liquidity (faixa atual) e os dois saldos (liquidez total)
            $base = $jobs[$c['pid']]['base'];
            $calls[] = call_eth_call($c['addr'], '0x' . selector('slot0()'));
            $calls[] = call_eth_call($c['addr'], '0x' . selector('liquidity()'));
            $calls[] = call_balance_of($base, $c['addr']);
            $calls[] = call_balance_of($qa[$c['qs']], $c['addr']);
        }
        $res2 = rpc_batch($S, $cfg, $chain, $calls);
        foreach ($hits as $k => $c) {
            $rs = $res2[4 * $k]; $rl = $res2[4 * $k + 1]; $rb = $res2[4 * $k + 2]; $rq = $res2[4 * $k + 3];
            if (!$rs['ok'] || !$rl['ok']) { if (rpc_unsure($rs) || rpc_unsure($rl)) { $rpcErr[$c['pid']] = true; } continue; }
            $sq = v3_sqrt_from_slot0($rs['r']);
            $liq = liq_from_word($rl['r']);
            if ($sq === null || $liq === null) { continue; }      // pool criado mas não inicializado
            $c['sq'] = $sq; $c['liq'] = $liq;
            $c['balB'] = $rb['ok'] ? word_f($rb['r'], 0) : null;
            $c['balQ'] = $rq['ok'] ? word_f($rq['r'], 0) : null;
            $found[$c['pid']][] = $c;
        }
    }
    foreach ($jobs as $pid => $j) {
        $best = null;
        foreach ($found[$pid] ?? [] as $c) {
            $dB = dec_of($S, $chain, $j['base']); $dQ = dec_of($S, $chain, $qa[$c['qs']]);
            if ($dB === null || $dQ === null) { $rpcErr[$pid] = true; continue; }
            $b0 = strcmp(strtolower($j['base']), $qa[$c['qs']]) < 0;      // token0 = menor endereço
            [$pq, $inr] = v4_calc($c['sq'], $c['liq'], $b0, $dB, $dQ);
            $tvl = ($c['balB'] !== null && $c['balQ'] !== null) ? pool_tvl_quote($c['balQ'], $c['balB'], $pq, $dB, $dQ) : $inr;
            $c['b0'] = $b0;
            $c['score'] = $tvl * (quote_usd($cfg, $c['qs'], $ethUsd) ?? 0.0);   // liquidez total (a virtual da faixa infla muito)
            if ($best === null || $c['score'] > $best['score'] || ($c['score'] == $best['score'] && $c['liq'] > $best['liq'])) { $best = $c; }
        }
               if ($best) { $alts = []; foreach ($found[$pid] ?? [] as $c) { if (($c['liq'] ?? 0) > 0) { $alts[] = ['qs' => $c['qs'], 'fee' => $c['fee']]; } } $S['pools3'][$pid] = ['addr' => $best['addr'], 'qs' => $best['qs'], 'fee' => $best['fee'], 'b0' => $best['b0'], 'at' => $now, 'liq' => (float)$best['liq'], 'liq_t' => $now, 'balB' => $best['balB'], 'balQ' => $best['balQ'], 'alts' => array_slice($alts, 0, 8)]; }
        elseif (empty($rpcErr[$pid])) { $S['pools3'][$pid] = ['neg' => $now]; }
    }
}

function v3_read(array &$S, array $cfg, array $jobs, int $now): void
{
    $chain = $cfg['v4']['chain']; $qa = pool_quote_addrs($cfg);
    $calls = []; $meta = [];
    foreach ($jobs as $pid => $j) {
        $rec = $S['pools3'][$pid] ?? null;
        if (!$rec || empty($rec['addr']) || !src_due($S, $cfg, $j['asset'], 'v3pool', $now)) { continue; }
        $calls[] = call_eth_call($rec['addr'], '0x' . selector('slot0()')); $meta[] = [$pid, 'p'];
        if ($now - (int)($rec['liq_t'] ?? 0) >= (int)$cfg['v4']['liq_ttl']) {
            $calls[] = call_eth_call($rec['addr'], '0x' . selector('liquidity()')); $meta[] = [$pid, 'l'];
            $calls[] = call_balance_of($j['base'], $rec['addr']); $meta[] = [$pid, 'b'];
            $calls[] = call_balance_of($qa[$rec['qs']] ?? PC_NATIVE, $rec['addr']); $meta[] = [$pid, 'q'];
        }
    }
    if (!$calls) { return; }
    $by = [];
    foreach (rpc_batch($S, $cfg, $chain, $calls) as $i => $r) { $by[$meta[$i][0]][$meta[$i][1]] = $r; }
    foreach ($by as $pid => $x) {
        $j = $jobs[$pid]; $rec = $S['pools3'][$pid]; $asset = $j['asset'];
        if (!isset($x['p']) || !$x['p']['ok']) { src_fail($S, $cfg, $asset, 'v3pool', 'rpc: ' . ($x['p']['e'] ?? '?')); continue; }
        $sq = v3_sqrt_from_slot0($x['p']['r']);
        if ($sq === null) { $S['pools3'][$pid] = ['neg' => $now]; src_fail($S, $cfg, $asset, 'v3pool', 'pool sem preço (sqrtPrice 0)'); continue; }
        if (isset($x['l']) && $x['l']['ok'] && ($l = liq_from_word($x['l']['r'])) !== null) {
            $S['pools3'][$pid]['liq'] = $l; $S['pools3'][$pid]['liq_t'] = $now; $rec['liq'] = $l;
            if (isset($x['b']) && $x['b']['ok'] && ($bb = word_f($x['b']['r'], 0)) !== null) { $S['pools3'][$pid]['balB'] = $bb; $rec['balB'] = $bb; }
            if (isset($x['q']) && $x['q']['ok'] && ($bq = word_f($x['q']['r'], 0)) !== null) { $S['pools3'][$pid]['balQ'] = $bq; $rec['balQ'] = $bq; }
        }
        $dB = dec_of($S, $chain, $j['base']); $dQ = dec_of($S, $chain, $qa[$rec['qs']] ?? PC_NATIVE);
        if ($dB === null || $dQ === null) { src_fail($S, $cfg, $asset, 'v3pool', 'decimals desconhecidos'); continue; }
        [$p, $inr] = v4_calc($sq, (float)$rec['liq'], (bool)$rec['b0'], $dB, $dQ);
        if (!valid_price($p)) { src_fail($S, $cfg, $asset, 'v3pool', 'preço inválido do pool'); continue; }
        $tvl = (isset($rec['balB'], $rec['balQ']) && $rec['balB'] !== null && $rec['balQ'] !== null) ? pool_tvl_quote((float)$rec['balQ'], (float)$rec['balB'], $p, $dB, $dQ) : $inr;
        src_ok($S, $asset, 'v3pool', $p, ['qs' => $rec['qs'], 'dq' => $tvl, 'inr' => $inr, 'fee' => $rec['fee']]);
    }
}

/* ── Uniswap V2: getPair + getReserves (taxa fixa 0,3%) ── */
function v2_discover(array &$S, array $cfg, array $jobs, ?float $ethUsd): void
{
    $c2 = $cfg['v2']; $chain = $cfg['v4']['chain']; $now = time();
    $qa = pool_quote_addrs($cfg);
    $cands = [];
    foreach ($jobs as $pid => $j) { foreach ($qa as $qs => $qaddr) { $cands[] = ['pid' => $pid, 'qs' => $qs]; } }
    if (!$cands || over_budget()) { return; }
    $sel = selector('getPair(address,address)');
    $res = rpc_batch($S, $cfg, $chain, array_map(function ($c) use ($c2, $jobs, $qa, $sel) {
        return call_eth_call($c2['factory'], '0x' . $sel . p32($jobs[$c['pid']]['base']) . p32($qa[$c['qs']]));
    }, $cands));
    $rpcErr = []; $hits = [];
    foreach ($res as $i => $r) {
        $c = $cands[$i];
        if (!$r['ok']) { if (rpc_unsure($r)) { $rpcErr[$c['pid']] = true; } continue; }
        $a = addr_from_word($r['r']);
        if ($a === null) { continue; }
        $c['addr'] = $a; $hits[] = $c;
    }
    $found = [];
    if ($hits) {
        $res2 = rpc_batch($S, $cfg, $chain, array_map(function ($c) { return call_eth_call($c['addr'], '0x' . selector('getReserves()')); }, $hits));
        foreach ($hits as $k => $c) {
            $r = $res2[$k];
            if (!$r['ok']) { if (rpc_unsure($r)) { $rpcErr[$c['pid']] = true; } continue; }
            $r0 = word_f($r['r'], 0, 28); $r1 = word_f($r['r'], 1, 28);
            if ($r0 === null || $r1 === null || $r0 <= 0 || $r1 <= 0) { continue; }      // par criado sem liquidez
            $c['r0'] = $r0; $c['r1'] = $r1;
            $found[$c['pid']][] = $c;
        }
    }
    foreach ($jobs as $pid => $j) {
        $best = null;
        foreach ($found[$pid] ?? [] as $c) {
            $dB = dec_of($S, $chain, $j['base']); $dQ = dec_of($S, $chain, $qa[$c['qs']]);
            if ($dB === null || $dQ === null) { $rpcErr[$pid] = true; continue; }
            $b0 = strcmp(strtolower($j['base']), $qa[$c['qs']]) < 0;
            $rB = $b0 ? $c['r0'] : $c['r1']; $rQ = $b0 ? $c['r1'] : $c['r0'];
            $c['b0'] = $b0; $c['rB'] = $rB; $c['rQ'] = $rQ;
            $c['score'] = 2 * $rQ / pow(10, $dQ) * (quote_usd($cfg, $c['qs'], $ethUsd) ?? 0.0);
            if ($best === null || $c['score'] > $best['score']) { $best = $c; }
        }
        if ($best) { $S['pools2'][$pid] = ['addr' => $best['addr'], 'qs' => $best['qs'], 'b0' => $best['b0'], 'at' => $now, 'rB' => $best['rB'], 'rQ' => $best['rQ']]; }
        elseif (empty($rpcErr[$pid])) { $S['pools2'][$pid] = ['neg' => $now]; }
    }
}

function v2_read(array &$S, array $cfg, array $jobs, int $now): void
{
    $chain = $cfg['v4']['chain']; $qa = pool_quote_addrs($cfg);
    $calls = []; $pids = [];
    foreach ($jobs as $pid => $j) {
        $rec = $S['pools2'][$pid] ?? null;
        if (!$rec || empty($rec['addr']) || !src_due($S, $cfg, $j['asset'], 'v2pool', $now)) { continue; }
        $calls[] = call_eth_call($rec['addr'], '0x' . selector('getReserves()')); $pids[] = $pid;
    }
    if (!$calls) { return; }
    foreach (rpc_batch($S, $cfg, $chain, $calls) as $i => $r) {
        $pid = $pids[$i]; $j = $jobs[$pid]; $rec = $S['pools2'][$pid]; $asset = $j['asset'];
        if (!$r['ok']) { src_fail($S, $cfg, $asset, 'v2pool', 'rpc: ' . ($r['e'] ?? '?')); continue; }
        $r0 = word_f($r['r'], 0, 28); $r1 = word_f($r['r'], 1, 28);
        if ($r0 === null || $r1 === null || $r0 <= 0 || $r1 <= 0) { src_fail($S, $cfg, $asset, 'v2pool', 'par sem reservas'); continue; }
        $dB = dec_of($S, $chain, $j['base']); $dQ = dec_of($S, $chain, $qa[$rec['qs']] ?? PC_NATIVE);
        if ($dB === null || $dQ === null) { src_fail($S, $cfg, $asset, 'v2pool', 'decimals desconhecidos'); continue; }
        $rB = $rec['b0'] ? $r0 : $r1; $rQ = $rec['b0'] ? $r1 : $r0;
        $p = ($rQ / pow(10, $dQ)) / ($rB / pow(10, $dB));
        if (!valid_price($p)) { src_fail($S, $cfg, $asset, 'v2pool', 'preço inválido do par'); continue; }
        $tvl = 2 * $rQ / pow(10, $dQ);
        src_ok($S, $asset, 'v2pool', $p, ['qs' => $rec['qs'], 'dq' => $tvl, 'inr' => $tvl, 'fee' => 3000]);
    }
}

/* ════════════════════════════ DIAGNÓSTICO: todos os pools de um token ════════════════════════════ */

/** Texto de um retorno ABI `string` (symbol()/name()); null se não decodificar. */
function abi_string($w): ?string
{
    if (!is_string($w) || !preg_match('/^0x[0-9a-f]+$/i', $w)) { return null; }
    $h = substr($w, 2);
    if (strlen($h) === 64) { return preg_replace('/[^\x20-\x7e]/', '', (string)hex2bin($h)) ?: null; }       // bytes32
    if (strlen($h) < 128) { return null; }
    $len = (int)hexdec(substr($h, 64, 64));
    if ($len <= 0 || $len > 64 || strlen($h) < 128 + $len * 2) { return null; }
    $t = hex2bin(substr($h, 128, $len * 2));
    return $t === false ? null : preg_replace('/[^\x20-\x7e]/', '', $t);
}

function diag_token(array &$S, array $cfg, string $symIn): array
{
    $GLOBALS['pc_t0'] = microtime(true); $GLOBALS['pc_budget'] = 40.0;
    $sym = null;
    foreach ($cfg['tokens'] as $k => $t) { if (strcasecmp($k, $symIn) === 0) { $sym = $k; break; } }
    if ($sym === null) { return ['ok' => false, 'error' => 'símbolo não encontrado no config: ' . $symIn]; }
    $chain = $cfg['v4']['chain']; $base = strtolower($cfg['tokens'][$sym]['address']);
    $qa = pool_quote_addrs($cfg); $min = (float)$cfg['v4']['min_depth_usd'];
    need_decimals($S, $cfg, $chain, array_merge([$base], array_values($qa)));
    $dB = dec_of($S, $chain, $base);
    $ethUsd = isset($S['last']['ETH']['usd']) ? (float)$S['last']['ETH']['usd'] : null;
    $out = ['ok' => true, 'symbol' => $sym, 'address' => $base, 'decimals' => $dB, 'min_depth_usd' => $min, 'eth_usd' => $ethUsd,
            'quotes_tried' => $qa, 'v3' => [], 'v2' => [], 'v4' => $S['pools']['tok:' . $base] ?? null, 'logs' => ['v3' => [], 'v2' => [], 'errors' => []]];

    // V3: cada cotação × cada fee
    $cands = [];
    foreach ($qa as $qs => $qaddr) { foreach ($cfg['v3']['fees'] as $fee) { $cands[] = [$qs, (int)$fee]; } }
    $sel = selector('getPool(address,address,uint24)');
    $r1 = rpc_batch($S, $cfg, $chain, array_map(function ($c) use ($cfg, $base, $qa, $sel) {
        return call_eth_call($cfg['v3']['factory'], '0x' . $sel . p32($base) . p32($qa[$c[0]]) . p32(dechex($c[1])));
    }, $cands));
    $hits = [];
    foreach ($r1 as $i => $r) {
        if (!$r['ok']) { $out['v3'][] = ['quote' => $cands[$i][0], 'fee' => $cands[$i][1], 'status' => 'erro RPC: ' . ($r['e'] ?? '?')]; continue; }
        $a = addr_from_word($r['r']); if ($a === null) { continue; }
        $hits[] = ['qs' => $cands[$i][0], 'fee' => $cands[$i][1], 'addr' => $a];
    }
    if ($hits) {
        $calls = [];
        foreach ($hits as $h) {
            $calls[] = call_eth_call($h['addr'], '0x' . selector('slot0()')); $calls[] = call_eth_call($h['addr'], '0x' . selector('liquidity()'));
            $calls[] = call_balance_of($base, $h['addr']); $calls[] = call_balance_of($qa[$h['qs']], $h['addr']);
        }
        $r2 = rpc_batch($S, $cfg, $chain, $calls);
        foreach ($hits as $k => $h) {
            $dQ = dec_of($S, $chain, $qa[$h['qs']]); $qu = quote_usd($cfg, $h['qs'], $ethUsd);
            $row = ['quote' => $h['qs'], 'fee' => $h['fee'], 'pool' => $h['addr']];
            $sq = $r2[4 * $k]['ok'] ? v3_sqrt_from_slot0($r2[4 * $k]['r']) : null;
            $liq = $r2[4 * $k + 1]['ok'] ? liq_from_word($r2[4 * $k + 1]['r']) : null;
            $bB = $r2[4 * $k + 2]['ok'] ? word_f($r2[4 * $k + 2]['r'], 0) : null; $bQ = $r2[4 * $k + 3]['ok'] ? word_f($r2[4 * $k + 3]['r'], 0) : null;
            if ($sq === null) { $row['status'] = 'pool criado mas NÃO inicializado (sem preço)'; $out['v3'][] = $row; continue; }
            if ($dB === null || $dQ === null) { $row['status'] = 'decimals desconhecidos'; $out['v3'][] = $row; continue; }
            [$pq, $inr] = v4_calc($sq, $liq, strcmp($base, $qa[$h['qs']]) < 0, $dB, $dQ);
            $tvl = ($bB !== null && $bQ !== null) ? pool_tvl_quote($bQ, $bB, $pq, $dB, $dQ) : null;
            $row += ['price_in_quote' => $pq, 'price_usd' => $qu === null ? null : $pq * $qu, 'in_range_liquidity' => $liq,
                     'in_range_usd' => $qu === null ? null : round($inr * $qu, 2), 'balance_token' => $bB === null ? null : $bB / pow(10, $dB),
                     'balance_quote' => $bQ === null ? null : $bQ / pow(10, $dQ), 'total_usd' => ($tvl === null || $qu === null) ? null : round($tvl * $qu, 2)];
            $d = $row['total_usd'] ?? $row['in_range_usd'];
            $row['status'] = $qu === null ? 'cotação sem preço em USD (adicione em extra_quotes se for stablecoin)'
                : ($d !== null && $d >= $min ? 'OK (liquidez total ≥ mínimo)' : 'RASO: liquidez total abaixo do mínimo de US$ ' . $min)
                . (($row['in_range_usd'] ?? 0) < $min && ($d ?? 0) >= $min ? ' · atenção: pouca liquidez na faixa de preço atual' : '');
            $out['v3'][] = $row;
        }
    }

    // V2: cada cotação
    $sel2 = selector('getPair(address,address)');
    $r3 = rpc_batch($S, $cfg, $chain, array_map(function ($qs) use ($cfg, $base, $qa, $sel2) {
        return call_eth_call($cfg['v2']['factory'], '0x' . $sel2 . p32($base) . p32($qa[$qs]));
    }, array_keys($qa)));
    $qsList = array_keys($qa); $h2 = [];
    foreach ($r3 as $i => $r) { if ($r['ok'] && ($a = addr_from_word($r['r'])) !== null) { $h2[] = ['qs' => $qsList[$i], 'addr' => $a]; } }
    if ($h2) {
        $r4 = rpc_batch($S, $cfg, $chain, array_map(function ($h) { return call_eth_call($h['addr'], '0x' . selector('getReserves()')); }, $h2));
        foreach ($h2 as $k => $h) {
            $dQ = dec_of($S, $chain, $qa[$h['qs']]); $qu = quote_usd($cfg, $h['qs'], $ethUsd);
            $row = ['quote' => $h['qs'], 'pair' => $h['addr']];
            $r0 = $r4[$k]['ok'] ? word_f($r4[$k]['r'], 0, 28) : null; $r1v = $r4[$k]['ok'] ? word_f($r4[$k]['r'], 1, 28) : null;
            if (!$r0 || !$r1v || $dB === null || $dQ === null) { $row['status'] = 'par criado SEM reservas'; $out['v2'][] = $row; continue; }
            $b0 = strcmp($base, $qa[$h['qs']]) < 0; $rB = $b0 ? $r0 : $r1v; $rQ = $b0 ? $r1v : $r0;
            $pq = ($rQ / pow(10, $dQ)) / ($rB / pow(10, $dB));
            $tvl = $qu === null ? null : round(2 * $rQ / pow(10, $dQ) * $qu, 2);
            $row += ['reserve_token' => $rB / pow(10, $dB), 'reserve_quote' => $rQ / pow(10, $dQ), 'price_in_quote' => $pq, 'price_usd' => $qu === null ? null : $pq * $qu, 'total_usd' => $tvl];
            $row['status'] = $tvl === null ? 'cotação sem preço em USD' : ($tvl >= $min ? 'OK (liquidez total ≥ mínimo)' : 'RASO: liquidez abaixo do mínimo de US$ ' . $min);
            $out['v2'][] = $row;
        }
    }

    // Logs de criação: acha pools contra QUALQUER outro token (inclusive os que não estão nas cotações aceitas)
    $evV3 = '0x' . keccak256_hex('PoolCreated(address,address,uint24,int24,address)'); $evV2 = '0x' . keccak256_hex('PairCreated(address,address,address,uint256)');
    $tt = '0x' . p32($base);
    $bn = rpc_batch($S, $cfg, $chain, [['m' => 'eth_blockNumber', 'p' => []]]);
    $latest = ($bn[0]['ok'] && is_string($bn[0]['r'])) ? (int)hexdec($bn[0]['r']) : 0;
    $filters = [[$cfg['v3']['factory'], [$evV3, $tt]], [$cfg['v3']['factory'], [$evV3, null, $tt]], [$cfg['v2']['factory'], [$evV2, $tt]], [$cfg['v2']['factory'], [$evV2, null, $tt]]];
    $calls = []; $kinds = [];
    for ($from = 0; $from <= $latest; $from += 9900000) {
        $to = min($latest, $from + 9899999);
        foreach ($filters as $fi => $f) { $calls[] = ['m' => 'eth_getLogs', 'p' => [['fromBlock' => '0x' . dechex($from), 'toBlock' => '0x' . dechex($to), 'address' => $f[0], 'topics' => $f[1]]]]; $kinds[] = $fi; }
    }
    $lg0 = $latest > 0 ? rpc_batch($S, $cfg, $chain, $calls) : [];
    $lg = [];
    foreach ($lg0 as $i => $r) { $k = $kinds[$i]; $lg[$k] = $lg[$k] ?? ['ok' => true, 'r' => [], 'e' => null]; if (!$r['ok'] || !is_array($r['r'])) { $lg[$k]['ok'] = false; $lg[$k]['e'] = $r['e'] ?? 'sem resposta'; } else { $lg[$k]['r'] = array_merge($lg[$k]['r'], $r['r']); } }
    ksort($lg);
    if ($latest === 0) { $out['logs']['errors'][] = 'não consegui ler o bloco atual (eth_blockNumber)'; }
    $other = [];
    foreach ($lg as $i => $r) {
        $isV3 = $i < 2;
        if (!$r['ok'] || !is_array($r['r'])) { $out['logs']['errors'][] = ($isV3 ? 'V3' : 'V2') . ' getLogs: ' . ($r['e'] ?? 'sem resposta') . ' (o RPC pode limitar o intervalo de blocos)'; continue; }
        foreach ($r['r'] as $lgItem) {
            $tp = $lgItem['topics'] ?? []; if (count($tp) < 3) { continue; }
            $t0 = '0x' . substr($tp[1], -40); $t1 = '0x' . substr($tp[2], -40);
            $o = strtolower($t0) === $base ? strtolower($t1) : strtolower($t0);
            $d = (string)($lgItem['data'] ?? '');
            if ($isV3) { $pool = '0x' . substr($d, -40); $row = ['pool' => $pool, 'fee' => (int)hexdec(substr($tp[3] ?? '0x0', -6)), 'other' => $o]; $out['logs']['v3'][] = $row; }
            else { $pair = '0x' . substr($d, 2 + 24, 40); $row = ['pair' => $pair, 'other' => $o]; $out['logs']['v2'][] = $row; }
            $other[$o] = true;
        }
    }
    if ($other) {
        $names = [];
        foreach (array_keys($other) as $o) { $names[] = $o; }
        $rs = rpc_batch($S, $cfg, $chain, array_map(function ($o) { return call_eth_call($o, '0x' . selector('symbol()')); }, $names));
        $sy = [];
        foreach ($names as $i => $o) { $sy[$o] = $rs[$i]['ok'] ? abi_string($rs[$i]['r']) : null; }
        $known = array_flip(array_map('strtolower', array_values($qa)));
        foreach (['v3', 'v2'] as $v) {
            foreach ($out['logs'][$v] as $k => $row) {
                $o = $row['other'];
                $out['logs'][$v][$k]['other_symbol'] = $sy[$o] ?? null;
                $out['logs'][$v][$k]['quote_aceita'] = isset($known[$o]);
                foreach ($cfg['tokens'] as $ts => $tt2) { if ($tt2['address'] === $o) { $out['logs'][$v][$k]['other_symbol'] = $ts . ' (stock token)'; } }
            }
        }
    }
    $out['selected'] = $S['out']['prices'][$sym] ?? null;
    return $out;
}

/* ════════════════════════════ 10. REFERÊNCIAS DAS AÇÕES (Stooq, Yahoo) ════════════════════════════ */

/**
 * Agrupa por ticker de referência (NVDA e aNVDA compartilham a mesma cotação → 1 consulta só).
 * Stooq aceita vários tickers por requisição (separados por "+"); o Yahoo é 1 requisição por ticker, então é limitado por atualização.
 */
function phase_refs(array &$S, array $cfg, array $syms, int $now): void
{
    $ep = $cfg['endpoints'];

    // ref (ticker em maiúsculas) → símbolos que usam essa referência e estão "due" no Stooq
    $due = [];
    foreach ($syms as $s) {
        $ref = $cfg['tokens'][$s]['ref'] ?? null;
        if (!empty($ref) && src_due($S, $cfg, $s, 'stooq', $now)) { $due[strtoupper((string)$ref)][] = $s; }
    }
    if ($due) {
        $chunks = array_chunk(array_keys($due), max(1, (int)$cfg['stooq_chunk']));
        $reqs = [];
        foreach ($chunks as $i => $refs) {
            $q = implode('+', array_map(function ($r) { return rawurlencode(strtolower($r) . '.us'); }, $refs));
            $sk = (string)($cfg['keys']['stooq'] ?? '');   // desde 03/2026 o Stooq exige apikey (stooq.com/q/d/?s=spy.us&get_apikey)
            $reqs['c' . $i] = ['urls' => [$ep['stooq'] . '/q/l/?f=sd2t2c&h&e=csv&s=' . $q . ($sk !== '' ? '&apikey=' . rawurlencode($sk) : '')]];
        }
        foreach (http_multi($reqs, $cfg) as $id => $r) {
            $px = [];
            if (http_ok($r)) {
                foreach (preg_split('/\r?\n/', trim((string)$r['body'])) as $ln) {
                    $c = str_getcsv($ln);
                    if (count($c) >= 4 && is_numeric($c[3]) && (float)$c[3] > 0) {
                        $px[strtoupper((string)preg_replace('/\.US$/i', '', (string)$c[0]))] = (float)$c[3];
                    }
                }
            }
            foreach ($chunks[(int)substr($id, 1)] as $ref) {
                foreach ($due[$ref] as $s) {
                    if (isset($px[$ref]) && valid_price($px[$ref])) { src_ok($S, $s, 'stooq', $px[$ref]); }
                    else { src_fail($S, $cfg, $s, 'stooq', http_ok($r) ? (stripos((string)$r['body'], '<html') !== false ? 'Stooq exige apikey (keys.stooq)' : 'sem cotação') : http_why($r)); }
                }
            }
        }
    }

    // Finnhub (opcional: chave grátis em finnhub.io, vai em keys.finnhub): 1 requisição por ticker, só para quem não tem Stooq utilizável
    $fk = (string)($cfg['keys']['finnhub'] ?? '');
    if ($fk !== '') {
        $dueF = [];
        foreach ($syms as $s) {
            $ref = $cfg['tokens'][$s]['ref'] ?? null;
            if (!empty($ref) && !usable($S, $cfg, $s, 'stooq', $now) && src_due($S, $cfg, $s, 'finnhub', $now)) { $dueF[strtoupper((string)$ref)][] = $s; }
        }
        if ($dueF) {
            $reqs = [];
            foreach (array_slice(array_keys($dueF), 0, max(1, (int)($cfg['finnhub_per_run'] ?? 40))) as $ref) {
                $reqs[$ref] = ['urls' => [$ep['finnhub'] . '/quote?symbol=' . rawurlencode((string)$ref)], 'headers' => ['X-Finnhub-Token: ' . $fk]];
            }
            foreach (http_multi($reqs, $cfg) as $ref => $r) {
                $ref = (string)$ref;
                $j = http_ok($r) ? json_decode((string)$r['body'], true) : null;
                $p = is_array($j) ? ($j['c'] ?? null) : null;
                foreach ($dueF[$ref] as $s) {
                    if (is_numeric($p) && valid_price((float)$p)) { src_ok($S, $s, 'finnhub', (float)$p); }
                    else { src_fail($S, $cfg, $s, 'finnhub', http_ok($r) ? 'sem preço' : http_why($r)); }
                }
            }
        }
    }

    // Yahoo: só para quem não tem Stooq (nem Finnhub) utilizável; os mais "atrasados" primeiro; teto por atualização
    $dueY = [];
    foreach ($syms as $s) {
        $ref = $cfg['tokens'][$s]['ref'] ?? null;
        if (!empty($ref) && !usable($S, $cfg, $s, 'stooq', $now) && !usable($S, $cfg, $s, 'finnhub', $now) && src_due($S, $cfg, $s, 'yahoo', $now)) { $dueY[strtoupper((string)$ref)][] = $s; }
    }
    if ($dueY) {
        $age = function (string $ref) use ($dueY, $S) {
            $m = PHP_INT_MAX;
            foreach ($dueY[$ref] as $s) { $m = min($m, (int)($S['q'][$s]['yahoo']['tried'] ?? 0)); }
            return $m;
        };
        $refs = array_keys($dueY);
        usort($refs, function ($a, $b) use ($age) { return $age($a) <=> $age($b); });
        $refs = array_slice($refs, 0, max(1, (int)$cfg['yahoo_per_run']));
        $reqs = [];
        foreach ($refs as $ref) {   // query1 e, se falhar, o espelho query2; UA de navegador (o Yahoo costuma barrar clientes "compatible; bot")
            $path = '/v8/finance/chart/' . rawurlencode($ref) . '?range=1d&interval=1d';
            $reqs[$ref] = ['urls' => [$ep['yahoo'] . $path, ($ep['yahoo2'] ?? $ep['yahoo']) . $path], 'headers' => ['User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept-Language: en-US,en;q=0.9']];
        }
        foreach (http_multi($reqs, $cfg) as $ref => $r) {
            $ref = (string)$ref;
            $j = http_ok($r) ? json_decode((string)$r['body'], true) : null;
            $p = is_array($j) ? ($j['chart']['result'][0]['meta']['regularMarketPrice'] ?? null) : null;
            foreach ($dueY[$ref] as $s) {
                if (valid_price($p)) { src_ok($S, $s, 'yahoo', (float)$p); }
                else { src_fail($S, $cfg, $s, 'yahoo', http_ok($r) ? 'sem preço' : http_why($r)); }
            }
        }
    }
}
/** CoinGecko por endereço de contrato (plataforma "robinhood"): referência para tokens sem pool utilizável. */
function phase_cgaddr(array &$S, array $cfg, array $syms, int $now): void
{
    $due = [];
    foreach ($syms as $s) { if (src_due($S, $cfg, $s, 'cgaddr', $now)) { $due[] = $s; } }
    if (!$due) { return; }
    $size = max(1, (int)($S['cgchunk'] ?? ($cfg['cg_addr_chunk'] ?? 30)));
    $chunks = array_chunk($due, $size);
    $h = cg_headers($cfg);
    $reqs = [];
    foreach ($chunks as $i => $ch) {
        $addrs = array_map(function ($s) use ($cfg) { return $cfg['tokens'][$s]['address']; }, $ch);
        $reqs['c' . $i] = ['urls' => [$cfg['endpoints']['coingecko'] . '/simple/token_price/robinhood?vs_currencies=usd&contract_addresses=' . implode(',', $addrs)], 'headers' => $h];
    }
    foreach (http_multi($reqs, $cfg) as $id => $r) {
        $ch = $chunks[(int)substr($id, 1)];
        $j = http_ok($r) ? json_decode((string)$r['body'], true) : null;
        if (!http_ok($r) && preg_match('/limit of (\d+) contract/', (string)$r['body'], $m)) { $S['cgchunk'] = max(1, (int)$m[1]); }
        foreach ($ch as $s) {
            $p = is_array($j) ? ($j[$cfg['tokens'][$s]['address']]['usd'] ?? null) : null;
            if (valid_price($p)) { src_ok($S, $s, 'cgaddr', (float)$p); }
            else { src_fail($S, $cfg, $s, 'cgaddr', http_ok($r) ? 'sem preço na CoinGecko' : http_why($r)); }
        }
    }
}
/* ════════════════════════════ 11. ESCOLHA DO PREÇO FINAL ════════════════════════════ */

function coin_sources(array $def): array
{
    $m = [];
    foreach (['cg' => 'coingecko', 'cmc' => 'cmc', 'binance' => 'binance', 'coinbase' => 'coinbase'] as $f => $src) { if (!empty($def[$f])) { $m[] = $src; } }
    foreach ($def['onchain'] ?? [] as $oc) { $m[] = ['chainlink' => 'chainlink', 'univ2' => 'pancakev2', 'v4pair' => 'v4pool'][$oc['type']] ?? ''; }
    return array_values(array_filter($m));
}

function deviation_warn(array $S, array $cfg, string $asset, string $chosen, float $usd, ?float $ethUsd, int $now): ?string
{
    $worst = 0.0; $who = '';
    foreach (array_keys($S['q'][$asset] ?? []) as $src) {
        if ($src === $chosen || !($e = usable($S, $cfg, $asset, $src, $now))) { continue; }
        if ($now - (int)$e['t'] > max(120, 2 * (int)($cfg['src'][$src]['ttl'] ?? 60))) { continue; }   // só compara dados frescos
        $o = entry_usd($cfg, $e, $ethUsd);
        if ($o === null || $o <= 0) { continue; }
        $d = abs($usd - $o) / $o * 100;
        if ($d > $worst) { $worst = $d; $who = $src; }
    }
    return $worst > (float)$cfg['warn_dev_pct'] ? sprintf('diverge %.1f%% de %s', $worst, $who) : null;
}

function stale_entry(array $S, string $asset, string $why): array
{
    $l = $S['last'][$asset] ?? null;
    if ($l) { return ['usd' => $l['usd'], 'source' => $l['source'], 't' => $l['t'], 'stale' => true, 'warn' => $why]; }
    return ['usd' => null, 'source' => null, 't' => null, 'stale' => true, 'warn' => 'sem dado: ' . $why];
}

function pick_coin(array &$S, array $cfg, string $sym, int $now): array
{
    $def = $cfg['coins'][$sym];
    $avail = coin_sources($def);
    foreach ($cfg['coin_priority'] as $src) {
        if (!in_array($src, $avail, true) || !($e = usable($S, $cfg, $sym, $src, $now))) { continue; }
        $usd = entry_usd($cfg, $e, null);
        if ($usd === null || !valid_price($usd, $def)) { continue; }
        $S['last'][$sym] = ['usd' => $usd, 'source' => $src, 't' => $e['t']];
        return ['usd' => $usd, 'source' => $src, 't' => $e['t'], 'stale' => false, 'warn' => deviation_warn($S, $cfg, $sym, $src, $usd, null, $now)];
    }
    return stale_entry($S, $sym, 'nenhuma fonte válida');
}

/** Preço da AÇÃO (referência) do token: Stooq → Finnhub → Yahoo, a primeira fonte utilizável. null se nenhuma. */
function stock_ref(array $S, array $cfg, string $sym, int $now): ?array
{
    if (empty($cfg['tokens'][$sym]['ref'])) { return null; }
    foreach (['stooq', 'finnhub', 'yahoo'] as $src) {
        $e = usable($S, $cfg, $sym, $src, $now);
        if ($e && valid_price($e['v'])) { return ['usd' => round((float)$e['v'], 4), 'source' => $src, 't' => (int)$e['t']]; }
    }
    return null;
}

/** Junta ref + premium_pct ao preço do token. O prêmio só existe quando o preço vem de POOL fresco (senão compararia a ação com ela mesma). */
function attach_ref(array $p, ?array $ref): array
{
    if ($ref === null) { return $p; }
    $p['ref'] = $ref;
    if (isset($p['usd']) && $p['usd'] > 0 && empty($p['stale']) && preg_match('/^v[234]pool:/', (string)($p['source'] ?? '')) && $ref['usd'] > 0) {
        $p['premium_pct'] = round(((float)$p['usd'] / (float)$ref['usd'] - 1) * 100, 3);
    }
    return $p;
}

function pick_token(array &$S, array $cfg, string $sym, ?float $ethUsd, int $now): array
{
    $min = (float)$cfg['v4']['min_depth_usd'];
    $pool = null; $thin = null;
    $avail = ['v4pool', 'v3pool', 'v2pool', 'cgaddr'];
    foreach (['coingecko', 'cmc', 'binance', 'coinbase'] as $s) { if (!empty($cfg['tokens'][$sym][$s === 'coingecko' ? 'cg' : $s])) { $avail[] = $s; } }
    if (!empty($cfg['tokens'][$sym]['ref'])) { $avail[] = 'stooq'; $avail[] = 'finnhub'; $avail[] = 'yahoo'; }
    // candidatos on-chain (V4, V3 e V2): frescos primeiro, depois o mais profundo; em empate, o V4
    // dado velho (fora do max_age) ainda serve, marcado como stale, até pool_stale_s (padrão 7 dias)
    $cands = [];
    $venueOf = ['v4pool' => 'v4', 'v3pool' => 'v3', 'v2pool' => 'v2'];
    foreach (['v4pool', 'v3pool', 'v2pool'] as $ps) {
        $pe = usable($S, $cfg, $sym, $ps, $now);
        $old = false;
        if (!$pe) {
            $e0 = $S['q'][$sym][$ps] ?? null;
            if ($e0 && isset($e0['v'], $e0['qs'], $e0['dq'], $e0['t'])
                && ($now - (int)$e0['t']) <= (int)($cfg['pool_stale_s'] ?? 604800)) {
                $pe = $e0; $old = true;
            } else { continue; }
        }
        $usd = entry_usd($cfg, $pe, $ethUsd);
        $qu = quote_usd($cfg, (string)$pe['qs'], $ethUsd);
        if ($usd === null || !valid_price($usd)) { continue; }
        $depthUsd = $qu !== null ? (float)$pe['dq'] * $qu : null;
        $cands[] = [
            'usd' => $usd, 'source' => $ps . ':' . $pe['qs'], 't' => $pe['t'], 'stale' => $old,
            'warn' => $old ? 'pool desatualizado (atualização parada?)' : null,
            'pool' => ['venue' => $venueOf[$ps], 'quote' => $pe['qs'], 'fee' => $pe['fee'] ?? null,
                       'depth_usd' => $depthUsd === null ? null : round($depthUsd, 2),
                       'in_range_usd' => (isset($pe['inr']) && $qu !== null) ? round((float)$pe['inr'] * $qu, 2) : null,
                       'qv_test' => $S['qv'][$sym][$venueOf[$ps]] ?? null],
            '_d' => $depthUsd ?? -1.0, '_o' => $old ? 1 : 0,
        ];
    }
    usort($cands, function ($a, $b) { return ($a['_o'] <=> $b['_o']) ?: ($b['_d'] <=> $a['_d']); });
    if ($cands) {
        $best = $cands[0];
        if ($best['_d'] >= $min) {
            $pool = $best;
            if (!$best['stale'] && isset($cands[1]) && !$cands[1]['stale'] && $cands[1]['_d'] >= $min && $cands[1]['usd'] > 0) {   // dois pools bons que discordam
                $d = abs($best['usd'] - $cands[1]['usd']) / $cands[1]['usd'] * 100;
                if ($d > (float)$cfg['warn_dev_pct']) { $pool['warn'] = sprintf('pools %s e %s divergem %.1f%%', $best['pool']['venue'], $cands[1]['pool']['venue'], $d); }
            }
        } else {
            $qa = $best['stale'] ? null : qv_accept($S, $cfg, $sym, $best['pool']['venue'], $now);
            if ($qa) {
                $pool = $best;
                $pool['pool']['qv_usd']   = $qa['usd'];
                $pool['pool']['qv_ratio'] = $qa['ratio'];
                $pool['pool']['qv_via']   = $qa['via'];
                if ($qa['px'] > 0) { $pool['usd'] = $qa['px']; }
            } else {
                // pool raso pela profundidade: vale o primeiro candidato (V4/V3) que passou na compra de teste do Quoter
                foreach ($cands as $c) {
                    if (!empty($c['stale'])) { continue; }
                    $qa = qv_accept($S, $cfg, $sym, (string)$c['pool']['venue'], $now);
                    if ($qa) {
                        $pool = $c;
                        $pool['pool']['qv_usd']   = $qa['usd'];
                        $pool['pool']['qv_ratio'] = $qa['ratio'];
                        $pool['pool']['qv_via']   = $qa['via'];
                        if ($qa['px'] > 0) { $pool['usd'] = $qa['px']; }
                        break;
                    }
                }
                if (!$pool) { $best['pool']['qv_test'] = $S['qv'][$sym] ?? null; $thin = $best; }
            }
        }
    }
    if ($pool) {
        if (empty($pool['stale'])) { $S['last'][$sym] = ['usd' => $pool['usd'], 'source' => $pool['source'], 't' => $pool['t']]; }
        unset($pool['_d'], $pool['_o']);
        return $pool;
    }
    foreach ($cfg['token_priority'] as $src) {
        if (in_array($src, ['v4pool', 'v3pool', 'v2pool'], true) || !in_array($src, $avail, true) || !($e = usable($S, $cfg, $sym, $src, $now))) { continue; }
        $usd = (float)$e['v'];
        if (!valid_price($usd)) { continue; }
        $S['last'][$sym] = ['usd' => $usd, 'source' => $src, 't' => $e['t']];
        $warn = $thin ? 'pool com pouca liquidez; usando referência' : 'sem pool utilizável; usando referência da ação';
        $r = ['usd' => $usd, 'source' => $src, 't' => $e['t'], 'stale' => false, 'warn' => $warn];
        if ($thin) { $r['pool'] = $thin['pool']; }
        return $r;
    }
    if ($thin) {
        if (empty($thin['stale'])) { $S['last'][$sym] = ['usd' => $thin['usd'], 'source' => $thin['source'], 't' => $thin['t']]; }
        $thin['warn'] = 'pool com pouca liquidez e sem referência';
        unset($thin['_d'], $thin['_o']);
        return $thin;
    }
    return stale_entry($S, $sym, 'sem pool nem referência');
}

/* ════════════════════════════ 12. ATUALIZAÇÃO (orquestra tudo) ════════════════════════════ */

function refresh(array &$S, array $cfg, bool $unlimitedDiscover = false): array
{
    $now = time();
    $GLOBALS['pc_t0'] = microtime(true);
    $GLOBALS['pc_budget'] = (float)$cfg['time_budget_s'];
    if (($S['ver'] ?? '') !== PC_VERSION) {$S['pools'] = []; $S['pools3'] = []; $S['pools2'] = []; $S['ver'] = PC_VERSION; }   // nova versão = refaz a descoberta V3/V2

    // 1) APIs HTTP de moedas (CoinGecko, CMC, Binance, Coinbase) em paralelo
    phase_http_apis($S, $cfg, $now);

    // 2) moedas sem nenhuma fonte de API utilizável → fallback on-chain
    $needOn = [];
    foreach ($cfg['coins'] as $sym => $def) {
        $has = false;
        foreach (coin_sources($def) as $src) { if (!in_array($src, ['chainlink', 'pancakev2', 'v4pool'], true) && usable($S, $cfg, $sym, $src, $now)) { $has = true; } }
        if (!$has) { $needOn[] = $sym; }
    }
    if ($needOn) { phase_onchain_coins($S, $cfg, $needOn, $now); }

    // 3) Uniswap V4 (Robinhood Chain): tokens sempre; pares de moeda só se a moeda precisar
    $needPairs = [];
    foreach ($needOn as $sym) { if (!usable($S, $cfg, $sym, 'chainlink', $now) && !usable($S, $cfg, $sym, 'pancakev2', $now)) { $needPairs[] = $sym; } }
    $jobs = v4_jobs($cfg, $needPairs);
    $v = $cfg['v4'];
    $bases = array_merge(array_values(pool_quote_addrs($cfg)), array_map(function ($j) { return $j['base']; }, $jobs));
    need_decimals($S, $cfg, $v['chain'], $bases);

    $ethUsd = null;
    foreach (['coingecko', 'cmc', 'binance', 'coinbase', 'chainlink', 'pancakev2'] as $s) { if (($e = usable($S, $cfg, 'ETH', $s, $now))) { $ethUsd = (float)$e['v']; break; } }
    if ($ethUsd === null && isset($S['last']['ETH']['usd'])) { $ethUsd = (float)$S['last']['ETH']['usd']; }

    $toDisc = [];
    foreach ($jobs as $pid => $j) {
        $rec = $S['pools'][$pid] ?? null;
        $need = !$rec
            || (isset($rec['neg']) && $now - (int)$rec['neg'] >= (int)$v['neg_retry_s'])
            || (isset($rec['at']) && $now - (int)$rec['at'] >= (int)$v['rediscover_s']);
        if ($need) { $toDisc[$pid] = $j; }
    }
    $limit = $unlimitedDiscover ? PHP_INT_MAX : (int)$v['discover_per_run'];
    if ($toDisc) { v4_discover($S, $cfg, array_slice($toDisc, 0, $limit, true), $ethUsd); }
    v4_read($S, $cfg, $jobs, $now);

    // 3b) Uniswap V3 (só tokens; as moedas já têm Chainlink/Pancake/V4 como fallback)
    if (!empty($cfg['v3']['enabled'])) {
        $jobs3 = array_filter($jobs, function ($pid) { return strpos((string)$pid, 'tok:') === 0; }, ARRAY_FILTER_USE_KEY);
        $toDisc3 = [];
        foreach ($jobs3 as $pid => $j) {
            $rec = $S['pools3'][$pid] ?? null;
            $need = !$rec
                || (isset($rec['neg']) && $now - (int)$rec['neg'] >= (int)$v['neg_retry_s'])
                || (isset($rec['at']) && $now - (int)$rec['at'] >= (int)$v['rediscover_s']);
            if ($need) { $toDisc3[$pid] = $j; }
        }
        $limit3 = $unlimitedDiscover ? PHP_INT_MAX : (int)$cfg['v3']['discover_per_run'];
        if ($toDisc3) { v3_discover($S, $cfg, array_slice($toDisc3, 0, $limit3, true), $ethUsd); }
        v3_read($S, $cfg, $jobs3, $now);
    }

    // 3c) Uniswap V2 (só tokens)
    if (!empty($cfg['v2']['enabled'])) {
        $jobs2 = array_filter($jobs, function ($pid) { return strpos((string)$pid, 'tok:') === 0; }, ARRAY_FILTER_USE_KEY);
        $toDisc2 = [];
        foreach ($jobs2 as $pid => $j) {
            $rec = $S['pools2'][$pid] ?? null;
            $need = !$rec
                || (isset($rec['neg']) && $now - (int)$rec['neg'] >= (int)$v['neg_retry_s'])
                || (isset($rec['at']) && $now - (int)$rec['at'] >= (int)$v['rediscover_s']);
            if ($need) { $toDisc2[$pid] = $j; }
        }
        $limit2 = $unlimitedDiscover ? PHP_INT_MAX : (int)$cfg['v2']['discover_per_run'];
        if ($toDisc2) { v2_discover($S, $cfg, array_slice($toDisc2, 0, $limit2, true), $ethUsd); }
        v2_read($S, $cfg, $jobs2, $now);
    }
    // 3d) compra de teste no Quoter (V4/V3 rasos)
    phase_qverify($S, $cfg, $ethUsd, $now);
    // 4) preço final das moedas
    $prices = [];
    foreach ($cfg['coins'] as $sym => $def) { $prices[$sym] = ['kind' => 'coin'] + pick_coin($S, $cfg, $sym, $now); }
    if (isset($prices['ETH']) && $prices['ETH']['usd'] !== null) { $ethUsd = (float)$prices['ETH']['usd']; }

    // 5) referências das ações: só para os tokens sem pool utilizável / com pool raso
    $needRef = []; $needRefAll = [];
    foreach ($cfg['tokens'] as $sym => $t) {
        $r = pick_token($S, $cfg, $sym, $ethUsd, $now);
        if (!preg_match('/^v[234]pool:/', (string)$r['source']) || !empty($r['warn'])) { $needRef[] = $sym; }
        if (!empty($t['ref'])) { $needRefAll[] = $sym; }   // o prêmio precisa da cotação da ação de TODOS os tokens, não só dos com pool fraco
    }
    if ($needRef) { phase_cgaddr($S, $cfg, $needRef, $now); }
    if ($needRefAll) { phase_refs($S, $cfg, $needRefAll, $now); }

    // 6) preço final dos tokens
    $by = [];
    foreach ($cfg['tokens'] as $sym => $t) {
        $prices[$sym] = attach_ref(['kind' => 'stock_token', 'address' => $t['address'], 'name' => $t['name']] + pick_token($S, $cfg, $sym, $ethUsd, $now), stock_ref($S, $cfg, $sym, $now));
        $by[$t['address']] = $sym;
    }
    foreach ($prices as $k => $p) { if ($p['usd'] !== null) { $prices[$k]['usd'] = round((float)$p['usd'], 8); } }

    $failing = [];
    foreach ($S['q'] as $asset => $srcs) { foreach ($srcs as $src => $e) { if (($e['fail'] ?? 0) > 0) { $failing[$src] = ($failing[$src] ?? 0) + 1; } } }
    $fresh = 0; foreach ($prices as $p) { if ($p['usd'] !== null && !$p['stale']) { $fresh++; } }

    $out = [
        'ok' => $fresh > 0, 'v' => PC_VERSION, 'ts' => $now,
        'fresh' => $fresh, 'total' => count($prices),
        'prices' => $prices, 'by_address' => $by,
        'health' => ['failing_sources' => $failing, 'refs_ok' => count(array_filter($prices, function ($p) { return !empty($p['ref']); })), 'refs_total' => count(array_filter($cfg['tokens'], function ($t) { return !empty($t['ref']); })), 'took_ms' => (int)((microtime(true) - $GLOBALS['pc_t0']) * 1000)],
    ];
    $S['out'] = $out;
    return $out;
}

/* ════════════════════════════ 13. WEB: CORS, cache, resposta ════════════════════════════ */

function cors_guard(array $cfg): void
{
    header('Vary: Origin');
    header('Access-Control-Allow-Origin: *');
    header('Access-Control-Allow-Methods: GET, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type, X-Admin-Key');
    header('Access-Control-Max-Age: 86400');
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') { http_response_code(204); exit; }
}
function admin_ok(array $cfg): bool
{
    $k = (string)($_SERVER['HTTP_X_ADMIN_KEY'] ?? ($_GET['key'] ?? ''));
    return $cfg['admin_key'] !== '' && hash_equals($cfg['admin_key'], $k);
}

function send_json(array $payload, int $code = 200, bool $closeEarly = false): void
{
    $json = json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR | JSON_PRESERVE_ZERO_FRACTION);
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
    header('X-LiteSpeed-Cache-Control: no-cache');
  
    echo $json;
    if ($closeEarly) {
        if (function_exists('fastcgi_finish_request')) { fastcgi_finish_request(); }
        elseif (function_exists('litespeed_finish_request')) { litespeed_finish_request(); }
        else { while (ob_get_level() > 0) { ob_end_flush(); } flush(); }
    }
}

function shape_out(array $out, ?string $symbols, int $cacheAge, string $mode): array
{
    $now = time();
    if ($symbols !== null && $symbols !== '') {
        // sem diferenciar maiúscula/minúscula (os aStocks têm "a" minúsculo: aNVDA)
        $want = array_flip(array_filter(array_map('trim', explode(',', strtoupper($symbols)))));
        $out['prices'] = array_filter($out['prices'], function ($k) use ($want) { return isset($want[strtoupper((string)$k)]); }, ARRAY_FILTER_USE_KEY);
        $out['by_address'] = array_filter($out['by_address'] ?? [], function ($sym) use ($out) { return isset($out['prices'][$sym]); });
    }
    foreach ($out['prices'] as $k => $p) { $out['prices'][$k]['age'] = $p['t'] ? max(0, $now - (int)$p['t']) : null; }
    $out['cache'] = ['age_s' => $cacheAge, 'mode' => $mode];
    return $out;
}

function web_main(array $cfg): void
{
    cors_guard($cfg);
    if (!function_exists('curl_init')) { send_json(['ok' => false, 'error' => 'curl_missing'], 500); return; }
    ignore_user_abort(true);
    @set_time_limit((int)$cfg['time_budget_s'] + 15);
    $dir = data_dir($cfg);
    $now = time();
    $force = !empty($_GET['force']) && admin_ok($cfg);
    $symbols = isset($_GET['symbols']) ? (string)preg_replace('/[^A-Za-z0-9,._-]/', '', (string)$_GET['symbols']) : null;
    $S = state_load($dir);
    $out = $S['out'];
    $age = $out ? $now - (int)$out['ts'] : PHP_INT_MAX;

    if (!empty($_GET['diag']) && admin_ok($cfg)) {
        $d = diag_token($S, $cfg, (string)preg_replace('/[^A-Za-z0-9._-]/', '', (string)$_GET['diag']));
        state_save($dir, $S); send_json($d); return;
    }

    if (!empty($_GET['debug']) && admin_ok($cfg)) { send_json(['state' => $S, 'config_ttl' => $cfg['src']]); return; }

    if ($out && $age < (int)$cfg['ttl_response'] && !$force) { send_json(shape_out($out, $symbols, $age, 'cache')); return; }

    $lock = fopen($dir . '/refresh.lock', 'c');
    if ($out && !$force && $age <= (int)$cfg['serve_stale_s']) {
        // responde já com o último valor e atualiza DEPOIS de enviar a resposta (se ninguém estiver atualizando)
        send_json(shape_out($out, $symbols, $age, 'stale-while-revalidate'), 200, true);
                     if ($lock && $age > 120 && flock($lock, LOCK_EX | LOCK_NB)) {
            $S = state_load($dir);
            refresh($S, $cfg);
            state_save($dir, $S);
            flock($lock, LOCK_UN);
        }
        return;
    }
    // sem resposta recente (primeira vez ou muito velha): atualiza antes de responder
    $got = $lock && flock($lock, LOCK_EX | LOCK_NB);
    if (!$got && $lock) {                                   // outro processo está atualizando: espera um pouco
        for ($i = 0; $i < 40 && !$got; $i++) { usleep(250000); $got = flock($lock, LOCK_EX | LOCK_NB); }
    }
    if ($got) {
        $S = state_load($dir);                              // o outro processo pode ter acabado de gravar
        $o2 = $S['out'];
        if (!$o2 || $force || $now - (int)$o2['ts'] >= (int)$cfg['ttl_response']) { refresh($S, $cfg); state_save($dir, $S); $mode = 'refreshed'; }
        else { $mode = 'cache'; }
        flock($lock, LOCK_UN);
        send_json(shape_out($S['out'], $symbols, $now - (int)$S['out']['ts'], $mode));
        return;
    }
    $S = state_load($dir);
    if ($S['out']) { send_json(shape_out($S['out'], $symbols, $now - (int)$S['out']['ts'], 'stale-lock-busy')); return; }
    send_json(['ok' => false, 'error' => 'warming_up', 'retry_s' => 3], 503);
}

/* ════════════════════════════ 14. CLI ════════════════════════════ */

function cli_main(array $cfg, array $argv): void
{
    $dir = data_dir($cfg);
    $cmd = $argv[1] ?? 'refresh';
    $lock = fopen($dir . '/refresh.lock', 'c');
    if (!flock($lock, LOCK_EX | LOCK_NB)) { fwrite(STDERR, "outra atualização em andamento\n"); exit(0); }
    if ($cmd === 'status') {
        $S = state_load($dir);
        echo json_encode($S['out'] ?? null, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . "\n";
        foreach ($S['errs'] as $e) { echo date('H:i:s', $e[0]) . '  ' . $e[1] . "\n"; }
        return;
    }
    if ($cmd === 'diag') {
        $S = state_load($dir);
        echo json_encode(diag_token($S, $cfg, (string)($argv[2] ?? '')), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
        state_save($dir, $S);
        return;
    }
    if ($cmd === 'discover') {
        $cfg['time_budget_s'] = 600;
        for ($i = 0; $i < 40; $i++) {
            $S = state_load($dir);
            $S['q'] = $S['q'] ?? [];
            refresh($S, $cfg, true);
            state_save($dir, $S);
            $pending = 0;
            foreach ($cfg['tokens'] as $t) { $k = 'tok:' . $t['address']; if (!isset($S['pools'][$k]) || (!empty($cfg['v3']['enabled']) && !isset($S['pools3'][$k])) || (!empty($cfg['v2']['enabled']) && !isset($S['pools2'][$k]))) { $pending++; } }
            echo "descoberta: faltam $pending token(s)\n";
            if (!$pending) { break; }
            sleep(2);
        }
        return;
    }
    $loop = $cmd === 'loop';
    $every = max(5, (int)($argv[2] ?? 15));
    $start = time();
    do {
        $S = state_load($dir);
        $o = refresh($S, $cfg);
        state_save($dir, $S);
        echo date('H:i:s') . " refresh: {$o['fresh']}/{$o['total']} frescos, " . $o['health']['took_ms'] . "ms\n";
        if (!$loop) { break; }
        sleep($every);
    } while (time() - $start < 55);
}

/* ════════════════════════════ ENTRADA ════════════════════════════ */

if (defined('PRICESCALL_NO_MAIN')) {
    /* incluído por outro script (ex.: pricescall_history.php): não executa a entrada */
} elseif (PHP_SAPI === 'cli') {
    if (isset($argv[0]) && realpath($argv[0]) === realpath(__FILE__)) { cli_main(cfg_load(), $argv); }
} else {
    web_main(cfg_load());
}