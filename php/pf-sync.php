<?php
/* pf-sync.php — guarda um bloco CRIPTOGRAFADO no cliente (o servidor não consegue ler). Sem contas/login.
   Coloque na mesma pasta do onshare.html e preencha as constantes. As tabelas são criadas sozinhas. */
/* Credenciais ficam em pf-config.php (na mesma pasta), assim você não perde ao atualizar este arquivo. */
@include __DIR__ . '/pf-config.php';

/* ---- proteção contra abuso ---- */
const BEHIND_CLOUDFLARE = false;      // true: usa CF-Connecting-IP (só ligue se o site REALMENTE passa pela Cloudflare)
const MAX_BLOB_NEW   = 32768;         // 32 KB: tamanho máximo ao CRIAR (portfólio novo é pequeno)
const MAX_BLOB       = 131072;        // 128 KB: tamanho máximo ao atualizar
const RATE_MIN       = 60;            // requisições/min por IP
const NEW_PER_IP_HR  = 20;            // linhas novas por IP por hora (folga p/ IP compartilhado)
const NEW_GLOBAL_HR  = 500;           // linhas novas no site inteiro por hora
const MAX_ROWS       = 50000;         // teto de portfólios guardados
const MAX_BYTES      = 400 * 1048576; // teto de espaço total dos blobs (400 MB)
const TTL_DAYS       = 365;           // apaga portfólios sem uso há 1 ano

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
function out(int $c, array $a = []) { http_response_code($c); if ($c !== 204) echo json_encode($a); exit; }
function hex64($v) { return is_string($v) && preg_match('/^[a-f0-9]{64}$/', $v); }

/* só aceita chamadas vindas do próprio site (barra uso casual de outros sites; não é segurança forte) */
if (!defined('DB_DSN') || !defined('DB_USER') || !defined('DB_PASS')) out(500, ['error' => 'config']);
$o = $_SERVER['HTTP_ORIGIN'] ?? '';
if ($o !== '') {
  $same = parse_url($o, PHP_URL_HOST) === explode(':', $_SERVER['HTTP_HOST'] ?? '')[0];
  if (!$same && !in_array($o, defined('PF_ORIGINS') ? PF_ORIGINS : [], true)) out(403, ['error' => 'origin']);
  if (!$same) {  /* CORS só para as origens liberadas em pf-config.php (ex.: Live Server em desenvolvimento) */
    header('Access-Control-Allow-Origin: ' . $o); header('Vary: Origin');
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS'); header('Access-Control-Allow-Headers: Content-Type');
  }
}
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') out(204);

try { $db = new PDO(DB_DSN, DB_USER, DB_PASS, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]); }
catch (Throwable $e) { out(503, ['error' => 'db']); }

function hit(PDO $db, string $k, int $win, int $max): bool {
  $w = intdiv(time(), $win);
  $db->prepare("INSERT INTO pf_rl(k,win,n) VALUES(?,?,1) ON DUPLICATE KEY UPDATE n=IF(win=VALUES(win),n+1,1),win=VALUES(win)")->execute([$k, $w]);
  $q = $db->prepare("SELECT n FROM pf_rl WHERE k=?"); $q->execute([$k]);
  return (int)$q->fetchColumn() <= $max;
}

