<?php
/* pf-public.php — portfólio PÚBLICO e OPCIONAL, ligado a uma wallet (EVM) por assinatura.
   • Só quem assina com a carteira (personal_sign: grátis, sem transação) consegue publicar ou remover o portfólio daquele endereço.
   • Guarda só ticker, emissor, quantidade e endereço do token. NÃO guarda custo nem lucro/prejuízo.
   • Quem digita a wallet na busca vê essas posições. O pf-sync.php (portfólio privado e criptografado) não é tocado.
   Requisitos: PHP 7.4+ com bcmath e PDO MySQL (sem gmp). Credenciais ficam em pf-config.php (mesma pasta).
   GET  ?a=0x…                         → { ok, pos:[{t,i,n,a}], ts }   |  404 se aquela wallet não publicou
   POST { act:'pub'|'del', addr, ts, posj, sig }  (posj = JSON das posições em texto; sig = assinatura 0x…130 hex) */
declare(strict_types=1);
@include __DIR__ . '/pf-config.php';

const BEHIND_CLOUDFLARE = false;
const MAX_POS    = 300;
const MAX_POSJ   = 65536;
const RATE_MIN   = 60;     // requisições/min por IP
const PUB_PER_HR = 30;     // publicações/remoções por IP por hora (a verificação gasta CPU)
const SKEW_S     = 600;    // tolerância do relógio entre o navegador e o servidor
const TTL_DAYS   = 365;    // apaga portfólio público sem atualização há 1 ano

/* ───────────── Keccak-256 (o do Ethereum; NÃO é o SHA3-256 do PHP, o preenchimento é outro) ───────────── */

function kc_rol(int $x, int $n): int
{
    return $n === 0 ? $x : (($x << $n) | (($x >> (64 - $n)) & ~(-1 << $n)));
}

function kc_f(array &$A): void
{
    static $RC = null;
    if ($RC === null) {
        $RC = [];
        foreach (['0000000000000001', '0000000000008082', '800000000000808a', '8000000080008000', '000000000000808b', '0000000080000001',
                  '8000000080008081', '8000000000008009', '000000000000008a', '0000000000000088', '0000000080008009', '000000008000000a',
                  '000000008000808b', '800000000000008b', '8000000000008089', '8000000000008003', '8000000000008002', '8000000000000080',
                  '000000000000800a', '800000008000000a', '8000000080008081', '8000000000008080', '0000000080000001', '8000000080008008'] as $h) {
            $RC[] = unpack('J', (string)hex2bin($h))[1];
        }
    }
    static $R = [[0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14]];   // R[x][y]
    for ($r = 0; $r < 24; $r++) {
        $C = [];
        for ($x = 0; $x < 5; $x++) { $C[$x] = $A[$x] ^ $A[$x + 5] ^ $A[$x + 10] ^ $A[$x + 15] ^ $A[$x + 20]; }
        for ($x = 0; $x < 5; $x++) {
            $D = $C[($x + 4) % 5] ^ kc_rol($C[($x + 1) % 5], 1);
            for ($y = 0; $y < 25; $y += 5) { $A[$x + $y] ^= $D; }
        }
        $B = [];
        for ($x = 0; $x < 5; $x++) {
            for ($y = 0; $y < 5; $y++) { $B[$y + 5 * ((2 * $x + 3 * $y) % 5)] = kc_rol($A[$x + 5 * $y], $R[$x][$y]); }
        }
        for ($y = 0; $y < 25; $y += 5) {
            for ($x = 0; $x < 5; $x++) { $A[$x + $y] = $B[$x + $y] ^ (~$B[($x + 1) % 5 + $y] & $B[($x + 2) % 5 + $y]); }
        }
        $A[0] ^= $RC[$r];
    }
}

/** Keccak-256 de uma string binária → 32 bytes binários. */
function keccak256(string $data): string
{
    $rate = 136;
    $data .= "\x01";
    $data .= str_repeat("\x00", ($rate - strlen($data) % $rate) % $rate);
    $data[strlen($data) - 1] = chr(ord($data[strlen($data) - 1]) | 0x80);
    $A = array_fill(0, 25, 0);
    for ($o = 0, $n = strlen($data); $o < $n; $o += $rate) {
        $lanes = array_values(unpack('P17', substr($data, $o, $rate)));
        for ($i = 0; $i < 17; $i++) { $A[$i] ^= $lanes[$i]; }
        kc_f($A);
    }
    return substr(pack('P4', $A[0], $A[1], $A[2], $A[3]), 0, 32);
}

/* ───────────── secp256k1 com bcmath (coordenadas Jacobianas: só 1 inversão no fim) ───────────── */

function bn_h2d(string $h): string
{
    $r = '0';
    foreach (str_split(strtolower($h)) as $c) { $r = bcadd(bcmul($r, '16', 0), (string)hexdec($c), 0); }
    return $r;
}

