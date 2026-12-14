<?php
/**
 * pricescall_multi.php — preço AGREGADO (GeckoTerminal / CoinGecko On-chain DEX) de tokens em outras redes, SOB DEMANDA.
 *
 * Por quê existe: o pricescall.php cobre a Robinhood Chain (pools lidos direto no RPC). As outras redes (Solana, Ethereum,
 * Base, Arbitrum, BNB, Avalanche, Mantle, TON) não tinham fonte de preço no Mercado. Aqui o servidor pergunta ao
 * GeckoTerminal o preço do melhor pool de cada token e a liquidez, com cache, e o navegador só lê este JSON.
 *
 * Uso:   GET /pricescall_multi.php?i=solana:ENDERECO,base:0x...,ethereum:0x...      (máx. 80 itens por chamada)
 *        redes aceitas: ethereum, solana, base, bnb, arbitrum, avalanche, mantle, ton
 * Resposta: { ok, v, ts, items: { "<item como enviado>": { usd, reserve_usd, vol24_usd, t, stale, src } | { usd:null, why } }, bad:[...], info:{...} }
 *
 * Fonte por rede (v1.2): SOLANA usa a Coingecko Pro API (onchain, cabeçalho x-cg-pro-api-key; chave em CG_API_KEY ou
 * keys.coingecko do pricescall.config.php). Se não houver chave, ou a Coingecko falhar/limitar, a Solana cai sozinha no
 * GeckoTerminal público (mesma requisição). As demais redes continuam no GeckoTerminal público. CG_PLAN escolhe o tipo da chave:
 * 'pro' (padrão: Analyst/Lite/Pro) ou 'demo' (gratuita: api.coingecko.com + x-cg-demo-api-key, cache de 15 min, 10 chamadas/min).
 *
 * Proteções (a API pública do GeckoTerminal é de graça, mas limitada a ~30 chamadas/min por IP):
 *   • só aceita endereços que existem no tokens3.js da mesma pasta (evita alguém usar o seu servidor de proxy);
 *   • cache de 120 s por token (404/sem pool: 15 min); dado velho até 1 h é entregue marcado "stale" se a fonte falhar;
 *   • teto de 24 chamadas ao GeckoTerminal por minuto + pausa de 60 s se ele responder 429;
 *   • um só processo atualiza por vez (flock); os outros recebem o cache na hora.
 * Requisitos: PHP 7.4+, extensão curl (ou allow_url_fopen). Grava em ./pricescall_data/ (mesma pasta do pricescall.php).
 * Não mexe com carteira, saldo nem moeda: é só leitura de preço.
 */
declare(strict_types=1);

const GM_VERSION = '1.5.0';
const GM_API = 'https://api.geckoterminal.com/api/v2';
const GM_NETS = [               // chave do tokens3.js => id da rede no GeckoTerminal
    'ethereum' => 'eth', 'solana' => 'solana', 'base' => 'base', 'bnb' => 'bsc',
    'arbitrum' => 'arbitrum', 'avalanche' => 'avax', 'mantle' => 'mantle', 'ton' => 'ton',
    'ink' => 'ink',             // o front (market-premium.js, GT_NETS) já pede a Ink; sem isto ela virava "token não está no servidor"
];
const GM_EVM = ['ethereum', 'base', 'bnb', 'arbitrum', 'avalanche', 'mantle', 'ink'];
const GM_TTL = 600;             // segundos que um preço vale como "fresco" (o catálogo tem ~4.200 tokens = ~140 chamadas por rodada; com o cron de aquecimento cabe em 24/min)
const GM_NEG_TTL = 900;         // token sem pool/preço: não pergunta de novo por 15 min
const GM_STALE_MAX = 3600;      // dado mais velho que isso é descartado
const GM_MAX_ITEMS = 80;
const GM_CHUNK = 30;            // endereços por chamada (limite da API pública)
const GM_MAX_CALLS_MIN = 24;    // folga abaixo dos 30/min do GeckoTerminal
const GM_BLOCK_S = 60;          // pausa depois de um 429

/* Coingecko (onchain): TODAS as redes de GM_NETS. Antes só a Solana usava a Coingecko e as demais dividiam os 24 chamadas/min do
   GeckoTerminal público entre ~4.200 tokens (~140 lotes), então quase todas as linhas ficavam "sem dado". Analyst = 500 RPM e até 50 endereços por chamada
   (~84 lotes para o catálogo inteiro). O GeckoTerminal continua só como queda quando a Coingecko responde 401/403/429. */
const GM_CG_NETS = ['solana' => true, 'ethereum' => true, 'base' => true, 'bnb' => true, 'arbitrum' => true, 'avalanche' => true, 'mantle' => true, 'ton' => true, 'ink' => true];
const GM_CG_BLOCK_S = 60;        // pausa da Coingecko após 401/403/429: nesse tempo todas as redes usam o GeckoTerminal
/* Por plano (CG_PLAN): 'pro' (Analyst/Lite/Pro: pro-api, 500 RPM, 50 endereços) ou 'demo' (chave gratuita: api.coingecko.com, 30 chamadas/min,
   cota mensal pequena, então cache longo e orçamento baixo). O limite de endereços da Demo não está documentado: 30 é o valor prudente. */