try {
  $db->exec("CREATE TABLE IF NOT EXISTS pf_store(id CHAR(64) NOT NULL PRIMARY KEY, wh CHAR(64) NOT NULL, rev INT UNSIGNED NOT NULL DEFAULT 1, blob_data MEDIUMTEXT NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, KEY(updated_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $db->exec("CREATE TABLE IF NOT EXISTS pf_rl(k CHAR(70) NOT NULL PRIMARY KEY, win INT UNSIGNED NOT NULL, n INT UNSIGNED NOT NULL, t TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB");

  /* limpeza ocasional (1 em 200 requisições) */
  if (random_int(1, 200) === 1) {
    $db->exec("DELETE FROM pf_store WHERE updated_at < NOW() - INTERVAL " . TTL_DAYS . " DAY");
    $db->exec("DELETE FROM pf_rl WHERE t < NOW() - INTERVAL 2 DAY");
  }

  $ip  = BEHIND_CLOUDFLARE ? ($_SERVER['HTTP_CF_CONNECTING_IP'] ?? '') : ($_SERVER['REMOTE_ADDR'] ?? '');
  $iph = substr(hash('sha256', $ip . 'pf'), 0, 32);
  if (!hit($db, 'r:' . $iph, 60, RATE_MIN)) out(429, ['error' => 'rate']);

  if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $id = $_GET['id'] ?? '';
    if (!hex64($id)) out(400, ['error' => 'id']);
    $q = $db->prepare("SELECT rev, blob_data FROM pf_store WHERE id=?"); $q->execute([$id]);
    $r = $q->fetch(PDO::FETCH_ASSOC);
    if (!$r) out(404);
    out(200, ['rev' => (int)$r['rev'], 'blob' => $r['blob_data']]);
  }

  if ($_SERVER['REQUEST_METHOD'] !== 'POST') out(405);
  $raw = file_get_contents('php://input', false, null, 0, MAX_BLOB + 2048);
  $b = json_decode($raw, true);
  if (!is_array($b) || !hex64($b['id'] ?? null) || !hex64($b['wk'] ?? null)) out(400, ['error' => 'body']);
  $wh = hash('sha256', $b['wk']);

  $db->beginTransaction();
  $q = $db->prepare("SELECT wh, rev, blob_data FROM pf_store WHERE id=? FOR UPDATE"); $q->execute([$b['id']]);
  $r = $q->fetch(PDO::FETCH_ASSOC);

  if (!empty($b['del'])) {
    $ok = $r && hash_equals($r['wh'], $wh);
    if ($ok) $db->prepare("DELETE FROM pf_store WHERE id=?")->execute([$b['id']]);
    $db->commit(); out($ok ? 200 : 403);
  }

  $blob = $b['blob'] ?? null;
  $lim = $r ? MAX_BLOB : MAX_BLOB_NEW;
  if (!is_string($blob) || $blob === '' || strlen($blob) > $lim || !preg_match('/^[A-Za-z0-9+\/=]+$/', $blob)) { $db->rollBack(); out(400, ['error' => 'blob']); }

  if (!$r) {
    /* criação: cotas por IP e globais + tetos de linhas e de espaço */
    if (!hit($db, 'c:' . $iph, 3600, NEW_PER_IP_HR) || !hit($db, 'g:all', 3600, NEW_GLOBAL_HR)) { $db->rollBack(); out(429, ['error' => 'quota']); }
    $row = $db->query("SELECT COUNT(*) c, COALESCE(SUM(LENGTH(blob_data)),0) s FROM pf_store")->fetch(PDO::FETCH_ASSOC);
    if ((int)$row['c'] >= MAX_ROWS || (int)$row['s'] >= MAX_BYTES) { $db->rollBack(); out(507, ['error' => 'full']); }
    $db->prepare("INSERT INTO pf_store(id,wh,rev,blob_data) VALUES(?,?,1,?)")->execute([$b['id'], $wh, $blob]);
    $db->commit(); out(200, ['rev' => 1]);
  }
  if (!hash_equals($r['wh'], $wh)) { $db->rollBack(); out(403, ['error' => 'auth']); }
  if ((int)($b['rev'] ?? -1) !== (int)$r['rev']) { $db->rollBack(); out(409, ['rev' => (int)$r['rev'], 'blob' => $r['blob_data']]); }
  $n = (int)$r['rev'] + 1;
  $db->prepare("UPDATE pf_store SET rev=?, blob_data=? WHERE id=?")->execute([$n, $blob, $b['id']]);
  $db->commit(); out(200, ['rev' => $n]);
} catch (Throwable $e) {
  if (isset($db) && $db->inTransaction()) $db->rollBack();
  out(500, ['error' => 'server']);
}