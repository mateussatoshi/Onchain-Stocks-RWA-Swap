<?php
/* Testes offline do caminho de preço da Solana (Coingecko Pro + queda para GeckoTerminal). Sem rede: o HTTP é simulado.
   Uso:  php tests/test_multi.php        (sai com código 1 se algum teste falhar) */
declare(strict_types=1);

if (($argv[1] ?? '') === '') {            // modo runner: cada cenário roda em processo próprio (a chave é lida uma vez por processo)
    $self = escapeshellarg(__FILE__); $fail = 0;
    foreach (['config_file_demo' => 'CG_API_KEY= PRICESCALL_CONFIG=/tmp/gm_test_cfg.php', 'config_file_default_pro' => 'CG_API_KEY= PRICESCALL_CONFIG=/tmp/gm_test_cfg_pro.php', 'cg_ok' => 'CG_API_KEY=KEY-SECRETA-123', 'cg_401' => 'CG_API_KEY=KEY-SECRETA-123', 'no_key' => 'CG_API_KEY=', 'demo_onchain' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo', 'demo_chunking' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo', 'demo_401_fallback' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo',
              'evm_uses_cg' => 'CG_API_KEY=KEY-SECRETA-123', 'evm_no_key' => 'CG_API_KEY=', 'all_nets_cg' => 'CG_API_KEY=KEY-SECRETA-123', 'evm_401_fallback' => 'CG_API_KEY=KEY-SECRETA-123', 'evm_demo_stays_gt' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo', 'cg_not_gated_by_gt_block' => 'CG_API_KEY=KEY-SECRETA-123', 'gt_block_still_gates_gt' => 'CG_API_KEY=', 'chunking' => 'CG_API_KEY=KEY-SECRETA-123', 'cg_429_then_direct' => 'CG_API_KEY=KEY-SECRETA-123'] as $name => $env) {
        $out = []; exec("env PRICESCALL_CONFIG=/nonexistent $env php $self $name 2>&1", $out, $rc);
        echo ($rc === 0 ? 'PASS' : 'FAIL'), '  ', $name, ($rc === 0 ? '' : "\n      " . implode("\n      ", $out)), "\n";
        $fail += $rc === 0 ? 0 : 1;
    }
    exit($fail ? 1 : 0);
}

define('GM_NO_MAIN', 1);
require __DIR__ . '/../../php/pricescall_multi.php';
@unlink(gm_dir() . '/gt_cache.json');

function ok(bool $c, string $m): void { if (!$c) { fwrite(STDERR, "assert: $m\n"); exit(1); } }
function cgBody(array $addrs): string {
    $d = []; $inc = [];
    foreach ($addrs as $i => $a) {
        $d[] = ['attributes' => ['address' => $a, 'price_usd' => (string)(100 + $i), 'total_reserve_in_usd' => '50000', 'volume_usd' => ['h24' => '1000'], 'coingecko_coin_id' => 'tok-' . $i],
                'relationships' => ['top_pools' => ['data' => [['id' => 'solana_p' . $i]]]]];
        $inc[] = ['id' => 'solana_p' . $i, 'type' => 'pool', 'attributes' => ['address' => 'Pool' . str_pad((string)$i, 30, 'y'), 'reserve_in_usd' => '50000', 'price_change_percentage' => ['h24' => '1.5']]];
    }
    return json_encode(['data' => $d, 'included' => $inc]);
}
/** HTTP simulado. $mode: 'ok' | '401' | '429cg' (Coingecko responde 429; GeckoTerminal ok) */
function mock(string $mode, array &$log): callable {
    return function (array $urls) use ($mode, &$log): array {
        $out = [];
        foreach ($urls as $id => $u) {
            $url = is_array($u) ? $u['url'] : $u; $hdr = is_array($u) ? $u['headers'] : [];
            $isCg = strpos($url, 'coingecko.com/api/v3/onchain') !== false;
            $log[] = ['cg' => $isCg, 'url' => $url, 'hdr' => $hdr];
            $addrs = explode(',', explode('?', substr($url, strpos($url, '/multi/') + 7))[0]);
            if ($isCg && $mode === '401') { $out[$id] = ['code' => 401, 'body' => '{"error":"unauthorized"}']; }
            elseif ($isCg && $mode === '429cg') { $out[$id] = ['code' => 429, 'body' => '']; }
            else { $out[$id] = ['code' => 200, 'body' => cgBody($addrs)]; }
        }
        return $out;
    };
}
function want(string $net, int $n): array { $w = []; for ($i = 0; $i < $n; $i++) { $a = $net === 'solana' ? 'Mint' . str_pad((string)$i, 30, 'x') : '0x' . str_pad(dechex($i + 1), 40, '0', STR_PAD_LEFT); $w["$net:$a"] = ['net' => $net, 'addr' => $a, 'key' => gm_key($net, $a)]; } return $w; }

$t = $argv[1]; $log = []; $now = 1800000000;
switch ($t) {
case 'config_file_demo':      // hospedagem compartilhada: chave e plano só no pricescall.config.php, nenhuma variável de ambiente
    file_put_contents('/tmp/gm_test_cfg.php', "<?php return ['keys' => ['coingecko' => 'KEY-SECRETA-123'], 'cg_plan' => 'demo'];");
    $r = gm_handle(want('solana', 2), [], $now, mock('ok', $log));
    ok(count($log) === 1 && $log[0]['cg'] && strpos($log[0]['url'], 'https://api.coingecko.com/api/v3/onchain/') === 0, 'plano demo vindo do config');
    ok($log[0]['hdr'] === ['x-cg-demo-api-key: KEY-SECRETA-123'], 'chave e header demo vindos do config');
    ok(strpos(json_encode($r), 'KEY-SECRETA') === false, 'chave não vaza'); @unlink('/tmp/gm_test_cfg.php');
    break;
case 'config_file_default_pro':
    file_put_contents('/tmp/gm_test_cfg_pro.php', "<?php return ['keys' => ['coingecko' => 'KEY-SECRETA-123']];");
    gm_handle(want('solana', 2), [], $now, mock('ok', $log));
    ok(count($log) === 1 && strpos($log[0]['url'], 'https://pro-api.coingecko.com/api/v3/onchain/') === 0 && $log[0]['hdr'] === ['x-cg-pro-api-key: KEY-SECRETA-123'], 'sem cg_plan no config = pro');
    @unlink('/tmp/gm_test_cfg_pro.php');
    break;
case 'cg_ok':
    $r = gm_handle(want('solana', 3), [], $now, mock('ok', $log));
    ok(count($log) === 1 && $log[0]['cg'], 'uma chamada, na Coingecko Pro');
    ok(strpos($log[0]['url'], '/onchain/networks/solana/tokens/multi/') !== false, 'endpoint onchain da Solana');
    ok($log[0]['hdr'] === ['x-cg-pro-api-key: KEY-SECRETA-123'], 'chave só no cabeçalho');
    ok(strpos($log[0]['url'], 'KEY-SECRETA') === false, 'chave fora da URL');
    $it = array_values($r['items']);
    ok($it[0]['src'] === 'coingecko' && $it[0]['usd'] === 100.0 && $it[1]['usd'] === 101.0, 'preço e fonte');
    ok($it[0]['pool'] === 'Pool' . str_pad('0', 30, 'y'), 'endereço do pool mais profundo');
    ok($it[0]['coingecko_id'] === 'tok-0' && $it[0]['chg24_pct'] === 1.5 && $it[0]['reserve_usd'] === 50000.0, 'id, variação 24h e reserva');
    ok($r['info']['cg_enabled'] === true, 'info.cg_enabled');
    ok(strpos(json_encode($r), 'KEY-SECRETA') === false, 'chave não vaza na resposta');
    // segundo pedido dentro do TTL (120 s) não chama ninguém
    $log = []; gm_handle(want('solana', 3), [], $now + 60, mock('ok', $log)); ok(count($log) === 0, 'cache vale 120 s');
    $log = []; gm_handle(want('solana', 3), [], $now + 130, mock('ok', $log)); ok(count($log) === 1, 'refaz após 120 s');
    break;
case 'cg_401':
    $r = gm_handle(want('solana', 2), [], $now, mock('401', $log));
    ok(count($log) === 2 && $log[0]['cg'] && !$log[1]['cg'], 'Coingecko 401 -> GeckoTerminal na mesma requisição');
    $it = array_values($r['items']);
    ok($it[0]['src'] === 'geckoterminal' && $it[0]['usd'] === 100.0, 'preço veio do GeckoTerminal');
    ok(($r['info']['cg_error'] ?? '') === 'auth' && $r['info']['cg_fallback'] === 1, 'info registra o erro e a queda');
    // durante a pausa (60 s) vai direto ao GeckoTerminal, sem tentar a Coingecko
    $log = []; gm_handle(want('solana', 2), [], $now + 700, mock('401', $log)); // TTL do GT (600 s) já venceu; pausa da CG (60 s) também
    @unlink(gm_dir() . '/gt_cache.json');
    $log = []; $c = gm_load(); $c['cg_block'] = $now + 500; gm_save($c, $now);
    gm_handle(want('solana', 2), [], $now + 10, mock('401', $log));
    ok(count($log) === 1 && !$log[0]['cg'], 'em pausa: só GeckoTerminal');
    break;
case 'no_key':
    $r = gm_handle(want('solana', 2), [], $now, mock('ok', $log));
    ok(count($log) === 1 && !$log[0]['cg'], 'sem chave: GeckoTerminal');
    ok(array_values($r['items'])[0]['src'] === 'geckoterminal' && $r['info']['cg_enabled'] === false, 'src e cg_enabled');
    break;
case 'demo_onchain':
    $r = gm_handle(want('solana', 2), [], $now, mock('ok', $log));
    ok(count($log) === 1 && $log[0]['cg'], 'Demo: Solana também usa a Coingecko');
    ok(strpos($log[0]['url'], 'https://api.coingecko.com/api/v3/onchain/networks/solana/tokens/multi/') === 0, 'host público com /onchain');
    ok(strpos($log[0]['url'], 'pro-api') === false, 'Demo não usa o pro-api');
    ok($log[0]['hdr'] === ['x-cg-demo-api-key: KEY-SECRETA-123'], 'cabeçalho Demo');
    ok(array_values($r['items'])[0]['src'] === 'coingecko' && $r['info']['cg_plan'] === 'demo', 'src e cg_plan');
    ok(strpos(json_encode($r), 'KEY-SECRETA') === false, 'chave não vaza');
    $log = []; gm_handle(want('solana', 2), [], $now + 600, mock('ok', $log)); ok(count($log) === 0, 'Demo: cache de 15 min (poupa a cota)');
    $log = []; gm_handle(want('solana', 2), [], $now + 901, mock('ok', $log)); ok(count($log) === 1, 'Demo: refaz após 15 min');
    break;
case 'demo_chunking':
    gm_handle(want('solana', 61), [], $now, mock('ok', $log));
    $n = []; foreach ($log as $l) { $n[] = count(explode(',', explode('?', substr($l['url'], strpos($l['url'], '/multi/') + 7))[0])); }
    sort($n); ok($n === [1, 30, 30], 'Demo: lotes de 30: ' . json_encode($n));
    break;
case 'demo_401_fallback':
    $r = gm_handle(want('solana', 2), [], $now, mock('401', $log));
    ok(count($log) === 2 && $log[0]['cg'] && !$log[1]['cg'], 'Demo 401 -> GeckoTerminal');
    ok(array_values($r['items'])[0]['src'] === 'geckoterminal', 'fonte após queda');
    break;
case 'evm_uses_cg':           // as redes EVM agora usam a Coingecko (pro-api, chave só no cabeçalho)
    $r = gm_handle(want('ethereum', 2) + want('base', 1), [], $now, mock('ok', $log));
    foreach ($log as $l) { ok($l['cg'] && strpos($l['url'], 'https://pro-api.coingecko.com/api/v3/onchain/networks/') === 0 && $l['hdr'] === ['x-cg-pro-api-key: KEY-SECRETA-123'], 'EVM usa a Coingecko Pro com a chave no cabeçalho'); }
    ok(count($log) === 2, 'um lote por rede');
    ok(array_values($r['items'])[0]['src'] === 'coingecko', 'src das EVM é coingecko');
    ok(array_values($r['items'])[0]['pool'] !== null, 'pool preenchido (histórico de prêmio)');
    ok(strpos(json_encode($r), 'KEY-SECRETA') === false, 'chave não vaza');
    break;
case 'evm_no_key':            // sem chave, as EVM seguem no GeckoTerminal público como antes
    $r = gm_handle(want('ethereum', 2), [], $now, mock('ok', $log));
    foreach ($log as $l) { ok(!$l['cg'] && $l['hdr'] === [], 'sem chave: GeckoTerminal público e sem cabeçalho'); }
    ok(array_values($r['items'])[0]['src'] === 'geckoterminal', 'src sem chave');
    break;
case 'all_nets_cg':           // toda rede que o front pede (GT_NETS) existe no servidor e usa a Coingecko
    foreach (['ethereum', 'solana', 'base', 'bnb', 'arbitrum', 'avalanche', 'mantle', 'ton', 'ink'] as $net) {
        ok(isset(GM_NETS[$net]) && isset(GM_CG_NETS[$net]), "rede $net conhecida e na Coingecko");
    }
    $w = want('ink', 1); $k = array_key_first($w);
    $r = gm_handle($w, [], $now, mock('ok', $log));
    ok($r['items'][$k]['usd'] > 0 && strpos($log[0]['url'], '/networks/ink/tokens/multi/') !== false, 'Ink recebe preço');
    break;
case 'evm_401_fallback':      // chave recusada: as EVM caem no GeckoTerminal (não ficam sem dado)
    $r = gm_handle(want('base', 2), [], $now, mock('401', $log));
    ok(count($log) === 2 && $log[0]['cg'] && !$log[1]['cg'], 'EVM 401 -> GeckoTerminal');
    ok(array_values($r['items'])[0]['src'] === 'geckoterminal' && ($r['info']['cg_error'] ?? '') === 'auth', 'fonte após queda e cg_error=auth');
    break;
case 'evm_demo_stays_gt':     // plano Demo: EVM continuam no GeckoTerminal (o orçamento Demo não cobre o catálogo); Solana segue na Coingecko
    $r = gm_handle(want('ethereum', 2) + want('solana', 1), [], $now, mock('ok', $log));
    $eth = array_filter($log, function ($l) { return strpos($l['url'], '/networks/eth/') !== false; });
    $sol = array_filter($log, function ($l) { return strpos($l['url'], '/networks/solana/') !== false; });
    foreach ($eth as $l) { ok(!$l['cg'] && $l['hdr'] === [], 'Demo: EVM no GeckoTerminal sem chave'); }
    foreach ($sol as $l) { ok($l['cg'], 'Demo: Solana na Coingecko'); }
    break;
case 'cg_not_gated_by_gt_block':   // regressão: pausa do GeckoTerminal (429) não pode travar as redes atendidas pela Coingecko
    $c = gm_load(); $c['block'] = $now + 50; gm_save($c, $now);
    $r = gm_handle(want('ethereum', 2) + want('solana', 1), [], $now, mock('ok', $log));
    ok(count($log) === 2 && $log[0]['cg'] && $log[1]['cg'], 'com o GeckoTerminal em pausa, EVM e Solana ainda são buscadas na Coingecko');
    ok(array_values($r['items'])[0]['src'] === 'coingecko' && array_values($r['items'])[0]['usd'] > 0, 'preço da EVM veio da Coingecko');
    ok($r['info']['blocked'] === true && ($r['info']['cg_calls'] ?? 0) === 2, 'info mostra blocked e cg_calls');
    break;
case 'gt_block_still_gates_gt':    // sem chave, a pausa do GeckoTerminal continua valendo (não insiste em quem acabou de receber 429)
    $c = gm_load(); $c['block'] = $now + 50; gm_save($c, $now);
    $r = gm_handle(want('ethereum', 2), [], $now, mock('ok', $log));
    ok(count($log) === 0, 'sem chave e em pausa: nenhuma chamada');
    ok(array_values($r['items'])[0]['usd'] === null, 'sem dado enquanto pausado');
    break;
case 'chunking':
    gm_handle(want('solana', 120), [], $now, mock('ok', $log));
    $n = []; foreach ($log as $l) { $n[] = count(explode(',', explode('?', substr($l['url'], strpos($l['url'], '/multi/') + 7))[0])); }
    sort($n); ok($n === [20, 50, 50], 'lotes de 50 na Coingecko: ' . json_encode($n));
    break;
case 'cg_429_then_direct':
    $r = gm_handle(want('solana', 2), [], $now, mock('429cg', $log));
    ok(count($log) === 2 && !$log[1]['cg'] && ($r['info']['cg_error'] ?? '') === 'rate', '429 da Coingecko -> pausa e GeckoTerminal');
    ok(array_values($r['items'])[0]['src'] === 'geckoterminal', 'fonte após 429');
    break;
}
@unlink(gm_dir() . '/gt_cache.json');
exit(0);
