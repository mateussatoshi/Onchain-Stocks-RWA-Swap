<?php
/* Testes offline do caminho de preço da Solana (Coingecko Pro + queda para GeckoTerminal). Sem rede: o HTTP é simulado.
   Uso:  php tests/test_multi.php        (sai com código 1 se algum teste falhar) */
declare(strict_types=1);

if (($argv[1] ?? '') === '') {            // modo runner: cada cenário roda em processo próprio (a chave é lida uma vez por processo)
    $self = escapeshellarg(__FILE__); $fail = 0;
    foreach (['config_file_demo' => 'CG_API_KEY= PRICESCALL_CONFIG=/tmp/gm_test_cfg.php', 'config_file_default_pro' => 'CG_API_KEY= PRICESCALL_CONFIG=/tmp/gm_test_cfg_pro.php', 'cg_ok' => 'CG_API_KEY=KEY-SECRETA-123', 'cg_401' => 'CG_API_KEY=KEY-SECRETA-123', 'no_key' => 'CG_API_KEY=', 'demo_onchain' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo', 'demo_chunking' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo', 'demo_401_fallback' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo',
              'evm_pro_uses_cg' => 'CG_API_KEY=KEY-SECRETA-123', 'evm_demo_uses_gt' => 'CG_API_KEY=KEY-SECRETA-123 CG_PLAN=demo', 'fb_chain' => 'CG_API_KEY=KEY-SECRETA-123', 'fb_nokey' => 'CG_API_KEY=', 'fb_ds_429' => 'CG_API_KEY=KEY-SECRETA-123', 'fb_primary_down' => 'CG_API_KEY=KEY-SECRETA-123',
              'chunking' => 'CG_API_KEY=KEY-SECRETA-123', 'cg_429_then_direct' => 'CG_API_KEY=KEY-SECRETA-123'] as $name => $env) {
        $out = []; exec("env PRICESCALL_CONFIG=/nonexistent $env php $self $name 2>&1", $out, $rc);
        echo ($rc === 0 ? 'PASS' : 'FAIL'), '  ', $name, ($rc === 0 ? '' : "\n      " . implode("\n      ", $out)), "\n";
        $fail += $rc === 0 ? 0 : 1;
    }
    exit($fail ? 1 : 0);
}

define('GM_NO_MAIN', 1);
require __DIR__ . '/../php/pricescall_multi.php';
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


/* ---- fallbacks de 2º nível (DexScreener e Coingecko por contrato) ---- */
function wantHex(string $net, array $ids): array { $w = []; foreach ($ids as $i) { $a = '0x' . str_pad(dechex($i), 40, '0', STR_PAD_LEFT); $w["$net:$a"] = ['net' => $net, 'addr' => $a, 'key' => gm_key($net, $a)]; } return $w; }
function hx(int $i): string { return '0x' . str_pad(dechex($i), 40, '0', STR_PAD_LEFT); }
/** 10 (a): pool bom · 11 (b): só pool abaixo do mínimo → cai para o preço por contrato · 12 (c): dois pools · 13 (d): não existe em lugar nenhum */
function fbIds(): array { return [10, 11, 12, 13]; }
function dsPair(string $addr, float $px, float $liq, float $vol, string $pair): array {
    return ['baseToken' => ['address' => '0x' . strtoupper(substr($addr, 2))], 'priceUsd' => (string)$px, 'liquidity' => ['usd' => $liq], 'volume' => ['h24' => $vol], 'priceChange' => ['h24' => -1.25], 'pairAddress' => $pair];
}
/** $o: primary = empty|down · ds = ok|429 · cgs = ok */
function mockFb(array $o, array &$log, int $now): callable {
    return function (array $urls) use ($o, &$log, $now): array {
        $out = [];
        foreach ($urls as $id => $u) {
            $url = is_array($u) ? $u['url'] : $u; $hdr = is_array($u) ? $u['headers'] : [];
            $kind = strpos($url, 'dexscreener.com') !== false ? 'ds' : (strpos($url, '/simple/token_price/') !== false ? 'cgs' : 'primary');
            $log[] = ['kind' => $kind, 'cg' => strpos($url, 'coingecko.com') !== false, 'url' => $url, 'hdr' => $hdr];
            if ($kind === 'primary') { $out[$id] = (($o['primary'] ?? 'empty') === 'down') ? ['code' => 500, 'body' => ''] : ['code' => 200, 'body' => '{"data":[]}']; }
            elseif ($kind === 'ds') {
                $out[$id] = (($o['ds'] ?? 'ok') === '429') ? ['code' => 429, 'body' => ''] : ['code' => 200, 'body' => json_encode([
                    dsPair(hx(10), 12.5, 50000, 900, 'PairA' . str_pad('', 25, 'a')),
                    dsPair(hx(11), 99.0, 500, 10, 'PairB' . str_pad('', 25, 'b')),          // abaixo de GM_DS_MIN_LIQ: ignorado
                    dsPair(hx(12), 5.0, 3000, 100, 'PairC' . str_pad('', 25, 'c')),
                    dsPair(hx(12), 5.1, 9000, 200, 'PairD' . str_pad('', 25, 'd')),          // mais líquido: vence
                ])];
            } else {
                $out[$id] = ['code' => 200, 'body' => json_encode([
                    hx(10) => ['usd' => 10.0, 'usd_24h_vol' => 1.0, 'last_updated_at' => $now - 30],
                    hx(11) => ['usd' => 7.77, 'usd_24h_vol' => 123.4, 'last_updated_at' => $now - 30],
                ])];
            }
        }
        return $out;
    };
}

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
case 'evm_pro_uses_cg':      // v1.3.0: com chave Pro TODAS as redes usam a Coingecko on-chain (antes só a Solana)
    $r = gm_handle(want('ethereum', 2) + want('base', 1), [], $now, mock('ok', $log));
    ok(count($log) >= 1, 'houve chamada');
    foreach ($log as $l) { ok($l['cg'] && $l['hdr'] === ['x-cg-pro-api-key: KEY-SECRETA-123'] && strpos($l['url'], 'KEY-SECRETA') === false, 'EVM na Coingecko Pro, chave só no cabeçalho'); }
    ok(array_values($r['items'])[0]['src'] === 'coingecko', 'src das EVM com chave Pro');
    ok(strpos(json_encode($r), 'KEY-SECRETA') === false, 'chave não vaza');
    break;