const GM_CG_PLANS = [
    'pro'  => ['base' => 'https://pro-api.coingecko.com/api/v3/onchain', 'header' => 'x-cg-pro-api-key',  'chunk' => 50, 'max_min' => 300, 'ttl' => 120],
    'demo' => ['base' => 'https://api.coingecko.com/api/v3/onchain',     'header' => 'x-cg-demo-api-key', 'chunk' => 30, 'max_min' => 10,  'ttl' => 900],
];

/* Fallbacks de 2º nível (v1.4): só para tokens que a Coingecko on-chain E o GeckoTerminal responderam "sem pool".
   Ordem: (3) DexScreener (pool real, com liquidez e volume; pares abaixo de GM_DS_MIN_LIQ são ignorados) →
          (4) Coingecko por contrato, /simple/token_price (só preço, SEM pool e SEM liquidez: o front mostra o preço, mas não calcula prêmio).
   Cada item diz a fonte em `src` e, se nenhuma respondeu, `why` lista o que foi consultado. Falha de uma fonte nunca vira número inventado. */
const GM_DS_API = 'https://api.dexscreener.com/tokens/v1/';
const GM_DS_CHAIN = [          // chave do tokens3.js => id da rede no DexScreener
    'ethereum' => 'ethereum', 'solana' => 'solana', 'base' => 'base', 'bnb' => 'bsc', 'arbitrum' => 'arbitrum',
    'avalanche' => 'avalanche', 'mantle' => 'mantle', 'ton' => 'ton', 'ink' => 'ink',
];
const GM_DS_CHUNK = 30;         // endereços por chamada
const GM_DS_MAX_MIN = 120;      // chamadas por minuto (o limite público é maior; isto deixa folga)
const GM_DS_MIN_LIQ = 1000;     // US$: pool menor que isso não serve de preço
const GM_DS_BLOCK_S = 60;       // pausa após 429
const GM_CGS_BASE = ['pro' => 'https://pro-api.coingecko.com/api/v3/simple/token_price/', 'demo' => 'https://api.coingecko.com/api/v3/simple/token_price/'];
const GM_CGS_PLATFORM = [       // chave do tokens3.js => id da plataforma na Coingecko
    'ethereum' => 'ethereum', 'solana' => 'solana', 'base' => 'base', 'bnb' => 'binance-smart-chain', 'arbitrum' => 'arbitrum-one',
    'avalanche' => 'avalanche', 'mantle' => 'mantle', 'ton' => 'the-open-network', 'ink' => 'ink',
];
const GM_CGS_CHUNK = 30;

/* ───────────── Coingecko Pro ───────────── */

/** pricescall.config.php (o mesmo arquivo do pricescall.php; mesma ordem de busca: PRICESCALL_CONFIG, ao lado, uma pasta acima). [] se não existe. */
function gm_cfg_file(): array
{
    static $c = null;
    if ($c !== null) { return $c; }
    $c = [];
    $env = getenv('PRICESCALL_CONFIG');
    $cands = $env ? [$env] : [__DIR__ . '/pricescall.config.php', dirname(__DIR__) . '/pricescall.config.php'];
    foreach ($cands as $f) { if (@is_file($f)) { $o = @include $f; if (is_array($o)) { $c = $o; } break; } }
    return $c;
}

/** Chave da Coingecko: CG_API_KEY, senão keys.coingecko do config. Nunca vai para URL, log ou resposta. */
function gm_cg_key(): string
{
    static $k = null;
    if ($k !== null) { return $k; }
    $k = trim((string)(getenv('CG_API_KEY') ?: ''));
    if ($k === '') { $k = trim((string)(gm_cfg_file()['keys']['coingecko'] ?? '')); }
    return $k;
}

/** Plano da chave: CG_PLAN, senão cg_plan do config; 'pro' (padrão) ou 'demo'. Chave Demo não vale no pro-api e vice-versa. */
function gm_cg_plan(): string
{
    return strtolower(trim((string)(getenv('CG_PLAN') ?: (gm_cfg_file()['cg_plan'] ?? 'pro')))) === 'demo' ? 'demo' : 'pro';
}

function gm_cg_enabled(): bool
{
    return gm_cg_key() !== '';
}

/** A rede é atendida pela Coingecko neste plano? Plano Pro/Analyst: todas as redes. Demo (10 chamadas/min, cota mensal pequena): só a Solana,
 *  porque o catálogo inteiro não cabe nesse orçamento e as demais redes ficam melhor no GeckoTerminal público. */
function gm_cg_covers(string $net): bool
{
    return isset(GM_CG_NETS[$net]) && gm_cg_enabled() && (gm_cg_plan() === 'pro' || $net === 'solana');
}

/** Esta rede deve usar a Coingecko agora? (chave presente, plano ok e sem pausa por erro) */
function gm_uses_cg(string $net, array $c, int $now): bool
{
    return gm_cg_covers($net) && (int)($c['cg_block'] ?? 0) <= $now;
}

/** TTL do cache de preço da rede. */
function gm_ttl(string $net): int
{
    return gm_cg_covers($net) ? GM_CG_PLANS[gm_cg_plan()]['ttl'] : GM_TTL;
}

/* ───────────── utilidades ───────────── */

function gm_dir(): string
{
    $d = __DIR__ . '/pricescall_data';
    if (!is_dir($d)) { @mkdir($d, 0755, true); }
    return $d;
}

function gm_key(string $net, string $addr): string
{
    return $net . ':' . (in_array($net, GM_EVM, true) ? strtolower($addr) : $addr);
}

