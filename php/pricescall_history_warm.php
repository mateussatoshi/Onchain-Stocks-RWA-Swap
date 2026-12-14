<?php
/**
 * pricescall_history_warm.php: pré-aquece o cache do Premium history (só linha de comando / cron).
 *
 * Por quê: o histórico bom fica guardado em disco. Se Coingecko, GeckoTerminal, Stooq ou Yahoo falharem na hora de uma avaliação,
 * o painel serve essa cópia (marcada como "stale", com a data) em vez de mostrar erro. Este script garante que a cópia exista
 * para os tokens que mais serão abertos, antes de qualquer visita.
 *
 * Uso (na pasta php/):
 *   php pricescall_history_warm.php                     → os 40 tokens Solana mais líquidos
 *   php pricescall_history_warm.php NVDA TSLA AAPL      → só esses tickers (todas as versões Solana deles)
 *   php pricescall_history_warm.php --max=80 --min-liq=20000
 *
 * Precisa do cache de preços (php/pricescall_data/gt_cache.json) para saber o pool de cada token: rode antes
 *   php pricescall_warm.php            (ou abra a aba Market uma vez).
 *
 * Cron sugerido (cPanel, a cada 30 min):  /usr/local/bin/php /home/USUARIO/public_html/php/pricescall_history_warm.php --max=60 >/dev/null 2>&1
 * Respeita o cache de 30 min (não chama a API de quem já está fresco) e espera 1,2 s entre chamadas ao vivo.
 */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once __DIR__ . '/pricescall_history.php';

$max = 40; $minLiq = 5000.0; $only = [];
foreach (array_slice($argv, 1) as $a) {
    if (preg_match('/^--max=(\d+)$/', $a, $m)) { $max = max(1, min(300, (int)$m[1])); }
    elseif (preg_match('/^--min-liq=(\d+(?:\.\d+)?)$/', $a, $m)) { $minLiq = (float)$m[1]; }
    elseif (preg_match('/^[A-Za-z][A-Za-z0-9.\-]{0,9}$/', $a)) { $only[strtoupper($a)] = true; }
    else { fwrite(STDERR, "argumento ignorado: $a\n"); }
}

$cfg = cfg_load();

// 1) tokens Solana do catálogo: ticker + mint
$js = dirname(__DIR__) . '/js/data/tokens3.js';
$txt = is_file($js) ? (string)file_get_contents($js) : '';
$toks = [];
if (preg_match_all('/\{[^{}]*"chain":\s*"solana"[^{}]*\}/', $txt, $mm)) {
    foreach ($mm[0] as $raw) {
        $o = json_decode($raw, true);
        if (is_array($o) && !empty($o['address']) && !empty($o['ticker'])) { $toks[$o['address']] = strtoupper((string)$o['ticker']); }
    }
}
if (!$toks) { fwrite(STDERR, "nenhum token Solana em js/data/tokens3.js\n"); exit(1); }

// 2) pool mais profundo e liquidez, do cache de preços
$gt = json_decode((string)@file_get_contents(__DIR__ . '/pricescall_data/gt_cache.json'), true);
$items = is_array($gt) && is_array($gt['items'] ?? null) ? $gt['items'] : [];
if (!$items) { fwrite(STDERR, "cache de preços vazio: rode antes 'php pricescall_warm.php' (ou abra a aba Market)\n"); exit(1); }

$cand = [];
foreach ($toks as $mint => $tk) {
    if ($only && !isset($only[$tk])) { continue; }
    $it = $items['solana:' . $mint] ?? null;
    if (!is_array($it) || empty($it['pa']) || (float)($it['r'] ?? 0) < $minLiq) { continue; }
    $cand[] = ['mint' => $mint, 'pool' => (string)$it['pa'], 'sym' => $tk, 'liq' => (float)$it['r']];
}
usort($cand, function ($a, $b) { return $b['liq'] <=> $a['liq']; });
if (!$only) { $cand = array_slice($cand, 0, $max); }
if (!$cand) { fwrite(STDERR, "nenhum token com pool e liquidez >= $minLiq no cache de preços\n"); exit(1); }

// 3) aquece (mesma chave de arquivo que a página usa: days=30)
$dir = data_dir($cfg);
$http = function (array $reqs) use ($cfg) { return http_multi($reqs, $cfg); };
$n = ['fresh' => 0, 'live' => 0, 'stale' => 0, 'fail' => 0];
foreach ($cand as $c) {
    [$v, $err] = hist_valid(['mint' => $c['mint'], 'pool' => $c['pool'], 'sym' => $c['sym'], 'days' => 30]);
    if ($err !== null) { echo str_pad($c['sym'], 8), "inválido: $err\n"; $n['fail']++; continue; }
    $file = $dir . '/hist_' . md5(json_encode($v)) . '.json';
    $GLOBALS['pc_t0'] = microtime(true); $GLOBALS['pc_budget'] = 25.0;
    [$out, $code] = hist_cached($file, $cfg, $v, time(), $http);
    if ($code !== 200) { $n['fail']++; echo str_pad($c['sym'], 8), 'FALHOU  ', $out['error'] ?? '?', "\n"; sleep(1); continue; }
    $kind = !empty($out['stale']) ? 'stale' : (!empty($out['cached']) ? 'fresh' : 'live');
    $n[$kind]++;
    echo str_pad($c['sym'], 8), str_pad($kind, 7), 'dias=', $out['summary']['n'] ?? 0, '  pulados=', $out['summary']['n_skipped'] ?? 0,
        ($kind === 'live' && !empty($out['pool_price_fallback']) ? '  (via GeckoTerminal)' : ''), ($kind === 'stale' ? '  motivo: ' . ($out['live_error'] ?? '?') : ''), "\n";
    if ($kind !== 'fresh') { usleep(1200000); }
}
echo "\nresumo: ", json_encode($n), "\n";
exit($n['fail'] ? 1 : 0);
