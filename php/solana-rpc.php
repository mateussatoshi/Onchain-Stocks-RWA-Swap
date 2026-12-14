<?php
/* Solana RPC proxy: the Helius key stays on the server and never reaches the browser.
   Key: HELIUS_API_KEY (environment / .env via run.sh) or ['keys']['helius'] in pricescall.config.php.
   If it fails, the front end falls back to public RPCs. */
header('Content-Type: application/json');
header('Cache-Control: no-store');

function fail(int $code, string $msg): void {
    http_response_code($code);
    echo json_encode(['jsonrpc' => '2.0', 'id' => null, 'error' => ['code' => -32000, 'message' => $msg]]);
    exit;
}

// Browser calls: same host, or Live Server
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if ($origin !== '') {
    $p = parse_url($origin);
    $host = ($p['host'] ?? '') . (isset($p['port']) ? ':' . $p['port'] : '');
    $live = in_array($origin, ['http://localhost:5500', 'http://127.0.0.1:5500'], true);
    if (!$live && $host !== ($_SERVER['HTTP_HOST'] ?? '')) fail(403, 'origin not allowed');
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Access-Control-Allow-Headers: Content-Type');
    header('Vary: Origin');
}
$verb = $_SERVER['REQUEST_METHOD'] ?? '';
if ($verb === 'OPTIONS') { http_response_code(204); exit; }
if ($verb !== 'POST') fail(405, 'POST only');

$body = (string) file_get_contents('php://input', false, null, 0, 20001);
if (strlen($body) > 20000) fail(413, 'request too large');
$req = json_decode($body, true);
$allowed = ['getMultipleAccounts', 'getBalance', 'getTokenAccountsByOwner',
            'getSignatureStatuses', 'sendTransaction', 'getHealth'];
if (!is_array($req) || !in_array($req['method'] ?? '', $allowed, true)) fail(400, 'method not allowed');

$key = (string) getenv('HELIUS_API_KEY');
if ($key === '') {
    foreach ([__DIR__ . '/pricescall.config.php', dirname(__DIR__) . '/pricescall.config.php'] as $f) {
        if (is_file($f)) { $cfg = include $f; $key = (string) ($cfg['keys']['helius'] ?? ''); break; }
    }
}
if ($key === '') fail(503, 'Helius key not configured');

$ch = curl_init('https://mainnet.helius-rpc.com/?api-key=' . rawurlencode($key));
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => $body,
    CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 15,
]);
$res = curl_exec($ch);
$status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
if ($res === false || $status === 0) fail(502, 'RPC unreachable');
http_response_code($status);
echo $res;