function gm_valid(string $net, string $addr): bool
{
    if (!isset(GM_NETS[$net])) { return false; }
    if (in_array($net, GM_EVM, true)) { return (bool)preg_match('/^0x[0-9a-fA-F]{40}$/', $addr); }
    if ($net === 'solana') { return (bool)preg_match('/^[1-9A-HJ-NP-Za-km-z]{32,44}$/', $addr); }
    return (bool)preg_match('/^[A-Za-z0-9_\-]{30,70}$/', $addr);   // TON (formato "friendly")
}

/** Número que pode ser negativo ou zero (variação %). null se não for numérico. */
function gm_pct($v): ?float
{
    if (!is_numeric($v)) { return null; }
    $f = (float)$v;
    return is_finite($f) ? $f : null;
}

function gm_num($v): ?float
{
    if (!is_numeric($v)) { return null; }
    $f = (float)$v;
    return (is_finite($f) && $f > 0) ? $f : null;
}

/** Conjunto "rede:endereço" permitido, extraído do tokens3.js (cacheado por data de modificação). null = sem tokens3.js, não filtra. */
function gm_allow_set(): ?array
{
    static $set = false;
    if ($set !== false) { return $set; }
    $js = dirname(__DIR__) . '/js/data/tokens3.js';
    if (!is_file($js)) { return $set = null; }
    $f = gm_dir() . '/gt_allow.json';
    $mt = (int)@filemtime($js);
    $c = json_decode((string)@file_get_contents($f), true);
    if (is_array($c) && (int)($c['mt'] ?? 0) === $mt && isset($c['set']) && is_array($c['set']) && $c['set']) { return $set = $c['set']; }
    $txt = (string)@file_get_contents($js);
    $out = [];
    if (preg_match_all('/"chain":\s*"([a-z0-9_-]+)"\s*,\s*"address":\s*"([^"]+)"/', $txt, $m, PREG_SET_ORDER)) {
        foreach ($m as $r) { if (isset(GM_NETS[$r[1]])) { $out[gm_key($r[1], $r[2])] = 1; } }
    }
    if (!$out) { return $set = null; }   // regex não achou nada: melhor não filtrar do que bloquear tudo
    @file_put_contents($f, json_encode(['mt' => $mt, 'set' => $out]), LOCK_EX);
    return $set = $out;
}

/* ───────────── cache em arquivo ───────────── */

function gm_load(): array
{
    $c = json_decode((string)@file_get_contents(gm_dir() . '/gt_cache.json'), true);
    if (!is_array($c)) { $c = []; }
    $c['items'] = (isset($c['items']) && is_array($c['items'])) ? $c['items'] : [];
    $c['calls'] = (isset($c['calls']) && is_array($c['calls'])) ? $c['calls'] : [];
    $c['cgcalls'] = (isset($c['cgcalls']) && is_array($c['cgcalls'])) ? $c['cgcalls'] : [];
    $c['block'] = (int)($c['block'] ?? 0);
    $c['cg_block'] = (int)($c['cg_block'] ?? 0);
    $c['dscalls'] = (isset($c['dscalls']) && is_array($c['dscalls'])) ? $c['dscalls'] : [];
    $c['ds_block'] = (int)($c['ds_block'] ?? 0);
    return $c;
}

function gm_save(array $c, int $now): void
{
    foreach ($c['items'] as $k => $e) {
        if ($now - (int)($e['t'] ?? 0) > GM_STALE_MAX) { unset($c['items'][$k]); }
    }
    $f = gm_dir() . '/gt_cache.json';
    $tmp = $f . '.' . (string)getmypid() . '.tmp';
    if (@file_put_contents($tmp, json_encode($c)) !== false) { @rename($tmp, $f); }
}

/* ───────────── HTTP (curl_multi; fallback file_get_contents) ───────────── */

function gm_http(array $urls): array
{
    $out = [];
    if (!function_exists('curl_multi_init')) {
        foreach ($urls as $id => $u) {
            $url = is_array($u) ? (string)$u['url'] : (string)$u;
            $xh = is_array($u) ? implode("\r\n", $u['headers'] ?? []) . "\r\n" : '';
            $ctx = stream_context_create(['http' => ['timeout' => 8, 'ignore_errors' => true, 'header' => "Accept: application/json\r\nUser-Agent: onshare-price/1.0\r\n" . ($xh === "\r\n" ? '' : $xh)]]);
            $b = @file_get_contents($url, false, $ctx);
            $code = 0;
            if (isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', (string)$http_response_header[0], $m)) { $code = (int)$m[1]; }
            $out[$id] = ['code' => $code, 'body' => (string)$b];
        }
        return $out;
    }
    $mh = curl_multi_init();
    $hs = [];
    foreach ($urls as $id => $u) {
        $ch = curl_init(is_array($u) ? (string)$u['url'] : (string)$u);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 8, CURLOPT_CONNECTTIMEOUT => 4,
            CURLOPT_FOLLOWLOCATION => true, CURLOPT_HTTPHEADER => array_merge(['Accept: application/json'], is_array($u) ? ($u['headers'] ?? []) : []),
            CURLOPT_USERAGENT => 'onshare-price/1.0', CURLOPT_ENCODING => '',
        ]);
        curl_multi_add_handle($mh, $ch);
        $hs[$id] = $ch;
    }
    do {
        $st = curl_multi_exec($mh, $running);
        if ($running) { curl_multi_select($mh, 1.0); }
    } while ($running && $st === CURLM_OK);
    foreach ($hs as $id => $ch) {
        $out[$id] = ['code' => (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE), 'body' => (string)curl_multi_getcontent($ch)];
        curl_multi_remove_handle($mh, $ch);
        curl_close($ch);
    }
    curl_multi_close($mh);
    return $out;
}