function bn_d2h(string $d): string
{
    if ($d === '0') { return '0'; }
    $s = '';
    while (bccomp($d, '0', 0) > 0) { $s = dechex((int)bcmod($d, '16')) . $s; $d = bcdiv($d, '16', 0); }
    return $s;
}

function ec_p(): string { static $p = null; return $p ?? ($p = bn_h2d('fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f')); }
function ec_n(): string { static $n = null; return $n ?? ($n = bn_h2d('fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141')); }
function ec_md(string $x, string $m): string { $r = bcmod($x, $m); return ($r !== '' && $r[0] === '-') ? bcadd($r, $m, 0) : $r; }
function ec_fm(string $a, string $b): string { return bcmod(bcmul($a, $b, 0), ec_p()); }

function ec_dbl(?array $Pt): ?array
{
    if ($Pt === null) { return null; }
    [$X, $Y, $Z] = $Pt;
    if ($Y === '0') { return null; }
    $p = ec_p();
    $Y2 = ec_fm($Y, $Y);
    $S = ec_fm('4', ec_fm($X, $Y2));
    $M = ec_fm('3', ec_fm($X, $X));
    $X3 = ec_md(bcsub(ec_fm($M, $M), bcmul('2', $S, 0), 0), $p);
    $Y3 = ec_md(bcsub(ec_fm($M, ec_md(bcsub($S, $X3, 0), $p)), ec_fm('8', ec_fm($Y2, $Y2)), 0), $p);
    $Z3 = ec_fm('2', ec_fm($Y, $Z));
    return [$X3, $Y3, $Z3];
}

function ec_add(?array $A, ?array $B): ?array
{
    if ($A === null) { return $B; }
    if ($B === null) { return $A; }
    $p = ec_p();
    [$X1, $Y1, $Z1] = $A; [$X2, $Y2, $Z2] = $B;
    $Z1s = ec_fm($Z1, $Z1); $Z2s = ec_fm($Z2, $Z2);
    $U1 = ec_fm($X1, $Z2s); $U2 = ec_fm($X2, $Z1s);
    $S1 = ec_fm($Y1, ec_fm($Z2, $Z2s)); $S2 = ec_fm($Y2, ec_fm($Z1, $Z1s));
    if ($U1 === $U2) { return $S1 === $S2 ? ec_dbl($A) : null; }
    $H = ec_md(bcsub($U2, $U1, 0), $p); $R = ec_md(bcsub($S2, $S1, 0), $p);
    $H2 = ec_fm($H, $H); $H3 = ec_fm($H, $H2); $V = ec_fm($U1, $H2);
    $X3 = ec_md(bcsub(bcsub(ec_fm($R, $R), $H3, 0), bcmul('2', $V, 0), 0), $p);
    $Y3 = ec_md(bcsub(ec_fm($R, ec_md(bcsub($V, $X3, 0), $p)), ec_fm($S1, $H3), 0), $p);
    $Z3 = ec_fm($H, ec_fm($Z1, $Z2));
    return [$X3, $Y3, $Z3];
}

function ec_mul(string $kDec, array $Pt): ?array
{
    $R = null;
    foreach (str_split(bn_d2h($kDec)) as $c) {
        $v = hexdec($c);
        for ($b = 3; $b >= 0; $b--) {
            $R = ec_dbl($R);
            if (($v >> $b) & 1) { $R = ec_add($R, $Pt); }
        }
    }
    return $R;
}

/** Recupera o endereço (0x…, minúsculo) que assinou o hash de 32 bytes. sig = 65 bytes (r‖s‖v). null se inválida. */
function ec_recover(string $hash, string $sig): ?string
{
    if (strlen($sig) !== 65 || strlen($hash) !== 32) { return null; }
    $p = ec_p(); $n = ec_n();
    $r = bn_h2d(bin2hex(substr($sig, 0, 32)));
    $s = bn_h2d(bin2hex(substr($sig, 32, 32)));
    $v = ord($sig[64]);
    if ($v >= 27) { $v -= 27; }
    if ($v > 1 || bccomp($r, '1', 0) < 0 || bccomp($r, $n, 0) >= 0 || bccomp($s, '1', 0) < 0 || bccomp($s, $n, 0) >= 0) { return null; }
    $y2 = ec_md(bcadd(bcmul(bcmul($r, $r, 0), $r, 0), '7', 0), $p);
    $y = bcpowmod($y2, bcdiv(bcadd($p, '1', 0), '4', 0), $p);
    if (ec_fm($y, $y) !== $y2) { return null; }
    if (((int)bcmod($y, '2')) !== $v) { $y = bcsub($p, $y, 0); }
    $e = bn_h2d(bin2hex($hash));
    $rinv = bcpowmod($r, bcsub($n, '2', 0), $n);
    $u1 = ec_md(bcsub($n, bcmod(bcmul($e, $rinv, 0), $n), 0), $n);
    $u2 = bcmod(bcmul($s, $rinv, 0), $n);
    $G = [bn_h2d('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'), bn_h2d('483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8'), '1'];
    $Q = ec_add(ec_mul($u1, $G), ec_mul($u2, [$r, $y, '1']));
    if ($Q === null) { return null; }
    $zi = bcpowmod($Q[2], bcsub($p, '2', 0), $p);
    $zi2 = ec_fm($zi, $zi);
    $x = ec_fm($Q[0], $zi2);
    $yy = ec_fm($Q[1], ec_fm($zi2, $zi));
    $pub = hex2bin(str_pad(bn_d2h($x), 64, '0', STR_PAD_LEFT) . str_pad(bn_d2h($yy), 64, '0', STR_PAD_LEFT));
    return '0x' . substr(bin2hex(keccak256((string)$pub)), 24);
}

