<?php
return [
    'admin_key' => '',
    'cg_plan'   => 'pro',
    'keys' => ['coingecko' => 'Replace for Main/pro Coingecko key', 'coingecko_demo' => 'Replace for simple Coingecko key fallback', 'helius' => 'Helius RPC key'],
    'time_budget_s' => 40,
    'serve_stale_s' => 86400,
    'rpc_batch_size' => 30,
    'cg_addr_chunk' => 30,
    'v3' => ['discover_per_run' => 10],
    'v2' => ['discover_per_run' => 10],
    'v4' => ['liq_ttl' => 900, 'min_depth_usd' => 25.0, 'neg_retry_s' => 600],
    'src' => [
        'coingecko' => ['ttl' => 900, 'max_age' => 3600],
        'v4pool' => ['ttl' => 110, 'max_age' => 600],
        'v3pool' => ['ttl' => 110, 'max_age' => 600],
        'v2pool' => ['ttl' => 110, 'max_age' => 600],
    ],
    'chains' => [
        'robinhood' => [
            'rpcs' => [
                'https://robinhood-rpc.publicnode.com',
                'https://rpc.ordofi.network',
                'https://robinhood.rpc.blxrbdn.com',
                'https://rpc-robinhood.globalstake.io',
                'https://rpc-robinhood.blockmachine.io',
                'https://rpc.mainnet.chain.robinhood.com',
                'https://robinhood.api.pocket.network',
            ],
        ],
    ],
];