/* ───────────── núcleo ───────────── */

/** Itens que precisam ser (re)buscados: rede => [chave => endereço] */
function gm_need(array $c, array $want, int $now): array
{
    $need = [];
    foreach ($want as $key => $w) {
        $e = $c['items'][$key] ?? null;
        $ttl = ($e && !empty($e['miss'])) ? GM_NEG_TTL : gm_ttl($w['net']);
        if (!$e || ($now - (int)$e['t']) >= $ttl) { $need[$w['net']][$key] = $w['addr']; }
    }
    return $need;
}

/** Itens pendentes que podem ser buscados AGORA. A pausa do GeckoTerminal (após um 429) só vale para as redes que dependem dele:
 *  as redes atendidas pela Coingecko (e sem pausa da própria Coingecko) seguem sendo buscadas. */
function gm_need_now(array $c, array $want, int $now): array
{
    $need = gm_need($c, $want, $now);
    if ((int)$c['block'] > $now) {
        foreach (array_keys($need) as $net) {
            if (!gm_uses_cg((string)$net, $c, $now)) { unset($need[$net]); }
        }
    }
    return $need;
}

/** URL (e cabeçalhos, no caso da Coingecko) da chamada de um lote de tokens. A chave só vai em cabeçalho. */
function gm_call_url(string $net, array $chunk, bool $cg)
{
    $path = '/networks/' . GM_NETS[$net] . '/tokens/multi/' . implode(',', array_values($chunk)) . '?include=top_pools';
    if ($cg) { $pl = GM_CG_PLANS[gm_cg_plan()]; return ['url' => $pl['base'] . $path, 'headers' => [$pl['header'] . ': ' . gm_cg_key()]]; }
    return GM_API . $path;
}

/** Lê a resposta de um lote e grava em $c['items']. Retorna 'ok' | 'rate' (429) | 'auth' (401/403) | 'fail'. Em 'rate'/'auth'/'fail' nada é gravado. */
function gm_apply(array &$c, array $cl, array $r, int $now, array &$info, string $src): string
{
    $code = (int)$r['code'];
    if ($code === 429) { return 'rate'; }
    if ($code === 401 || $code === 403) { return 'auth'; }
    $j = ($code === 200) ? json_decode((string)$r['body'], true) : null;
    if (!is_array($j) || !isset($j['data']) || !is_array($j['data'])) { return 'fail'; }
    // pools anexados por ?include=top_pools: id => atributos (traz price_change_percentage)
    $pools = [];
    foreach ((isset($j['included']) && is_array($j['included'])) ? $j['included'] : [] as $inc) {
        if (is_array($inc) && ($inc['type'] ?? '') === 'pool' && isset($inc['id'], $inc['attributes']) && is_array($inc['attributes'])) { $pools[(string)$inc['id']] = $inc['attributes']; }
    }
    $got = [];
    foreach ($j['data'] as $d) {
        $a = (is_array($d) && isset($d['attributes']) && is_array($d['attributes'])) ? $d['attributes'] : [];
        $addr = (string)($a['address'] ?? '');
        if ($addr === '') { continue; }
        // variação de 24h: do pool de maior reserva entre os top_pools do token
        $chg = null; $chgR = null; $poolAddr = null;
        $tp = $d['relationships']['top_pools']['data'] ?? [];
        foreach (is_array($tp) ? $tp : [] as $ref) {
            $pa = $pools[(string)($ref['id'] ?? '')] ?? null;
            if (!$pa) { continue; }
            $pc = gm_pct($pa['price_change_percentage']['h24'] ?? null);
            $pr = gm_num($pa['reserve_in_usd'] ?? null);
            if ($pc !== null && ($chgR === null || (float)$pr > $chgR)) {
                $chg = $pc; $chgR = (float)$pr;
                $pad = (string)($pa['address'] ?? '');
                $poolAddr = preg_match('/^[A-Za-z0-9]{20,66}$/', $pad) ? $pad : null;   // pool de maior reserva (usado pelo histórico)
            }
        }
        $cgid = $a['coingecko_coin_id'] ?? null;
        $got[gm_key($cl['net'], $addr)] = [
            'c' => $chg, 'cr' => $chgR,
            'p' => gm_num($a['price_usd'] ?? null),
            'r' => gm_num($a['total_reserve_in_usd'] ?? null),
            'v' => gm_num($a['volume_usd']['h24'] ?? null),
            'cg' => (is_string($cgid) && preg_match('/^[a-z0-9._-]{1,80}$/i', $cgid)) ? $cgid : null,
            'pa' => $poolAddr,
        ];
    }
    foreach ($cl['chunk'] as $key => $addr) {
        $g = $got[$key] ?? ['p' => null, 'r' => null, 'v' => null, 'c' => null, 'cr' => null, 'cg' => null, 'pa' => null];
        $c['items'][$key] = ['p' => $g['p'], 'r' => $g['r'], 'v' => $g['v'], 'c' => $g['c'], 'cr' => $g['cr'], 'cg' => $g['cg'], 'pa' => $g['pa'], 's' => $src, 't' => $now, 'miss' => $g['p'] === null];
        $info['fetched'] = ($info['fetched'] ?? 0) + 1;
    }
    return 'ok';
}