/* ───────────── mensagem assinada (o front monta o MESMO texto) ───────────── */

function pub_msg(string $act, string $addr, string $hash, int $ts): string
{
    return 'Onshare - ' . ($act === 'del' ? 'remover portfolio publico' : 'publicar portfolio') . "\n"
        . 'Carteira: ' . $addr . "\n"
        . 'Conteudo (sha256): ' . $hash . "\n"
        . 'Data (unix): ' . $ts . "\n"
        . 'Esta assinatura nao envia transacao e nao custa gas.';
}

/** true se $sigHex (0x + 130 hex) é assinatura personal_sign de $msg feita por $addr. */
function pub_verify(string $msg, string $sigHex, string $addr): bool
{
    if (!preg_match('/^0x[0-9a-fA-F]{130}$/', $sigHex)) { return false; }
    $h = keccak256("\x19Ethereum Signed Message:\n" . strlen($msg) . $msg);
    $rec = ec_recover($h, (string)hex2bin(substr($sigHex, 2)));
    return $rec !== null && hash_equals(strtolower($addr), $rec);
}

/** Valida e limpa a lista de posições. Devolve [{t,i,n,a}] ou null se o formato for inválido. */
function pub_clean(string $posj): ?array
{
    $a = json_decode($posj, true);
    if (!is_array($a) || count($a) > MAX_POS) { return null; }
    $out = [];
    foreach ($a as $x) {
        if (!is_array($x)) { continue; }
        $t = (string)($x['t'] ?? ''); $i = (string)($x['i'] ?? ''); $n = $x['n'] ?? null; $ad = (string)($x['a'] ?? '');
        if (!preg_match('/^[A-Za-z0-9._\-]{1,24}$/', $t) || !preg_match('/^[\p{L}\p{N} ._\-]{1,60}$/u', $i)) { continue; }
        if (!is_numeric($n) || !is_finite((float)$n) || (float)$n <= 0 || (float)$n > 1e15) { continue; }
        if ($ad !== '' && !preg_match('/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/', $ad)) { continue; }
        $out[] = ['t' => $t, 'i' => $i, 'n' => (float)$n, 'a' => $ad];
    }
    return $out;
}

/* ───────────── HTTP ───────────── */

function pub_out(int $c, array $a = []): void
{
    http_response_code($c);
    if ($c !== 204) { echo json_encode($a, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION); }
    exit;
}

function pub_hit(PDO $db, string $k, int $win, int $max): bool
{
    $w = intdiv(time(), $win);
    $db->prepare("INSERT INTO pf_rl(k,win,n) VALUES(?,?,1) ON DUPLICATE KEY UPDATE n=IF(win=VALUES(win),n+1,1),win=VALUES(win)")->execute([$k, $w]);
    $q = $db->prepare("SELECT n FROM pf_rl WHERE k=?"); $q->execute([$k]);
    return (int)$q->fetchColumn() <= $max;
}

