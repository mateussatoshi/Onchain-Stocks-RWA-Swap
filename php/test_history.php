<?php
/* Testes offline do histórico de prêmio (pricescall_history.php). Sem rede: o HTTP é simulado.  Uso: php tests/test_history.php */
putenv('CG_API_KEY=KEY-SECRETA-123'); putenv('CG_PLAN=demo'); putenv('PRICESCALL_CONFIG=/nonexistent');
require __DIR__ . '/../php/pricescall_history.php';

$fail = 0;
function t(string $name, callable $f): void { global $fail; try { $r = $f(); if ($r === true) { echo "PASS  $name\n"; } else { $fail++; echo "FAIL  $name: " . (is_string($r) ? $r : 'falso') . "\n"; } } catch (Throwable $e) { $fail++; echo "FAIL  $name: " . $e->getMessage() . "\n"; } }
function eq($a, $b, string $m = ''): bool|string { return $a === $b ? true : "$m esperado " . json_encode($b) . " veio " . json_encode($a); }
$utc = function (string $s): int { return (new DateTimeImmutable($s, new DateTimeZone('UTC')))->getTimestamp(); };

t('fechamento: EST = 21:00Z, EDT = 20:00Z, antecipado = 13:00 NY', function () use ($utc) {
    return eq(hist_close_ts('2026-12-04'), $utc('2026-12-04T21:00:00'), 'EST')
        ?: eq(hist_close_ts('2026-07-01'), $utc('2026-07-01T20:00:00'), 'EDT')
        ?: eq(hist_close_ts('2026-12-24'), $utc('2026-12-24T18:00:00'), 'early');
});

$now = $utc('2027-01-05T00:00:00');
// referência: ter 01/12, qua 02/12, qui 03/12, sex 04/12, qui 24/12 (fecha 13h); e um dia antigo fora da janela de 30 dias
$ref = ['2026-12-01' => 100.0, '2026-12-02' => 100.0, '2026-12-03' => 100.0, '2026-12-04' => 100.0, '2026-12-24' => 200.0, '2026-10-01' => 100.0, '2027-01-06' => 100.0];
$candle = function (int $closeTs, float $c, float $v = 5000.0): array { return [$closeTs - 3600, $c, $c, $c, $c, $v]; };
$ohlcv = [
    $candle(hist_close_ts('2026-12-01'), 105.0),                 // +5%
    $candle(hist_close_ts('2026-12-02'), 130.0),                 // +30% => flag
    [hist_close_ts('2026-12-03') - 7200, 99, 99, 99, 99, 9000.0], // vela UMA HORA ANTES do fechamento: NÃO pode ser usada
    $candle(hist_close_ts('2026-12-04'), 98.0, 500.0),           // -2%, volume baixo => thin
    [$utc('2026-12-24T20:00:00') - 3600, 1, 1, 1, 1, 9000.0],    // 16:00 NY no dia de fechamento 13h: NÃO vale
    $candle(hist_close_ts('2026-12-24'), 190.0),                 // vela correta do fechamento antecipado: -5%
    $candle(hist_close_ts('2026-10-01'), 100.0),                 // fora da janela
];
shuffle($ohlcv);   // ordem das velas não pode importar
$r = hist_build($ohlcv, $ref, 40, $now);
$by = []; foreach ($r['series'] as $x) { $by[$x['date']] = $x; }

t('prêmio = (pool/ação − 1) × 100', function () use ($by) { return eq($by['2026-12-01']['premium_pct'], 5.0) ?: eq($by['2026-12-04']['premium_pct'], -2.0); });
t('|prêmio| > 25% recebe flag; normal não', function () use ($by) { return eq($by['2026-12-02']['flag'], 'check_split_or_dividend') ?: eq($by['2026-12-01']['flag'], null); });
t('volume baixo na vela do fechamento = thin', function () use ($by) { return eq($by['2026-12-04']['thin'], true) ?: eq($by['2026-12-01']['thin'], false); });
t('sem preenchimento: dia sem vela do fechamento vai para skipped', function () use ($r) { return eq(in_array('2026-12-03', array_column($r['skipped'], 'date'), true), true) ?: eq(isset(array_column($r['series'], null, 'date')['2026-12-03']), false); });
t('fechamento antecipado usa a vela das 13h NY', function () use ($by) { return eq($by['2026-12-24']['premium_pct'], -5.0); });
t('fora da janela e dia futuro não entram', function () use ($r) { $d = array_column($r['series'], 'date'); return eq(in_array('2026-10-01', $d, true) || in_array('2027-01-06', $d, true), false); });
t('série em ordem crescente de data', function () use ($r) { $d = array_column($r['series'], 'date'); $s = $d; sort($s); return eq($d, $s); });
t('resumo: n, mediana, min, max, flagged, thin', function () use ($r) {
    $s = $r['summary'];   // pontos: +5, +30, -2, -5  → mediana (−2 e +5)/2 = 1.5
    return eq($s['n'], 4) ?: eq($s['n_skipped'], 1) ?: eq($s['median_pct'], 1.5) ?: eq($s['min_pct'], -5.0) ?: eq($s['max_pct'], 30.0) ?: eq($s['n_flagged'], 1) ?: eq($s['n_thin'], 1);
});
t('sem dados: resumo só com contagens', function () use ($now) { $x = hist_build([], ['2026-12-01' => 100.0], 40, $now); return eq($x['series'], []) ?: eq($x['summary'], ['n' => 0, 'n_skipped' => 1]); });

