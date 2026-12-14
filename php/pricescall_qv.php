<?php
/**
 * pricescall_qv.php — verificação de liquidez por COTAÇÃO REAL (Quoter), no servidor.  (v2)
 *
 * Por que existe: a "profundidade" do pool (2·L/√P no tick atual) subestima pools de liquidez concentrada e, pior, o servidor
 * guardava só UM pool por token (o de maior profundidade) enquanto o swap do site cota TODOS os pools (todas as taxas, ETH/USDG/WETH)
 * e usa o que rende mais. Agora o teste olha todos os pools achados (pools[...]['alts'] no V4, pools3[...]['alts'] no V3),
 * pede ao Quoter uma compra de US$ 50 em cada um e compara com o PREÇO DE REFERÊNCIA (CoinGecko por endereço / Stooq / Yahoo),
 * como o site faz. Se o melhor rendeu >= min_ratio, o pool conta como "com liquidez" e a API devolve pool.qv_usd.
 *
 * Só testa tokens cuja melhor profundidade ficou ABAIXO de v4.min_depth_usd (os fundos passam direto).
 *
 * Ajustes (opcionais) no pricescall.config.php:
 *   'qv' => ['usd' => 50.0, 'min_ratio' => 0.7, 'per_run' => 60, 'max_alts' => 6, 'enabled' => true]
 */
declare(strict_types=1);

function qv_cfg(array $cfg): array
{
    return array_replace([
        'enabled'   => true,
        'usd'       => 50.0,      // tamanho da compra de teste, em US$
        'min_ratio' => 0.7,       // precisa render >= 70% do que o preço de referência prometia (taxa do pool incluída)
        'ttl_ok'    => 10800,     // quem passou é reconferido a cada 3 h
        'ttl_no'    => 3600,      // quem falhou é reconferido a cada 1 h
        'per_run'   => 60,        // máximo de cotações por atualização (cada uma é 1 eth_call); um token testa todos os seus pools
        'max_alts'  => 6,         // máximo de pools testados por token e por venue
        'v4_quoter' => '0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94',   // CONFIG.V4_QUOTER_ADDRESS do front
        'v3_quoter' => '0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7',   // CONFIG.UNISWAP_V3.QUOTER_V2 do front
    ], is_array($cfg['qv'] ?? null) ? $cfg['qv'] : []);
}

/** Inteiro decimal grande (string) → hexadecimal, sem bcmath/gmp. */
function qv_dec2hex(string $d): string
{
    $d = ltrim($d, '0');
    if ($d === '') { return '0'; }
    $hex = '';
    while ($d !== '') {
        $rem = 0; $q = '';
        $n = strlen($d);
        for ($i = 0; $i < $n; $i++) {
            $cur = $rem * 10 + (int)$d[$i];
            $q .= (string)intdiv($cur, 16);
            $rem = $cur % 16;
        }
        $hex = dechex($rem) . $hex;
        $d = ltrim($q, '0');
    }
    return $hex;
}

/** Quantidade humana → unidades inteiras (string). */
function qv_units(float $x, int $dec): string
{
    return sprintf('%.0f', $x * pow(10, $dec));
}

/** V4 Quoter: quoteExactInputSingle((PoolKey,bool zeroForOne,uint128 exactAmount,bytes hookData)). */
function qv_call_v4(string $quoter, array $key, bool $zeroForOne, string $amtDec): array
{
    $data = '0x' . selector('quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes))')
        . p32('20')                                         // offset do struct (dinâmico, por causa do bytes)
        . p32((string)$key['c0']) . p32((string)$key['c1'])
        . p32(dechex((int)$key['fee'])) . p32(dechex((int)$key['ts'])) . p32((string)$key['hooks'])
        . p32($zeroForOne ? '1' : '0')
        . p32(qv_dec2hex($amtDec))
        . p32('100')                                        // offset do bytes dentro do struct (8 palavras = 0x100)
        . p32('0');                                         // hookData vazio
    return call_eth_call($quoter, $data);
}

/** V3 QuoterV2: quoteExactInputSingle((tokenIn,tokenOut,amountIn,fee,sqrtPriceLimitX96)). */
function qv_call_v3(string $quoter, string $tokenIn, string $tokenOut, int $fee, string $amtDec): array
{
    $data = '0x' . selector('quoteExactInputSingle((address,address,uint256,uint24,uint160))')
        . p32($tokenIn) . p32($tokenOut) . p32(qv_dec2hex($amtDec)) . p32(dechex($fee)) . p32('0');
    return call_eth_call($quoter, $data);
}

