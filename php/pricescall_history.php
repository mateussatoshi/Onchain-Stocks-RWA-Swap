<?php
/*
 * pricescall_history.php v1.0.0: histórico de prêmio/desconto de um token Solana vs. a ação real, no FECHAMENTO de cada pregão da NYSE.
 *
 *   GET pricescall_history.php?mint=<mint>&pool=<endereço do pool>&sym=<TICKER>&days=30
 *   (o endereço do pool vem de pricescall_multi.php, campo "pool" de cada item)
 *
 * Método (para o número ser comparável):
 *   - Preço do token: vela de 1 hora do pool (Coingecko on-chain OHLCV, currency=usd, token=<mint>; se a Coingecko falhar, GeckoTerminal público, e a resposta diz qual serviu) cuja hora TERMINA no fechamento
 *     da NYSE (16:00 de NY; 13:00 nos dias de fechamento antecipado). Usa o fechamento (close) dessa vela.
 *   - Referência: fechamento diário oficial da ação (Stooq; se falhar, Yahoo).
 *   - prêmio % = (preço do pool ÷ fechamento da ação − 1) × 100.
 *   - Dia em que o pool não negociou naquela hora NÃO entra na série (sem preenchimento): aparece em "skipped".
 *   - Dias sem pregão (fim de semana, feriado) não existem na referência, logo não aparecem.
 * Limites conhecidos: o fechamento da ação pode vir ajustado por split e não por dividendo; |prêmio| > 25% recebe flag "check_split_or_dividend".
 */

define('PRICESCALL_NO_MAIN', 1);
require_once __DIR__ . '/pricescall.php';

const HIST_VERSION = '1.0.0';
const HIST_MAX_DAYS = 40;          // 1 chamada de até 1000 velas horárias
const HIST_THIN_USD = 1000.0;      // volume (USD) da vela do fechamento abaixo disso = "thin"
const HIST_FLAG_PCT = 25.0;
const HIST_CACHE_S = 1800;         // o histórico só muda no fechamento: cache de 30 min protege a cota
const HIST_STALE_S = 1209600;       // se TODAS as fontes ao vivo falharem, serve a última cópia boa por até 14 dias (marcada como stale)
const HIST_FAIL_COOLDOWN_S = 120;  // depois de uma falha ao vivo, não insiste por 2 min quando há cópia boa (resposta rápida, sem martelar as APIs)
const HIST_NYSE_EARLY = ['2026-11-27' => 1, '2026-12-24' => 1, '2027-11-26' => 1];   // fecham às 13:00 (nyse.com/markets/hours-calendars)

/* ───────────── lógica pura (testada offline) ───────────── */

/** Instante (epoch) do fechamento da NYSE nesse dia. */
function hist_close_ts(string $date): int
{
    $hm = isset(HIST_NYSE_EARLY[$date]) ? '13:00:00' : '16:00:00';
    return (new DateTimeImmutable($date . ' ' . $hm, new DateTimeZone('America/New_York')))->getTimestamp();
}

/** CSV do Stooq (Date,Open,High,Low,Close,Volume) → ['YYYY-MM-DD' => close]. Vazio se for HTML (exige apikey) ou inválido. */
function hist_parse_stooq(string $body): array
{
    if ($body === '' || stripos($body, '<html') !== false) { return []; }
    $out = [];
    foreach (preg_split('/\r?\n/', trim($body)) as $i => $line) {
        $c = str_getcsv($line);
        if ($i === 0 || count($c) < 5 || !preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$c[0])) { continue; }
        if (is_numeric($c[4]) && (float)$c[4] > 0) { $out[$c[0]] = (float)$c[4]; }
    }
    return $out;
}

/** JSON do Yahoo (/v8/finance/chart?interval=1d) → ['YYYY-MM-DD' => close]. A data é a de Nova York. */
function hist_parse_yahoo(string $body): array
{
    $j = json_decode($body, true);
    $r = is_array($j) ? ($j['chart']['result'][0] ?? null) : null;
    $ts = is_array($r) ? ($r['timestamp'] ?? null) : null;
    $cl = is_array($r) ? ($r['indicators']['quote'][0]['close'] ?? null) : null;
    if (!is_array($ts) || !is_array($cl)) { return []; }
    $ny = new DateTimeZone('America/New_York'); $out = [];
    foreach ($ts as $i => $t) {
        if (isset($cl[$i]) && is_numeric($cl[$i]) && (float)$cl[$i] > 0 && is_numeric($t)) {
            $out[(new DateTimeImmutable('@' . (int)$t))->setTimezone($ny)->format('Y-m-d')] = (float)$cl[$i];
        }
    }
    return $out;
}