/** 1º e 2º níveis: Coingecko on-chain (com queda automática para o GeckoTerminal). Os níveis 3 e 4 estão em gm_fetch_extra(). */
function gm_fetch_primary(array &$c, array $need, int $now, callable $http, array &$info): void
{
    $c['calls']   = array_values(array_filter($c['calls'],   function ($t) use ($now) { return $now - (int)$t < 60; }));
    $c['cgcalls'] = array_values(array_filter($c['cgcalls'], function ($t) use ($now) { return $now - (int)$t < 60; }));

    $calls = [];
    foreach ($need as $net => $list) {
        $cg = gm_uses_cg($net, $c, $now);
        foreach (array_chunk($list, $cg ? GM_CG_PLANS[gm_cg_plan()]['chunk'] : GM_CHUNK, true) as $i => $chunk) { $calls[$net . '#' . $i] = ['net' => $net, 'chunk' => $chunk, 'cg' => $cg]; }
    }
    // mais antigo primeiro: sem isso as primeiras redes da lista sempre gastam o orçamento e as últimas nunca atualizam
    uasort($calls, function ($a, $b) use ($c) {
        $age = function ($cl) use ($c) { $m = PHP_INT_MAX; foreach ($cl['chunk'] as $k => $_) { $m = min($m, (int)($c['items'][$k]['t'] ?? 0)); } return $m; };
        return $age($a) <=> $age($b);
    });
    // orçamentos separados: Coingecko (por plano: Pro 300/min, Demo 10/min) e GeckoTerminal público (24/min)
    $roomGt = GM_MAX_CALLS_MIN - count($c['calls']);
    $roomCg = GM_CG_PLANS[gm_cg_plan()]['max_min'] - count($c['cgcalls']);
    $sel = [];
    foreach ($calls as $id => $cl) {
        if ($cl['cg']) { if ($roomCg > 0) { $roomCg--; $sel[$id] = $cl; } else { $info['budget_cut'] = true; } }
        else           { if ($roomGt > 0) { $roomGt--; $sel[$id] = $cl; } else { $info['budget_cut'] = true; } }
    }
    if (!$sel) { return; }

    $urls = [];
    foreach ($sel as $id => $cl) {
        $urls[$id] = gm_call_url($cl['net'], $cl['chunk'], $cl['cg']);
        $c[$cl['cg'] ? 'cgcalls' : 'calls'][] = $now;
    }
    $res = $http($urls);

    $retry = [];   // lotes da Coingecko que falharam: net => [chave => endereço]
    foreach ($sel as $id => $cl) {
        $r = $res[$id] ?? ['code' => 0, 'body' => ''];
        if ($cl['cg']) {
            $info['cg_calls'] = ($info['cg_calls'] ?? 0) + 1;
            $st = gm_apply($c, $cl, $r, $now, $info, 'coingecko');
            if ($st === 'ok') { continue; }
            gm_err($info, 'coingecko', (int)$r['code']);
            if ($st === 'auth' || $st === 'rate') { $c['cg_block'] = $now + GM_CG_BLOCK_S; $info['cg_error'] = $st; }
            $info['cg_fallback'] = ($info['cg_fallback'] ?? 0) + 1;
            foreach ($cl['chunk'] as $k => $addr) { $retry[$cl['net']][$k] = $addr; }
        } else {
            $st = gm_apply($c, $cl, $r, $now, $info, 'geckoterminal');
            if ($st !== 'ok') { gm_err($info, 'geckoterminal', (int)$r['code']); }
            if ($st === 'rate') { $c['block'] = $now + GM_BLOCK_S; $info['blocked'] = true; }
            elseif ($st !== 'ok') { $info['failed'] = ($info['failed'] ?? 0) + 1; }
        }
    }

    // queda para o GeckoTerminal público (respeita o orçamento e a pausa dele)
    if ($retry && (int)$c['block'] <= $now) {
        $fb = []; $fbUrls = [];
        foreach ($retry as $net => $list) {
            foreach (array_chunk($list, GM_CHUNK, true) as $i => $chunk) {
                if (GM_MAX_CALLS_MIN - count($c['calls']) <= 0) { $info['budget_cut'] = true; break 2; }
                $id = 'fb:' . $net . '#' . $i;
                $fb[$id] = ['net' => $net, 'chunk' => $chunk, 'cg' => false];
                $fbUrls[$id] = gm_call_url($net, $chunk, false);
                $c['calls'][] = $now;
            }
        }
        if ($fbUrls) {
            $res2 = $http($fbUrls);
            foreach ($fb as $id => $cl) {
                $r2 = $res2[$id] ?? ['code' => 0, 'body' => ''];
                $st = gm_apply($c, $cl, $r2, $now, $info, 'geckoterminal');
                if ($st !== 'ok') { gm_err($info, 'geckoterminal', (int)$r2['code']); }
                if ($st === 'rate') { $c['block'] = $now + GM_BLOCK_S; $info['blocked'] = true; }
                elseif ($st !== 'ok') { $info['failed'] = ($info['failed'] ?? 0) + 1; }
            }
        }
    }
}