case 'evm_demo_uses_gt':     // plano Demo (10 chamadas/min): só a Solana usa a Coingecko; as EVM ficam no GeckoTerminal
    $r = gm_handle(want('ethereum', 2) + want('base', 1), [], $now, mock('ok', $log));
    foreach ($log as $l) { ok(!$l['cg'] && $l['hdr'] === [], 'Demo: EVM não usa a Coingecko nem envia chave'); }
    ok(array_values($r['items'])[0]['src'] === 'geckoterminal', 'src das EVM no Demo');
    break;
case 'fb_chain':             // Coingecko on-chain vazio -> DexScreener -> Coingecko por contrato -> sem dado (e diz o que foi consultado)
    $r = gm_handle(wantHex('ethereum', fbIds()), [], $now, mockFb([], $log, $now));
    $k = array_map(function ($l) { return $l['kind']; }, $log);
    ok($k === ['primary', 'ds', 'cgs'], 'ordem das fontes: ' . json_encode($k));
    ok($log[0]['cg'] && $log[1]['hdr'] === [] && strpos($log[1]['url'], 'https://api.dexscreener.com/tokens/v1/ethereum/') === 0, 'DexScreener: rede ethereum, sem cabeçalho de chave');
    ok($log[2]['hdr'] === ['x-cg-pro-api-key: KEY-SECRETA-123'] && strpos($log[2]['url'], 'https://pro-api.coingecko.com/api/v3/simple/token_price/ethereum?contract_addresses=') === 0, 'Coingecko por contrato: plataforma e host Pro');
    ok(strpos($log[2]['url'], 'KEY-SECRETA') === false && strpos($log[1]['url'], 'KEY-SECRETA') === false, 'chave fora das URLs');
    $cgs = explode(',', explode('&', substr($log[2]['url'], strpos($log[2]['url'], '=') + 1))[0]);
    sort($cgs); ok($cgs === [hx(11), hx(13)], 'a Coingecko por contrato só recebe o que o DexScreener não achou: ' . json_encode($cgs));
    $it = array_values($r['items']);
    ok($it[0]['src'] === 'dexscreener' && $it[0]['usd'] === 12.5 && $it[0]['reserve_usd'] === 50000.0 && $it[0]['vol24_usd'] === 900.0 && $it[0]['chg24_pct'] === -1.25, 'a: pool bom (endereço em maiúsculas casa)');
    ok($it[0]['pool'] === 'PairA' . str_pad('', 25, 'a') && $it[0]['pools_n'] === 1 && $it[0]['stale'] === false, 'a: pool, nº de pools, fresco');
    ok($it[1]['src'] === 'coingecko-simple' && $it[1]['usd'] === 7.77 && $it[1]['reserve_usd'] === null && $it[1]['vol24_usd'] === 123.4, 'b: pool abaixo do mínimo ignorado; preço por contrato, SEM liquidez');
    ok($it[1]['t'] === $now - 30, 'b: idade real informada pela Coingecko');
    ok($it[2]['src'] === 'dexscreener' && $it[2]['usd'] === 5.1 && $it[2]['reserve_usd'] === 9000.0 && $it[2]['pools_n'] === 2, 'c: fica o pool mais líquido, e conta os dois');
    ok($it[3]['usd'] === null && strpos($it[3]['why'], 'sem pool') === 0 && strpos($it[3]['why'], 'dexscreener') !== false && strpos($it[3]['why'], 'coingecko-simple') !== false, 'd: sem dado, e o motivo lista o que foi consultado: ' . $it[3]['why']);
    ok(($r['info']['ds_found'] ?? 0) === 2 && ($r['info']['cgs_found'] ?? 0) === 1, 'info conta o que cada fallback achou');
    ok(strpos(json_encode($r), 'KEY-SECRETA') === false, 'chave não vaza na resposta');
    $log = []; gm_handle(wantHex('ethereum', fbIds()), [], $now + 60, mockFb([], $log, $now)); ok(count($log) === 0, 'tudo em cache: nenhuma chamada nova (negativo vale 15 min)');
    break;