/** Melhor profundidade (US$) entre os pools lidos do token; null se não há pool lido recentemente. */
function qv_best_depth(array $S, array $cfg, string $sym, ?float $ethUsd, int $now): ?float
{
    $best = null;
    foreach (['v4pool', 'v3pool', 'v2pool'] as $ps) {
        $e = $S['q'][$sym][$ps] ?? null;
        if (!$e || !isset($e['v'], $e['qs'], $e['dq'], $e['t']) || ($now - (int)$e['t']) > 604800) { continue; }
        $qu = quote_usd($cfg, (string)$e['qs'], $ethUsd);
        if ($qu === null) { continue; }
        $d = (float)$e['dq'] * $qu;
        if ($best === null || $d > $best) { $best = $d; }
    }
    return $best;
}

/** Preço de referência em US$ do token: CoinGecko por endereço / Stooq / Yahoo; senão o preço do pool. [usd|null, 'ref'|'pool'] */
function qv_ref_usd(array $S, array $cfg, string $sym, ?float $ethUsd, int $now): array
{
    foreach (['v4pool', 'v3pool', 'v2pool'] as $ps) {
        $e = $S['q'][$sym][$ps] ?? null;
        if (!$e || !isset($e['v'], $e['qs'], $e['t']) || ($now - (int)$e['t']) > 604800) { continue; }
        $u = entry_usd($cfg, $e, $ethUsd);
        if ($u !== null && valid_price($u)) { return [$u, 'pool']; }
    }
    foreach (['cgaddr', 'stooq', 'yahoo'] as $s) {
        $e = usable($S, $cfg, $sym, $s, $now);
        if ($e && valid_price($e['v'])) { return [(float)$e['v'], 'ref']; }
    }
    return [null, ''];
}

/** Todos os pools conhecidos do token na venue ('v4'|'v3'): o principal + os alternativos achados na descoberta. */
function qv_alts(array $S, string $pid, string $venue, int $max): array
{
    $list = [];
    $seen = [];
    if ($venue === 'v4') {
        $rec = $S['pools'][$pid] ?? null;
        if (!$rec || empty($rec['key'])) { return []; }
        $all = array_merge([['key' => $rec['key'], 'qs' => $rec['qs'] ?? '']], is_array($rec['alts'] ?? null) ? $rec['alts'] : []);
        foreach ($all as $a) {
            if (empty($a['key']) || empty($a['qs'])) { continue; }
            $id = $a['qs'] . '|' . (int)$a['key']['fee'] . '|' . (int)$a['key']['ts'] . '|' . strtolower((string)$a['key']['hooks']);
            if (isset($seen[$id])) { continue; }
            $seen[$id] = true;
            $list[] = ['key' => $a['key'], 'qs' => (string)$a['qs'], 'label' => $a['qs'] . ' fee ' . (int)$a['key']['fee']];
        }
    } else {
        $rec = $S['pools3'][$pid] ?? null;
        if (!$rec || empty($rec['addr'])) { return []; }
        $all = array_merge([['qs' => $rec['qs'] ?? '', 'fee' => $rec['fee'] ?? 0]], is_array($rec['alts'] ?? null) ? $rec['alts'] : []);
        foreach ($all as $a) {
            if (empty($a['qs']) || empty($a['fee'])) { continue; }
            $id = $a['qs'] . '|' . (int)$a['fee'];
            if (isset($seen[$id])) { continue; }
            $seen[$id] = true;
            $list[] = ['fee' => (int)$a['fee'], 'qs' => (string)$a['qs'], 'label' => $a['qs'] . ' fee ' . (int)$a['fee']];
        }
    }
    return array_slice($list, 0, max(1, $max));
}