/** Registra em info.errs uma resposta que não foi "ok" (código HTTP; 0 = sem resposta: timeout, DNS ou saída bloqueada pela hospedagem). Serve para diagnosticar. */
function gm_err(array &$info, string $src, int $code): void
{
    $k = $code === 0 ? 'sem resposta' : 'HTTP ' . $code;
    $info['errs'][$src][$k] = ($info['errs'][$src][$k] ?? 0) + 1;
}

/** Itens buscados AGORA que continuam sem preço: rede => [chave => endereço]. */
function gm_still(array $c, array $need, int $now): array
{
    $out = [];
    foreach ($need as $net => $list) {
        foreach ($list as $key => $addr) {
            $e = $c['items'][$key] ?? null;
            $fresh = $e && (int)$e['t'] === $now;
            // (a) a fonte respondeu "sem pool"  OU  (b) a fonte falhou / não foi consultada e o item não foi atualizado nesta rodada.
            // Os fallbacks são fontes reais e independentes: tentar quando a principal cai não inventa número, só aumenta a cobertura.
            if (!$fresh || !empty($e['miss'])) { $out[$net][$key] = $addr; }
        }
    }
    return $out;
}

/** Resposta do DexScreener (lista de pares). Por token fica o par de maior liquidez com liquidez >= GM_DS_MIN_LIQ; o preço é o do token-base do par. */
function gm_apply_ds(array &$c, array $cl, array $r, int $now, array &$info): string
{
    $code = (int)$r['code'];
    if ($code === 429) { return 'rate'; }
    $j = ($code === 200) ? json_decode((string)$r['body'], true) : null;
    if (is_array($j) && isset($j['pairs']) && is_array($j['pairs'])) { $j = $j['pairs']; }
    if (!is_array($j)) { return 'fail'; }
    $best = [];
    foreach ($j as $pr) {
        if (!is_array($pr)) { continue; }
        $k = gm_key($cl['net'], (string)($pr['baseToken']['address'] ?? ''));
        if (!isset($cl['chunk'][$k])) { continue; }
        $liq = gm_num($pr['liquidity']['usd'] ?? null);
        $px = gm_num($pr['priceUsd'] ?? null);
        if ($px === null || $liq === null || $liq < GM_DS_MIN_LIQ) { continue; }
        $n = ($best[$k]['n'] ?? 0) + 1;
        if (!isset($best[$k]) || $liq > $best[$k]['liq']) { $best[$k] = ['pr' => $pr, 'liq' => $liq, 'px' => $px]; }
        $best[$k]['n'] = $n;
    }
    foreach ($best as $k => $b) {
        $pa = (string)($b['pr']['pairAddress'] ?? '');
        $c['items'][$k] = [
            'p' => $b['px'], 'r' => $b['liq'], 'v' => gm_num($b['pr']['volume']['h24'] ?? null),
            'c' => gm_pct($b['pr']['priceChange']['h24'] ?? null), 'cr' => $b['liq'], 'cg' => null,
            'pa' => preg_match('/^[A-Za-z0-9]{20,66}$/', $pa) ? $pa : null,
            's' => 'dexscreener', 't' => $now, 'miss' => false, 'n' => $b['n'],
        ];
        $info['ds_found'] = ($info['ds_found'] ?? 0) + 1;
    }
    return 'ok';
}

/** Resposta de /simple/token_price/{plataforma}: só preço (e volume 24h). Sem pool, sem liquidez. */
function gm_apply_cgs(array &$c, array $cl, array $r, int $now, array &$info): string
{
    $code = (int)$r['code'];
    if ($code === 429) { return 'rate'; }
    if ($code === 401 || $code === 403) { return 'auth'; }
    $j = ($code === 200) ? json_decode((string)$r['body'], true) : null;
    if (!is_array($j)) { return 'fail'; }
    $lc = [];
    foreach ($j as $a => $v) { if (is_array($v)) { $lc[strtolower((string)$a)] = $v; } }
    foreach ($cl['chunk'] as $k => $addr) {
        $v = $lc[strtolower((string)$addr)] ?? null;
        $p = $v ? gm_num($v['usd'] ?? null) : null;
        if ($p === null) { continue; }
        $lu = (isset($v['last_updated_at']) && is_numeric($v['last_updated_at'])) ? (int)$v['last_updated_at'] : null;
        $c['items'][$k] = [
            'p' => $p, 'r' => null, 'v' => gm_num($v['usd_24h_vol'] ?? null), 'c' => null, 'cr' => null, 'cg' => null, 'pa' => null,
            's' => 'coingecko-simple', 't' => $now, 'lu' => $lu, 'miss' => false,
        ];
        $info['cgs_found'] = ($info['cgs_found'] ?? 0) + 1;
    }
    return 'ok';
}

