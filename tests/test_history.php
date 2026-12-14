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

exit($fail ? 1 : 0);