t('parse Stooq: CSV ok; HTML (apikey) e lixo = vazio', function () {
    $csv = "Date,Open,High,Low,Close,Volume\n2026-12-03,10,11,9,10.5,100\n2026-12-04,10,11,9,abc,100\n";
    return eq(hist_parse_stooq($csv), ['2026-12-03' => 10.5]) ?: eq(hist_parse_stooq('<html>get apikey</html>'), []) ?: eq(hist_parse_stooq(''), []);
});
t('parse Yahoo: data em Nova York; close nulo ignorado', function () use ($utc) {
    $j = json_encode(['chart' => ['result' => [['timestamp' => [$utc('2026-12-04T14:30:00'), $utc('2026-12-05T14:30:00')], 'indicators' => ['quote' => [['close' => [101.5, null]]]]]]]]);
    return eq(hist_parse_yahoo($j), ['2026-12-04' => 101.5]) ?: eq(hist_parse_yahoo('{}'), []);
});
t('parse OHLCV da Coingecko', function () {
    $j = json_encode(['data' => ['attributes' => ['ohlcv_list' => [[1700003600, 1, 2, 0.5, 1.5, 1000], [1700000000, 1, 1, 1, 1, 5], ['x']]]]]);
    $o = hist_parse_ohlcv($j); return eq(count($o), 2) ?: eq($o[0], [1700003600, 1.0, 2.0, 0.5, 1.5, 1000.0]) ?: eq(hist_parse_ohlcv('lixo'), []);
});
t('validação de parâmetros', function () {
    $b = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
    [$v, $e] = hist_valid(['mint' => $b, 'pool' => $b, 'sym' => 'nvda', 'days' => 999]);
    return eq($e, null) ?: eq($v['sym'], 'NVDA') ?: eq($v['days'], 40, 'teto de dias') ?: eq(hist_valid(['mint' => 'x', 'pool' => $b, 'sym' => 'A'])[1], 'mint inválido')
        ?: eq(hist_valid(['mint' => $b, 'pool' => $b, 'sym' => '../etc'])[1], 'sym inválido');
});

// fluxo completo com HTTP simulado (plano demo)
$mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'; $pool = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
$cfg = cfg_load(); $log = [];
$mk = function (string $stooq, string $yahoo, bool $okOhlcv = true) use (&$log, $ohlcv) {
    return function (array $reqs) use (&$log, $stooq, $yahoo, $okOhlcv, $ohlcv) {
        $log = $reqs;
        return [
            'ohlcv' => $okOhlcv ? ['code' => 200, 'err' => null, 'body' => json_encode(['data' => ['attributes' => ['ohlcv_list' => $ohlcv]]])] : ['code' => 429, 'err' => null, 'body' => ''],
            'stooq' => ['code' => 200, 'err' => null, 'body' => $stooq],
            'yahoo' => ['code' => 200, 'err' => null, 'body' => $yahoo],
        ];
    };
};
$csv = "Date,Open,High,Low,Close,Volume\n2026-12-01,1,1,1,100,1\n2026-12-04,1,1,1,100,1\n";
$yh = json_encode(['chart' => ['result' => [['timestamp' => [(new DateTimeImmutable('2026-12-01T14:30:00Z'))->getTimestamp()], 'indicators' => ['quote' => [['close' => [100.0]]]]]]]]);
$v = ['mint' => $mint, 'pool' => $pool, 'sym' => 'NVDA', 'days' => 30];

