<?php
/**
 * pricescall_warm.php — aquece o cache do pricescall_multi.php (Solana, Ethereum, Base, BNB, Arbitrum, Avalanche, Mantle, TON)
 * SEM precisar de visitante. Só roda por linha de comando (cron). Coloque na mesma pasta do pricescall_multi.php e do tokens3.js.
 *
 * Uso:
 *   php pricescall_warm.php            → uma passada (cron a cada minuto)
 *   php pricescall_warm.php loop       → uma passada por minuto durante ~280 s (cron a cada 5 minutos)
 *   php pricescall_warm.php loop 580   → idem, durante 580 s (cron a cada 10 minutos)
 *
 * Cron a cada 5 min (Minute = barra-5, ou escolha "Once Per Five Minutes" no cPanel), comando:
 *   /usr/local/bin/php /home/USUARIO/public_html/pricescall_warm.php loop >/dev/null 2>&1
 *
 * Respeita os limites do pricescall_multi (24 chamadas/min ao GeckoTerminal, pausa após 429, flock).
 */
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
define('GM_NO_MAIN', 1);
require __DIR__ . '/pricescall_multi.php';

$allow = gm_allow_set();
if (!$allow) { fwrite(STDERR, "tokens3.js nao encontrado (ou sem tokens): nada para aquecer\n"); exit(1); }

$want = [];
foreach (array_keys($allow) as $key) {
    [$net, $addr] = explode(':', $key, 2);
    $want[$key] = ['net' => $net, 'addr' => $addr, 'key' => $key];
}

$loop = (($argv[1] ?? '') === 'loop');
$span = max(60, (int)($argv[2] ?? 280));
$t0 = time();

while (true) {
    $out = gm_handle($want, [], time(), 'gm_http');

    $sum = [];
    foreach ($out['items'] as $key => $it) {
        $net = explode(':', $key, 2)[0];
        $sum[$net] = $sum[$net] ?? ['total' => 0, 'preco' => 0, 'liq>=1k' => 0, 'liq>=20k' => 0];
        $sum[$net]['total']++;
        if (($it['usd'] ?? null) !== null) {
            $sum[$net]['preco']++;
            $r = (float)($it['reserve_usd'] ?? 0);
            if ($r >= 1000)  { $sum[$net]['liq>=1k']++; }
            if ($r >= 20000) { $sum[$net]['liq>=20k']++; }
        }
    }
    echo date('H:i:s'), ' info=', json_encode($out['info']), "\n";
    foreach ($sum as $net => $s) { echo str_pad($net, 10), json_encode($s), "\n"; }

    if (!$loop || (time() - $t0) + 60 >= $span) { break; }
    sleep(60);
}