/** Níveis 3 e 4. Só roda para o que ficou sem preço; cada fonte tem orçamento e pausa próprios. */
function gm_fetch_extra(array &$c, array $still, int $now, callable $http, array &$info): void
{
    if (!$still) { return; }
    // fontes consultadas por item (só para explicar o "sem dado"); NÃO grava nada em $c['items'] para quem não tem entrada
    $tried = [];
    foreach ($still as $net => $list) {
        foreach ($list as $k => $_) {
            $e = $c['items'][$k] ?? null;
            $tried[$k] = ($e && !empty($e['miss']) && (int)$e['t'] === $now) ? [(string)($e['s'] ?? 'geckoterminal')] : ['fonte principal (falhou)'];
        }
    }
    // "resolvido" = preço gravado nesta rodada
    $solved = function (string $k) use (&$c, $now): bool { $e = $c['items'][$k] ?? null; return $e && (int)$e['t'] === $now && empty($e['miss']); };
    $c['dscalls'] = array_values(array_filter($c['dscalls'], function ($t) use ($now) { return $now - (int)$t < 60; }));

    // (3) DexScreener
    if ((int)$c['ds_block'] <= $now) {
        $calls = []; $room = GM_DS_MAX_MIN - count($c['dscalls']);
        foreach ($still as $net => $list) {
            if (!isset(GM_DS_CHAIN[$net])) { continue; }
            foreach (array_chunk($list, GM_DS_CHUNK, true) as $i => $chunk) {
                if ($room <= 0) { $info['budget_cut'] = true; break 2; }
                $room--; $calls['ds:' . $net . '#' . $i] = ['net' => $net, 'chunk' => $chunk];
            }
        }
        if ($calls) {
            $urls = [];
            foreach ($calls as $id => $cl) { $urls[$id] = GM_DS_API . GM_DS_CHAIN[$cl['net']] . '/' . implode(',', array_values($cl['chunk'])); $c['dscalls'][] = $now; }
            $res = $http($urls);
            foreach ($calls as $id => $cl) {
                $info['ds_calls'] = ($info['ds_calls'] ?? 0) + 1;
                $r = $res[$id] ?? ['code' => 0, 'body' => ''];
                $st = gm_apply_ds($c, $cl, $r, $now, $info);
                if ($st === 'ok') { foreach ($cl['chunk'] as $k => $_) { $tried[$k][] = 'dexscreener'; } }
                else {
                    gm_err($info, 'dexscreener', (int)$r['code']);
                    foreach ($cl['chunk'] as $k => $_) { $tried[$k][] = 'dexscreener (falhou)'; }
                    if ($st === 'rate') { $c['ds_block'] = $now + GM_DS_BLOCK_S; $info['ds_blocked'] = true; }
                }
            }
        }
    }

    // (4) Coingecko por contrato: tudo o que ainda não tem preço (sem pool OU fonte principal caída). Precisa de chave e rede liberada no plano.
    $left = [];
    foreach ($still as $net => $list) {
        foreach ($list as $k => $addr) { if (!$solved($k)) { $left[$net][$k] = $addr; } }
    }
    if ($left) {
        $pl = GM_CG_PLANS[gm_cg_plan()]; $room = $pl['max_min'] - count($c['cgcalls']); $calls = [];
        foreach ($left as $net => $list) {
            if (!isset(GM_CGS_PLATFORM[$net]) || !gm_uses_cg((string)$net, $c, $now)) { continue; }
            foreach (array_chunk($list, GM_CGS_CHUNK, true) as $i => $chunk) {
                if ($room <= 0) { $info['budget_cut'] = true; break 2; }
                $room--; $calls['cgs:' . $net . '#' . $i] = ['net' => $net, 'chunk' => $chunk];
            }
        }
        if ($calls) {
            $urls = [];
            foreach ($calls as $id => $cl) {
                $urls[$id] = ['url' => GM_CGS_BASE[gm_cg_plan()] . GM_CGS_PLATFORM[$cl['net']] . '?contract_addresses=' . implode(',', array_values($cl['chunk'])) . '&vs_currencies=usd&include_24hr_vol=true&include_last_updated_at=true&precision=full',
                              'headers' => [$pl['header'] . ': ' . gm_cg_key()]];
                $c['cgcalls'][] = $now;
            }
            $res = $http($urls);
            foreach ($calls as $id => $cl) {
                $info['cgs_calls'] = ($info['cgs_calls'] ?? 0) + 1;
                $r = $res[$id] ?? ['code' => 0, 'body' => ''];
                $st = gm_apply_cgs($c, $cl, $r, $now, $info);
                if ($st === 'ok') { foreach ($cl['chunk'] as $k => $_) { $tried[$k][] = 'coingecko-simple'; } }
                else {
                    gm_err($info, 'coingecko-simple', (int)$r['code']);
                    foreach ($cl['chunk'] as $k => $_) { $tried[$k][] = 'coingecko-simple (falhou)'; }
                    if ($st === 'auth' || $st === 'rate') { $c['cg_block'] = $now + GM_CG_BLOCK_S; $info['cg_error'] = $st; }
                }
            }
        }
    }

    // o que continua sem preço: "sem pool" (entrada miss) guarda o que foi consultado no cache; "falha" não grava nada (tenta de novo na próxima visita)
    foreach ($tried as $k => $list) {
        if ($solved($k)) { continue; }
        $e = $c['items'][$k] ?? null;
        if ($e && !empty($e['miss']) && (int)$e['t'] === $now) { $c['items'][$k]['tr'] = $list; }
        else { $info['tried'][$k] = $list; }
    }
}

/** Busca os itens pendentes: níveis 1–2 (gm_fetch_primary) e, para o que continuar sem pool, níveis 3–4 (gm_fetch_extra). */
function gm_fetch(array &$c, array $need, int $now, callable $http, array &$info): void
{
    gm_fetch_primary($c, $need, $now, $http, $info);
    gm_fetch_extra($c, gm_still($c, $need, $now), $now, $http, $info);
}