t('hist_run: URL do OHLCV (plano demo), token=mint, chave só em header', function () use ($cfg, $v, $now, $mk, $csv, $yh, &$log) {
    $out = hist_run($cfg, $v, $now, $mk($csv, $yh));
    $u = $log['ohlcv']['urls'][0];
    return eq($out['ok'], true) ?: eq(strpos($u, 'https://api.coingecko.com/api/v3/onchain/networks/solana/pools/') === 0, true, 'host demo')
        ?: eq(strpos($u, '/ohlcv/hour?aggregate=1&limit=1000&currency=usd&token=') !== false, true, 'parâmetros')
        ?: eq($log['ohlcv']['headers'], ['x-cg-demo-api-key: KEY-SECRETA-123'], 'header')
        ?: eq(strpos($u . json_encode($out), 'KEY-SECRETA') === false, true, 'chave vazou')
        ?: eq($out['sources']['stock_close'], 'stooq');
});
t('hist_run: Stooq em HTML (exige apikey) cai para o Yahoo', function () use ($cfg, $v, $now, $mk, $yh) {
    $out = hist_run($cfg, $v, $now, $mk('<html>apikey</html>', $yh));
    return eq($out['ok'], true) ?: eq($out['sources']['stock_close'], 'yahoo') ?: eq($out['summary']['n'], 1);
});
t('hist_run: sem referência nenhuma = erro explícito, sem série inventada', function () use ($cfg, $v, $now, $mk) {
    $out = hist_run($cfg, $v, $now, $mk('<html>', '{}'));
    return eq($out['ok'], false) ?: eq(isset($out['series']), false) ?: eq(strpos($out['error'], 'sem fechamento da ação') === 0, true);
});
t('hist_run: OHLCV falhou (429) = erro com o código HTTP', function () use ($cfg, $v, $now, $mk, $csv, $yh) {
    $out = hist_run($cfg, $v, $now, $mk($csv, $yh, false));
    return eq($out['ok'], false) ?: eq(strpos($out['error'], 'HTTP 429') !== false, true);
});

// fallback: Coingecko falha (429) -> GeckoTerminal público, sem a chave
$mkFb = function (int $cgCode, int $gtCode, array &$calls) use ($ohlcv, $csv, $yh) {
    $body = json_encode(['data' => ['attributes' => ['ohlcv_list' => $ohlcv]]]);
    return function (array $reqs) use (&$calls, $cgCode, $gtCode, $body, $csv, $yh) {
        $calls[] = $reqs; $r = [];
        if (isset($reqs['ohlcv']))    { $r['ohlcv']    = ['code' => $cgCode, 'err' => null, 'body' => $cgCode === 200 ? $body : '']; }
        if (isset($reqs['ohlcv_gt'])) { $r['ohlcv_gt'] = ['code' => $gtCode, 'err' => null, 'body' => $gtCode === 200 ? $body : '']; }
        if (isset($reqs['stooq']))    { $r['stooq']    = ['code' => 200, 'err' => null, 'body' => $csv]; }
        if (isset($reqs['yahoo']))    { $r['yahoo']    = ['code' => 200, 'err' => null, 'body' => $yh]; }
        return $r;
    };
};
t('fallback: Coingecko 429 + GeckoTerminal ok = série completa, fonte rotulada, sem chave no GeckoTerminal', function () use ($cfg, $v, $now, $mkFb) {
    $calls = []; $out = hist_run($cfg, $v, $now, $mkFb(429, 200, $calls));
    $gt = $calls[1]['ohlcv_gt'] ?? [];
    return eq($out['ok'], true) ?: eq($out['sources']['pool_price'], 'geckoterminal_ohlcv_hour') ?: eq($out['pool_price_fallback'], true)
        ?: eq(count($calls), 2, 'duas rodadas') ?: eq(array_keys($calls[1]), ['ohlcv_gt'], 'só a chamada do OHLCV')
        ?: eq(strpos($gt['urls'][0], 'https://api.geckoterminal.com/api/v2/networks/solana/pools/') === 0, true, 'host GeckoTerminal')
        ?: eq(strpos($gt['urls'][0], '/ohlcv/hour?aggregate=1&limit=1000&currency=usd&token=') !== false, true, 'parâmetros')
        ?: eq(isset($gt['headers']), false, 'sem cabeçalho de autenticação')
        ?: eq(strpos(json_encode($calls[1]) . json_encode($out), 'KEY-SECRETA') === false, true, 'chave vazou')
        ?: eq($out['summary']['n'], 1);
});
t('fallback: mesmos números pelas duas fontes (prêmio idêntico)', function () use ($cfg, $v, $now, $mkFb) {
    $c1 = []; $c2 = [];
    $a = hist_run($cfg, $v, $now, $mkFb(200, 200, $c1)); $b = hist_run($cfg, $v, $now, $mkFb(429, 200, $c2));
    return eq($a['series'], $b['series']);
});
t('fallback: Coingecko ok = GeckoTerminal nem é chamado', function () use ($cfg, $v, $now, $mkFb) {
    $calls = []; $out = hist_run($cfg, $v, $now, $mkFb(200, 200, $calls));
    return eq($out['ok'], true) ?: eq(count($calls), 1) ?: eq($out['sources']['pool_price'], 'coingecko_onchain_ohlcv_hour') ?: eq(isset($out['pool_price_fallback']), false);
});
t('fallback: as duas falham = erro explícito com os dois códigos, sem série inventada', function () use ($cfg, $v, $now, $mkFb) {
    $calls = []; $out = hist_run($cfg, $v, $now, $mkFb(429, 503, $calls));
    return eq($out['ok'], false) ?: eq(isset($out['series']), false) ?: eq(strpos($out['error'], 'Coingecko OHLCV: HTTP 429') !== false, true) ?: eq(strpos($out['error'], 'GeckoTerminal: HTTP 503') !== false, true);
});
t('fallback: Coingecko sem resposta (timeout) também cai para o GeckoTerminal', function () use ($cfg, $v, $now, $csv, $yh, $ohlcv) {
    $body = json_encode(['data' => ['attributes' => ['ohlcv_list' => $ohlcv]]]);
    $out = hist_run($cfg, $v, $now, function (array $reqs) use ($body, $csv, $yh) {
        $r = [];
        if (isset($reqs['ohlcv']))    { $r['ohlcv']    = ['code' => 0, 'err' => 'Operation timed out', 'body' => null]; }
        if (isset($reqs['ohlcv_gt'])) { $r['ohlcv_gt'] = ['code' => 200, 'err' => null, 'body' => $body]; }
        if (isset($reqs['stooq']))    { $r['stooq']    = ['code' => 200, 'err' => null, 'body' => $csv]; }
        return $r;
    });
    return eq($out['ok'], true) ?: eq($out['pool_price_fallback'], true);
});