case 'fb_nokey':             // sem chave: GeckoTerminal vazio -> DexScreener; o preço por contrato exige chave e nem é tentado
    $r = gm_handle(wantHex('ethereum', fbIds()), [], $now, mockFb([], $log, $now));
    $k = array_map(function ($l) { return $l['kind']; }, $log);
    ok($k === ['primary', 'ds'], 'sem chave: só GeckoTerminal e DexScreener: ' . json_encode($k));
    $it = array_values($r['items']);
    ok($it[0]['src'] === 'dexscreener' && $it[2]['usd'] === 5.1, 'DexScreener cobre o que dá');
    ok($it[1]['usd'] === null && strpos($it[1]['why'], 'geckoterminal, dexscreener') !== false, 'b: sem preço por contrato, e o motivo diz que só duas fontes foram consultadas: ' . $it[1]['why']);
    break;
case 'fb_ds_429':            // DexScreener limita (429): pausa de 60 s, mas a Coingecko por contrato ainda responde
    $r = gm_handle(wantHex('ethereum', fbIds()), [], $now, mockFb(['ds' => '429'], $log, $now));
    $k = array_map(function ($l) { return $l['kind']; }, $log);
    ok($k === ['primary', 'ds', 'cgs'], 'mesmo com 429 do DexScreener a Coingecko por contrato é tentada: ' . json_encode($k));
    ok(($r['info']['ds_blocked'] ?? false) === true, 'info registra a pausa');
    $it = array_values($r['items']);
    ok($it[0]['src'] === 'coingecko-simple' && $it[0]['usd'] === 10.0 && $it[1]['usd'] === 7.77, 'preços vieram da Coingecko por contrato');
    ok($it[2]['usd'] === null, 'c: sem DexScreener e sem preço por contrato = sem dado, nunca estimado');
    $c = gm_load(); $c['items'] = []; gm_save($c, $now);        // esvazia o cache; a pausa do DexScreener fica
    $log = []; gm_handle(wantHex('ethereum', fbIds()), [], $now + 10, mockFb([], $log, $now + 10));
    ok(!in_array('ds', array_map(function ($l) { return $l['kind']; }, $log), true), 'em pausa: não chama o DexScreener');
    break;
case 'fb_primary_down':      // fonte principal fora do ar (500): nada é gravado e nenhum fallback "adivinha" em cima
    $r = gm_handle(wantHex('ethereum', fbIds()), [], $now, mockFb(['primary' => 'down'], $log, $now));
    $k = array_unique(array_map(function ($l) { return $l['kind']; }, $log));
    ok($k === ['primary'], 'falha da fonte principal não dispara os fallbacks de "sem pool": ' . json_encode(array_values($k)));
    foreach ($r['items'] as $it) { ok($it['usd'] === null, 'sem número inventado'); }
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