/** JSON do OHLCV da Coingecko → lista de [ts, open, high, low, close, volume]. */
function hist_parse_ohlcv(string $body): array
{
    $j = json_decode($body, true);
    $l = is_array($j) ? ($j['data']['attributes']['ohlcv_list'] ?? null) : null;
    if (!is_array($l)) { return []; }
    $out = [];
    foreach ($l as $r) {
        if (is_array($r) && count($r) >= 6 && is_numeric($r[0]) && is_numeric($r[4]) && (float)$r[4] > 0) {
            $out[] = [(int)$r[0], (float)$r[1], (float)$r[2], (float)$r[3], (float)$r[4], is_numeric($r[5]) ? (float)$r[5] : 0.0];
        }
    }
    return $out;
}

/**
 * Monta a série. $ohlcv = velas horárias (qualquer ordem; ts = início da vela), $ref = ['YYYY-MM-DD' => fechamento da ação].
 * Só considera dias cujo fechamento já passou e que estão na janela de $days dias.
 */
function hist_build(array $ohlcv, array $ref, int $days, int $nowTs, float $thinUsd = HIST_THIN_USD): array
{
    $by = [];
    foreach ($ohlcv as $r) { $by[(int)$r[0]] = $r; }
    $from = $nowTs - $days * 86400;
    $series = []; $skipped = [];
    ksort($ref);
    foreach ($ref as $date => $refClose) {
        $closeTs = hist_close_ts((string)$date);
        if ($closeTs > $nowTs || $closeTs < $from) { continue; }
        $c = $by[$closeTs - 3600] ?? null;   // a vela que TERMINA no fechamento
        if ($c === null) { $skipped[] = ['date' => (string)$date, 'reason' => 'no_pool_trade_in_last_hour']; continue; }
        $pct = ($c[4] / $refClose - 1) * 100;
        $series[] = [
            'date' => (string)$date, 'ref_close' => $refClose, 'pool_close' => $c[4], 'premium_pct' => round($pct, 2),
            'pool_volume_usd' => round($c[5], 2),
            'thin' => $c[5] < $thinUsd,
            'flag' => abs($pct) > HIST_FLAG_PCT ? 'check_split_or_dividend' : null,
        ];
    }
    $p = array_column($series, 'premium_pct'); sort($p); $n = count($p);
    $summary = ['n' => $n, 'n_skipped' => count($skipped)];
    if ($n) {
        $summary += ['median_pct' => round($n % 2 ? $p[intdiv($n, 2)] : ($p[$n / 2 - 1] + $p[$n / 2]) / 2, 2), 'mean_pct' => round(array_sum($p) / $n, 2), 'min_pct' => $p[0], 'max_pct' => $p[$n - 1],
                     'n_flagged' => count(array_filter($series, function ($x) { return $x['flag'] !== null; })), 'n_thin' => count(array_filter($series, function ($x) { return $x['thin']; }))];
    }
    return ['series' => $series, 'skipped' => $skipped, 'summary' => $summary];
}

/* ───────────── rede ───────────── */

function hist_valid(array $q): array
{
    $b58 = '/^[1-9A-HJ-NP-Za-km-z]{32,44}$/';
    $mint = (string)($q['mint'] ?? ''); $pool = (string)($q['pool'] ?? ''); $sym = strtoupper((string)($q['sym'] ?? ''));
    $days = (int)($q['days'] ?? 30);
    if (!preg_match($b58, $mint)) { return [null, 'mint inválido']; }
    if (!preg_match($b58, $pool)) { return [null, 'pool inválido']; }
    if (!preg_match('/^[A-Z][A-Z0-9.\-]{0,9}$/', $sym)) { return [null, 'sym inválido']; }
    return [['mint' => $mint, 'pool' => $pool, 'sym' => $sym, 'days' => max(5, min(HIST_MAX_DAYS, $days ?: 30))], null];
}