// cache + falha segura: nunca mostrar erro quando existe uma cópia boa
$tmp = sys_get_temp_dir() . '/hist_cache_test_' . getmypid(); @mkdir($tmp);
$mkLive = function (int $cg, int $gt, int &$n) use ($ohlcv, $csv, $yh) {          // $n conta as rodadas de HTTP ao vivo
    $body = json_encode(['data' => ['attributes' => ['ohlcv_list' => $ohlcv]]]);
    return function (array $reqs) use (&$n, $cg, $gt, $body, $csv, $yh) {
        $n++; $r = [];
        if (isset($reqs['ohlcv']))    { $r['ohlcv']    = ['code' => $cg, 'err' => null, 'body' => $cg === 200 ? $body : ''];  }
        if (isset($reqs['ohlcv_gt'])) { $r['ohlcv_gt'] = ['code' => $gt, 'err' => null, 'body' => $gt === 200 ? $body : ''];  }
        if (isset($reqs['stooq']))    { $r['stooq']    = ['code' => 200, 'err' => null, 'body' => $csv]; }
        if (isset($reqs['yahoo']))    { $r['yahoo']    = ['code' => 200, 'err' => null, 'body' => $yh]; }
        return $r;
    };
};
$f = function (string $n) use ($tmp) { $p = $tmp . '/' . $n . '.json'; @unlink($p); @unlink($p . '.fail'); return $p; };