/** Roda a compra de teste em TODOS os pools V4/V3 dos tokens rasos e guarda o melhor resultado em $S['qv'][símbolo][venue]. */
function phase_qverify(array &$S, array $cfg, ?float $ethUsd, int $now): void
{
    $qc = qv_cfg($cfg);
    if (empty($qc['enabled']) || over_budget()) { return; }
    $S['qv'] = is_array($S['qv'] ?? null) ? $S['qv'] : [];
    $chain = $cfg['v4']['chain'];
    $min = (float)$cfg['v4']['min_depth_usd'];
    $qa4 = v4_quote_addrs($cfg['v4']);
    $qa3 = pool_quote_addrs($cfg);
    $calls = []; $meta = [];

    foreach ($cfg['tokens'] as $sym => $t) {
        if (count($calls) >= (int)$qc['per_run']) { break; }
        $base = strtolower((string)$t['address']);
        $pid = 'tok:' . $base;
        $dB = dec_of($S, $chain, $base);
        if ($dB === null) { continue; }
        $depth = qv_best_depth($S, $cfg, $sym, $ethUsd, $now);
        if ($depth === null || $depth >= $min) { continue; }                    // sem pool lido, ou já tem profundidade: não precisa de teste
        [$refUsd, $refKind] = qv_ref_usd($S, $cfg, $sym, $ethUsd, $now);
        if ($refUsd === null || $refUsd <= 0) { continue; }
        $expTokens = (float)$qc['usd'] / $refUsd;                               // quanto do token US$ 50 deveriam comprar
        foreach (['v4', 'v3'] as $venue) {
            $prev = $S['qv'][$sym][$venue] ?? null;
            if ($prev && (int)($prev['v'] ?? 1) === 2 && ($now - (int)$prev['t']) < (int)(!empty($prev['ok']) ? $qc['ttl_ok'] : $qc['ttl_no'])) { continue; }
            foreach (qv_alts($S, $pid, $venue, (int)$qc['max_alts']) as $alt) {
                $qs = $alt['qs'];
                $qaddr = $venue === 'v4' ? ($qa4[$qs] ?? null) : ($qa3[$qs] ?? null);
                $qu = quote_usd($cfg, $qs, $ethUsd);
                if ($qaddr === null || $qu === null || $qu <= 0) { continue; }
                $dQ = dec_of($S, $chain, $qaddr);
                if ($dQ === null) { continue; }
                $amtDec = qv_units((float)$qc['usd'] / $qu, $dQ);               // US$ 50 em unidades da cotação (USDG/ETH/WETH)
                if ($venue === 'v4') {
                    $zfo = strtolower((string)$alt['key']['c0']) === strtolower($qaddr);   // entrando com a moeda de cotação
                    $calls[] = qv_call_v4((string)$qc['v4_quoter'], $alt['key'], $zfo, $amtDec);
                } else {
                    $calls[] = qv_call_v3((string)$qc['v3_quoter'], $qaddr, $base, (int)$alt['fee'], $amtDec);
                }
                $meta[] = ['sym' => $sym, 'venue' => $venue, 'label' => $alt['label'], 'exp' => $expTokens, 'dB' => $dB, 'ref' => $refUsd, 'kind' => $refKind];
            }
        }
    }
    if (!$calls) { return; }

    $by = [];
    foreach (rpc_batch($S, $cfg, $chain, $calls) as $i => $r) {
        $m = $meta[$i];
        $k = $m['sym'] . '|' . $m['venue'];
        if (!isset($by[$k])) { $by[$k] = ['m' => $m, 'best' => null, 'unsure' => 0, 'n' => 0, 'why' => []]; }
        $by[$k]['n']++;
        if (rpc_unsure($r)) { $by[$k]['unsure']++; continue; }                  // RPC não respondeu: tenta de novo na próxima atualização
        if (!$r['ok']) { $by[$k]['why'][] = $m['label'] . ': ' . (string)($r['e'] ?? 'revert'); continue; }
        $got = word_f($r['r'], 0, 32);
        if ($got === null || $got <= 0) { $by[$k]['why'][] = $m['label'] . ': devolveu 0'; continue; }
        $tokens = $got / pow(10, $m['dB']);
        $ratio = $tokens / $m['exp'];
        if ($by[$k]['best'] === null || $ratio > $by[$k]['best']['ratio']) { $by[$k]['best'] = ['ratio' => $ratio, 'via' => $m['label'], 'tokens' => $tokens]; }
    }

    foreach ($by as $x) {
        $m = $x['m']; $best = $x['best'];
        if ($best === null && $x['unsure'] >= $x['n']) { continue; }
        $ok = $best !== null && $best['ratio'] >= (float)$qc['min_ratio'];
        if (!$ok && $x['unsure'] > 0) { continue; }                             // parte dos pools sem resposta: não condena ainda
        $row = ['v' => 2, 't' => $now, 'ok' => $ok, 'ratio' => 0.0, 'usd' => (float)$qc['usd'], 'px' => 0.0, 'via' => '', 'reason' => ''];
        if ($best !== null) {
            $row['ratio'] = round($best['ratio'], 3);
            $row['via'] = $best['via'];
            $row['px'] = $m['kind'] === 'ref' ? (float)$m['ref'] : ($best['tokens'] > 0 ? (float)$qc['usd'] / $best['tokens'] : 0.0);
            $row['reason'] = $ok ? 'ok · ' . $best['via'] : 'melhor pool (' . $best['via'] . ') rendeu só ' . round($best['ratio'] * 100) . '% do esperado';
        } else {
            $row['reason'] = 'nenhum pool cotou: ' . implode(' | ', array_slice($x['why'], 0, 3));
        }
        $S['qv'][$m['sym']][$m['venue']] = $row;
    }
}

/** Resultado válido do teste para o par (símbolo, venue), ou null. */
function qv_accept(array $S, array $cfg, string $sym, string $venue, int $now): ?array
{
    $qc = qv_cfg($cfg);
    if (empty($qc['enabled'])) { return null; }
    $q = $S['qv'][$sym][$venue] ?? null;
    if (!$q || empty($q['ok']) || ($now - (int)$q['t']) > 2 * (int)$qc['ttl_ok']) { return null; }
    return ['usd' => (float)$q['usd'], 'ratio' => (float)$q['ratio'], 'px' => (float)($q['px'] ?? 0), 'via' => (string)($q['via'] ?? '')];
}