/** Busca (OHLCV + referência) e monta a resposta. $http tem a assinatura de http_multi($reqs, $cfg). */
function hist_run(array $cfg, array $v, int $nowTs, callable $http): array
{
    $cg = (string)$cfg['endpoints']['coingecko'];
    $ohlcvUrl = $cg . '/onchain/networks/solana/pools/' . rawurlencode($v['pool']) . '/ohlcv/hour?aggregate=1&limit=1000&currency=usd&token=' . rawurlencode($v['mint']);
    $d1 = gmdate('Ymd', $nowTs - ($v['days'] + 5) * 86400); $d2 = gmdate('Ymd', $nowTs);
    $sk = (string)($cfg['keys']['stooq'] ?? '');
    $stooqSym = strtolower(str_replace('.', '-', $v['sym'])) . '.us';
    $ep = $cfg['endpoints'];
    $ua = 'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
    $ypath = '/v8/finance/chart/' . rawurlencode($v['sym']) . '?range=3mo&interval=1d';
    $reqs = [
        'ohlcv' => ['urls' => [$ohlcvUrl], 'headers' => cg_headers($cfg)],
        'stooq' => ['urls' => [$ep['stooq'] . '/q/d/l/?s=' . rawurlencode($stooqSym) . '&i=d&d1=' . $d1 . '&d2=' . $d2 . ($sk !== '' ? '&apikey=' . rawurlencode($sk) : '')]],
        'yahoo' => ['urls' => [$ep['yahoo'] . $ypath, ($ep['yahoo2'] ?? $ep['yahoo']) . $ypath], 'headers' => [$ua]],
    ];
    $res = $http($reqs);
    $ok = function ($r) { return is_array($r) && ($r['err'] ?? null) === null && (int)($r['code'] ?? 0) >= 200 && (int)$r['code'] < 300 && is_string($r['body'] ?? null); };

    $out = ['ok' => false, 'v' => HIST_VERSION, 'ts' => $nowTs, 'mint' => $v['mint'], 'pool' => $v['pool'], 'sym' => $v['sym'], 'days' => $v['days'], 'sources' => []];
    $ohlcv = $ok($res['ohlcv'] ?? null) ? hist_parse_ohlcv($res['ohlcv']['body']) : [];
    $poolSrc = 'coingecko_onchain_ohlcv_hour';
    if (!$ohlcv) {
        /* Fallback: API pública do GeckoTerminal (mesmo dado on-chain, sem chave). A chave da Coingecko NUNCA vai para outro host:
           é uma 2ª chamada separada, sem o cabeçalho de autenticação. Só roda quando a Coingecko falhou (429, 5xx, timeout). */
        $cgWhy = isset($res['ohlcv']['code']) && (int)$res['ohlcv']['code'] > 0 ? 'HTTP ' . (int)$res['ohlcv']['code'] : 'sem resposta';
        $gt = rtrim((string)($cfg['endpoints']['geckoterminal'] ?? 'https://api.geckoterminal.com/api/v2'), '/');
        $gtUrl = $gt . '/networks/solana/pools/' . rawurlencode($v['pool']) . '/ohlcv/hour?aggregate=1&limit=1000&currency=usd&token=' . rawurlencode($v['mint']);
        $r2 = $http(['ohlcv_gt' => ['urls' => [$gtUrl]]]);
        $g = $r2['ohlcv_gt'] ?? null;
        $ohlcv = $ok($g) ? hist_parse_ohlcv($g['body']) : [];
        if (!$ohlcv) {
            $gtWhy = is_array($g) && (int)($g['code'] ?? 0) > 0 ? 'HTTP ' . (int)$g['code'] : 'sem resposta';
            $out['error'] = 'sem velas do pool (Coingecko OHLCV: ' . $cgWhy . '; GeckoTerminal: ' . $gtWhy . ')';
            return $out;
        }
        $poolSrc = 'geckoterminal_ohlcv_hour';
        $out['pool_price_fallback'] = true;
    }

    $ref = $ok($res['stooq'] ?? null) ? hist_parse_stooq($res['stooq']['body']) : [];
    $refSrc = 'stooq';
    if (!$ref) { $ref = $ok($res['yahoo'] ?? null) ? hist_parse_yahoo($res['yahoo']['body']) : []; $refSrc = 'yahoo'; }
    if (!$ref) { $out['error'] = 'sem fechamento da ação (Stooq e Yahoo falharam; o Stooq exige keys.stooq)'; return $out; }

    $out += hist_build($ohlcv, $ref, $v['days'], $nowTs);
    $out['ok'] = true;
    $out['sources'] = ['pool_price' => $poolSrc, 'stock_close' => $refSrc];
    $out['method'] = 'Última vela horária do pool antes do fechamento da NYSE vs. fechamento diário da ação; dias sem negociação no pool são omitidos (sem preenchimento).';
    return $out;
}