function pub_main(): void
{
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    if (!defined('DB_DSN') || !defined('DB_USER') || !defined('DB_PASS')) { pub_out(500, ['error' => 'config']); }
    if (!function_exists('bcpowmod')) { pub_out(500, ['error' => 'bcmath']); }

    $o = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($o !== '') {
        $same = parse_url($o, PHP_URL_HOST) === explode(':', $_SERVER['HTTP_HOST'] ?? '')[0];
        if (!$same && !in_array($o, defined('PF_ORIGINS') ? PF_ORIGINS : [], true)) { pub_out(403, ['error' => 'origin']); }
        if (!$same) {
            header('Access-Control-Allow-Origin: ' . $o); header('Vary: Origin');
            header('Access-Control-Allow-Methods: GET, POST, OPTIONS'); header('Access-Control-Allow-Headers: Content-Type');
        }
    }
    $m = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($m === 'OPTIONS') { pub_out(204); }

    try { $db = new PDO(DB_DSN, DB_USER, DB_PASS, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]); }
    catch (Throwable $e) { pub_out(503, ['error' => 'db']); }

    try {
        $db->exec("CREATE TABLE IF NOT EXISTS pf_pub(addr CHAR(42) NOT NULL PRIMARY KEY, pos MEDIUMTEXT NOT NULL, ts INT UNSIGNED NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, KEY(updated_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
        $db->exec("CREATE TABLE IF NOT EXISTS pf_rl(k CHAR(70) NOT NULL PRIMARY KEY, win INT UNSIGNED NOT NULL, n INT UNSIGNED NOT NULL, t TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB");
        if (random_int(1, 200) === 1) { $db->exec("DELETE FROM pf_pub WHERE updated_at < NOW() - INTERVAL " . TTL_DAYS . " DAY"); }

        $ip = BEHIND_CLOUDFLARE ? ($_SERVER['HTTP_CF_CONNECTING_IP'] ?? '') : ($_SERVER['REMOTE_ADDR'] ?? '');
        $iph = substr(hash('sha256', $ip . 'pub'), 0, 32);
        if (!pub_hit($db, 'u:' . $iph, 60, RATE_MIN)) { pub_out(429, ['error' => 'rate']); }

        if ($m === 'GET') {
            $a = strtolower((string)($_GET['a'] ?? ''));
            if (!preg_match('/^0x[0-9a-f]{40}$/', $a)) { pub_out(400, ['error' => 'addr']); }
            $q = $db->prepare("SELECT pos, ts FROM pf_pub WHERE addr=?"); $q->execute([$a]);
            $r = $q->fetch(PDO::FETCH_ASSOC);
            if (!$r || (string)$r['pos'] === '[]') { pub_out(404); }
            pub_out(200, ['ok' => true, 'pos' => json_decode((string)$r['pos'], true) ?: [], 'ts' => (int)$r['ts']]);
        }
        if ($m !== 'POST') { pub_out(405); }

        $raw = file_get_contents('php://input', false, null, 0, MAX_POSJ + 4096);
        $b = json_decode((string)$raw, true);
        if (!is_array($b)) { pub_out(400, ['error' => 'body']); }
        $act = (string)($b['act'] ?? ''); $addr = strtolower((string)($b['addr'] ?? '')); $ts = (int)($b['ts'] ?? 0);
        $posj = (string)($b['posj'] ?? ''); $sig = (string)($b['sig'] ?? '');
        if (($act !== 'pub' && $act !== 'del') || !preg_match('/^0x[0-9a-f]{40}$/', $addr) || strlen($posj) > MAX_POSJ) { pub_out(400, ['error' => 'body']); }
        if (abs(time() - $ts) > SKEW_S) { pub_out(400, ['error' => 'clock']); }
        if (!pub_hit($db, 'p:' . $iph, 3600, PUB_PER_HR)) { pub_out(429, ['error' => 'quota']); }

        $pos = null;
        if ($act === 'pub') { $pos = pub_clean($posj); if ($pos === null) { pub_out(400, ['error' => 'pos']); } }
        if (!pub_verify(pub_msg($act, $addr, hash('sha256', $posj), $ts), $sig, $addr)) { pub_out(403, ['error' => 'sig']); }

        $db->beginTransaction();
        $q = $db->prepare("SELECT ts FROM pf_pub WHERE addr=? FOR UPDATE"); $q->execute([$addr]);
        $old = $q->fetchColumn();
        if ($old !== false && $ts <= (int)$old) { $db->rollBack(); pub_out(409, ['error' => 'replay']); }   // impede reaproveitar uma assinatura antiga
        if ($act === 'del') {
            /* não apaga a linha: guarda uma lista vazia com o ts, para uma assinatura antiga de "publicar" não poder ser reaproveitada */
            $db->prepare("INSERT INTO pf_pub(addr,pos,ts) VALUES(?,?,?) ON DUPLICATE KEY UPDATE pos=VALUES(pos), ts=VALUES(ts)")->execute([$addr, '[]', $ts]);
            $db->commit(); pub_out(200, ['ok' => true, 'del' => true]);
        }
        $db->prepare("INSERT INTO pf_pub(addr,pos,ts) VALUES(?,?,?) ON DUPLICATE KEY UPDATE pos=VALUES(pos), ts=VALUES(ts)")->execute([$addr, json_encode($pos, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION), $ts]);
        $db->commit(); pub_out(200, ['ok' => true, 'n' => count($pos)]);
    } catch (Throwable $e) {
        if (isset($db) && $db->inTransaction()) { $db->rollBack(); }
        pub_out(500, ['error' => 'server']);
    }
}

if (!defined('PUB_NO_MAIN')) { pub_main(); }