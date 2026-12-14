<?php
/* Testes offline da escolha de host/cabeçalho da Coingecko no pricescall.php (sem rede).  Uso: php tests/test_pricescall_cfg.php */
declare(strict_types=1);

if (($argv[1] ?? '') === '') {
    $self = escapeshellarg(__FILE__); $fail = 0;
    foreach (['pro' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=pro', 'pro_default' => 'CG_API_KEY=KEY-SECRETA-123', 'demo' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo', 'nokey' => 'CG_API_KEY='] as $name => $env) {
        $out = []; exec("env $env PRICESCALL_CONFIG=/nonexistent php $self $name 2>&1", $out, $rc);
        echo ($rc === 0 ? 'PASS' : 'FAIL'), '  cfg_', $name, ($rc === 0 ? '' : "\n      " . implode("\n      ", $out)), "\n";
        $fail += $rc === 0 ? 0 : 1;
    }
    exit($fail ? 1 : 0);
}
require __DIR__ . '/../php/pricescall.php';
function ok(bool $c, string $m): void { if (!$c) { fwrite(STDERR, "assert: $m\n"); exit(1); } }
$cfg = cfg_load(); $h = cg_headers($cfg); $ep = $cfg['endpoints']['coingecko'];
switch ($argv[1]) {
case 'pro': case 'pro_default':
    ok($ep === 'https://pro-api.coingecko.com/api/v3', 'host Pro: ' . $ep);
    ok($h === ['x-cg-pro-api-key: KEY-SECRETA-123'], 'cabeçalho Pro'); break;
case 'demo':
    ok($ep === 'https://api.coingecko.com/api/v3', 'host Demo: ' . $ep);
    ok($h === ['x-cg-demo-api-key: KEY-SECRETA-123'], 'cabeçalho Demo'); break;
case 'nokey':
    ok($ep === 'https://api.coingecko.com/api/v3' && $h === [], 'sem chave: host público e sem cabeçalho'); break;
}
exit(0);