/** Interpreta ?i=rede:endereço,... → [$want, $bad] */
function gm_parse_items(string $raw): array
{
    $want = [];
    $bad = [];
    $allow = gm_allow_set();
    foreach (array_slice(array_filter(array_map('trim', explode(',', $raw)), 'strlen'), 0, GM_MAX_ITEMS) as $s) {
        $p = explode(':', $s, 2);
        if (count($p) !== 2 || !gm_valid($p[0], $p[1])) { $bad[] = $s; continue; }
        $key = gm_key($p[0], $p[1]);
        if ($allow !== null && !isset($allow[$key])) { $bad[] = $s; continue; }
        $want[$s] = ['net' => $p[0], 'addr' => $p[1], 'key' => $key];
    }
    return [$want, $bad];
}

/** Resolve os itens pedidos (cache → busca se preciso) e monta a resposta. */
function gm_handle(array $wantByOrig, array $bad, int $now, callable $http): array
{
    // $wantByOrig: "item como enviado" => ['net','addr','key']; o cache usa 'key' (EVM em minúsculas)
    $want = [];
    foreach ($wantByOrig as $orig => $w) { $want[$w['key']] = $w; }
    $c = gm_load();
    $info = ['fetched' => 0, 'blocked' => $c['block'] > $now, 'busy' => false, 'budget_cut' => false, 'cg_enabled' => gm_cg_enabled(), 'cg_plan' => gm_cg_enabled() ? gm_cg_plan() : null];

    $need = gm_need_now($c, $want, $now);
    if ($need) {
        $lk = @fopen(gm_dir() . '/gt_cache.lock', 'c');
        if ($lk && flock($lk, LOCK_EX | LOCK_NB)) {
            $c = gm_load();                       // outro processo pode ter atualizado enquanto esperávamos
            $need = gm_need_now($c, $want, $now);
            if ($need) { gm_fetch($c, $need, $now, $http, $info); gm_save($c, $now); }
            flock($lk, LOCK_UN);
        } else {
            $info['busy'] = true;                 // alguém já está buscando: entrega o cache que houver
        }
        if ($lk) { fclose($lk); }
    }

    $items = [];
    foreach ($wantByOrig as $orig => $w) {
        $e = $c['items'][$w['key']] ?? null;
        if ($e && ($now - (int)$e['t']) <= GM_STALE_MAX) {
            if (!empty($e['miss'])) {
                $tr = (isset($e['tr']) && is_array($e['tr']) && $e['tr']) ? implode(', ', array_map('strval', $e['tr'])) : (string)($e['s'] ?? 'geckoterminal');
                $items[$orig] = ['usd' => null, 'why' => 'sem pool negociando (' . $tr . ')', 't' => (int)$e['t']];
            } else {
                $items[$orig] = [
                    'usd' => round((float)$e['p'], 8),
                    'reserve_usd' => $e['r'] !== null ? round((float)$e['r'], 2) : null,
                    'vol24_usd' => $e['v'] !== null ? round((float)$e['v'], 2) : null,
                    'chg24_pct' => isset($e['c']) ? round((float)$e['c'], 2) : null,            // variação 24h do pool mais líquido (indicativo)
                    'chg24_reserve_usd' => isset($e['cr']) ? round((float)$e['cr'], 2) : null,   // reserva desse pool: use para julgar o ruído
                    't' => (int)(!empty($e['lu']) ? $e['lu'] : $e['t']),   // idade real do preço quando a fonte informa (coingecko-simple)
                    'stale' => ($now - (int)$e['t']) > gm_ttl($w['net']) || (!empty($e['lu']) && ($now - (int)$e['lu']) > GM_STALE_MAX),
                    'src' => (string)($e['s'] ?? 'geckoterminal'),   // 'coingecko' | 'geckoterminal' | 'dexscreener' | 'coingecko-simple' (só preço, sem pool)
                    'pools_n' => isset($e['n']) ? (int)$e['n'] : null,   // quantos pools acima do mínimo o DexScreener achou
                    'coingecko_id' => $e['cg'] ?? null,
                    'pool' => $e['pa'] ?? null,   // endereço do pool mais profundo (para ?pool= do pricescall_history.php)
                ];
            }
        } else {
            $tr = $info['tried'][$w['key']] ?? null;
            $items[$orig] = ['usd' => null, 'why' => $info['blocked'] ? 'fonte de preço com limite de uso, tente em instantes' : ($tr ? 'fontes indisponíveis agora (' . implode(', ', $tr) . ')' : 'sem dado ainda')];
        }
    }
    return ['ok' => true, 'v' => GM_VERSION, 'ts' => $now, 'items' => $items, 'bad' => $bad, 'info' => $info];
}

function gm_main(): void
{
    header('Access-Control-Allow-Origin: *');
    header('Access-Control-Allow-Methods: GET, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type');
    header('Access-Control-Max-Age: 86400');
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') { http_response_code(204); return; }
    [$want, $bad] = gm_parse_items((string)($_GET['i'] ?? ''));
    $out = gm_handle($want, $bad, time(), 'gm_http');
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION | JSON_PARTIAL_OUTPUT_ON_ERROR);
}

if (!defined('GM_NO_MAIN')) { gm_main(); }