t('cache fresco: serve sem chamar nenhuma fonte', function () use ($cfg, $v, $now, $mkLive, $f) {
    $file = $f('fresh'); $n = 0;
    [$a, $ca] = hist_cached($file, $cfg, $v, $now, $mkLive(200, 200, $n));          // grava
    $n = 0; [$b, $cb] = hist_cached($file, $cfg, $v, $now + 600, $mkLive(500, 500, $n));
    return eq($ca, 200) ?: eq($a['cached'], false) ?: eq($cb, 200) ?: eq($b['cached'], true) ?: eq($n, 0, 'nenhuma chamada') ?: eq(isset($b['stale']), false);
});
t('cópia velha + fontes ao vivo OK: atualiza e regrava', function () use ($cfg, $v, $now, $mkLive, $f) {
    $file = $f('refresh'); $n = 0;
    hist_cached($file, $cfg, $v, $now - 7200, $mkLive(200, 200, $n));              // cópia de 2 h atrás
    $n = 0; [$b, $c] = hist_cached($file, $cfg, $v, $now, $mkLive(200, 200, $n));
    $saved = json_decode(file_get_contents($file), true);
    return eq($c, 200) ?: eq($b['cached'], false) ?: eq($n, 1) ?: eq($saved['ts'], $now, 'regravou com ts novo');
});
t('TODAS as fontes falham + cópia boa = serve a cópia (stale), HTTP 200, com data e motivo', function () use ($cfg, $v, $now, $mkLive, $f) {
    $file = $f('stale'); $n = 0;
    [$good] = hist_cached($file, $cfg, $v, $now - 7200, $mkLive(200, 200, $n));
    $n = 0; [$b, $c] = hist_cached($file, $cfg, $v, $now, $mkLive(429, 503, $n));
    return eq($c, 200) ?: eq($b['ok'], true) ?: eq($b['stale'], true) ?: eq($b['ts'], $now - 7200, 'data original preservada')
        ?: eq(strpos($b['live_error'], 'HTTP 429') !== false, true, 'motivo') ?: eq($b['series'], $good['series'], 'mesmos números');
});
t('depois de uma falha, não insiste por 2 min (resposta rápida) e volta a tentar depois', function () use ($cfg, $v, $now, $mkLive, $f) {
    $file = $f('cool'); $n = 0;
    hist_cached($file, $cfg, $v, $now - 7200, $mkLive(200, 200, $n));
    $n = 0; hist_cached($file, $cfg, $v, $now, $mkLive(429, 503, $n));             // 1ª falha: tenta ao vivo
    $n1 = $n; [$b] = hist_cached($file, $cfg, $v, $now + 60, $mkLive(429, 503, $n));   // 60 s depois: nem tenta
    $n2 = $n; hist_cached($file, $cfg, $v, $now + 130, $mkLive(429, 503, $n));    // passou o cooldown: tenta de novo
    return eq($n1, 2, 'Coingecko+GeckoTerminal, 2 rodadas') ?: eq($n2, $n1, 'sem chamadas no cooldown') ?: eq($n > $n2, true, 'voltou a tentar') ?: eq($b['stale'], true) ?: eq(strpos($b['live_error'], 'HTTP 429') !== false, true);
});
t('as fontes voltam: serve dado novo e limpa a marca de falha', function () use ($cfg, $v, $now, $mkLive, $f) {
    $file = $f('recover'); $n = 0;
    hist_cached($file, $cfg, $v, $now - 7200, $mkLive(200, 200, $n));
    hist_cached($file, $cfg, $v, $now, $mkLive(429, 503, $n));
    [$b] = hist_cached($file, $cfg, $v, $now + 200, $mkLive(200, 200, $n));
    return eq($b['cached'], false) ?: eq(isset($b['stale']), false) ?: eq(is_file($file . '.fail'), false);
});
t('falha nunca sobrescreve a cópia boa', function () use ($cfg, $v, $now, $mkLive, $f) {
    $file = $f('keep'); $n = 0;
    hist_cached($file, $cfg, $v, $now - 7200, $mkLive(200, 200, $n));
    $before = file_get_contents($file);
    hist_cached($file, $cfg, $v, $now, $mkLive(500, 500, $n));
    return eq(file_get_contents($file), $before);
});
t('cópia com mais de 14 dias não é servida: erro explícito (502)', function () use ($cfg, $v, $now, $mkLive, $f) {
    $file = $f('old'); $n = 0;
    hist_cached($file, $cfg, $v, $now - 15 * 86400, $mkLive(200, 200, $n));
    [$b, $c] = hist_cached($file, $cfg, $v, $now, $mkLive(429, 429, $n));
    return eq($c, 502) ?: eq($b['ok'], false) ?: eq(isset($b['series']), false);
});
t('sem cópia e sem fonte = erro explícito (502), nada inventado', function () use ($cfg, $v, $now, $mkLive, $f) {
    $file = $f('none'); $n = 0;
    [$b, $c] = hist_cached($file, $cfg, $v, $now, $mkLive(429, 429, $n));
    return eq($c, 502) ?: eq($b['ok'], false) ?: eq(isset($b['series']), false) ?: eq(strpos($b['error'], 'GeckoTerminal: HTTP 429') !== false, true);
});
foreach (glob($tmp . '/*') ?: [] as $x) { @unlink($x); } @rmdir($tmp);

exit($fail ? 1 : 0);