/**
 * Cache + falha segura. Retorna [payload, http_status].
 *   1. cópia boa com menos de HIST_CACHE_S → devolve, sem chamar ninguém;
 *   2. senão busca ao vivo (hist_run). Só SUCESSO é gravado;
 *   3. se o ao vivo falhar e existir cópia boa com menos de HIST_STALE_S → devolve a cópia marcada stale=true (com a data original em "ts"
 *      e o motivo em "live_error"), em vez de erro. Os números antigos continuam corretos (fechamentos passados não mudam); só faltam os dias novos;
 *   4. sem cópia boa → erro explícito (502), nunca série inventada.
 * A idade vem do campo "ts" gravado dentro do arquivo (não do mtime), e a última falha (hora e motivo) fica em $file.fail.
 */
function hist_cached(string $file, array $cfg, array $v, int $now, callable $http): array
{
    $saved = null; $age = PHP_INT_MAX;
    if (is_file($file)) {
        $j = json_decode((string)@file_get_contents($file), true);
        if (is_array($j) && !empty($j['ok']) && isset($j['ts'])) { $saved = $j; $age = $now - (int)$j['ts']; }
    }
    if ($saved !== null && $age >= 0 && $age < HIST_CACHE_S) { $saved['cached'] = true; return [$saved, 200]; }

    $fail = json_decode((string)@file_get_contents($file . '.fail'), true);
    $failedAt = is_array($fail) ? (int)($fail['t'] ?? 0) : 0;
    if ($saved !== null && $age < HIST_STALE_S && $failedAt > 0 && ($now - $failedAt) >= 0 && ($now - $failedAt) < HIST_FAIL_COOLDOWN_S) {
        $saved['cached'] = true; $saved['stale'] = true; $saved['live_error'] = (string)($fail['e'] ?? 'fontes ao vivo indisponíveis');
        return [$saved, 200];
    }

    $out = hist_run($cfg, $v, $now, $http);
    if (!empty($out['ok'])) {
        @file_put_contents($file, json_encode($out), LOCK_EX);
        @unlink($file . '.fail');
        $out['cached'] = false;
        return [$out, 200];
    }
    @file_put_contents($file . '.fail', json_encode(['t' => $now, 'e' => (string)($out['error'] ?? '?')]), LOCK_EX);
    if ($saved !== null && $age < HIST_STALE_S) {
        $saved['cached'] = true; $saved['stale'] = true; $saved['live_error'] = (string)($out['error'] ?? '?');
        return [$saved, 200];
    }
    $out['cached'] = false;
    return [$out, 502];
}

/* ───────────── entrada web ───────────── */

if (PHP_SAPI !== 'cli' && isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === realpath(__FILE__)) {
    $cfg = cfg_load();
    cors_guard($cfg);
    [$v, $err] = hist_valid($_GET);
    if ($err !== null) { send_json(['ok' => false, 'v' => HIST_VERSION, 'error' => $err], 400); exit; }

    $dir = data_dir($cfg);
    $file = $dir . '/hist_' . md5(json_encode($v)) . '.json';
    $GLOBALS['pc_t0'] = microtime(true); $GLOBALS['pc_budget'] = 25.0;
    [$out, $code] = hist_cached($file, $cfg, $v, time(), function (array $reqs) use ($cfg) { return http_multi($reqs, $cfg); });
    send_json($out, $code);
}
