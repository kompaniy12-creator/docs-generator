<?php
// The external copy of the portal's file storage (layer 2) — runs on the office's hosting (JDM), from cron.
//
//   php ~/kopie-portal/pull.php            one run: download what waits, confirm it, apply the retention
//
// Asks the portal's `kopia` function for the copies not yet confirmed, downloads each one to
// ~/kopie-portal/pliki/<bucket>/<wersja>/<path>, computes its sha256 and confirms it. It deletes nothing except
// the files the portal reports as removed by its retention, so both places keep files equally long.
// The key lives in ~/kopie-portal/.klucz (chmod 600) and is never written to the log or the screen.
// This file in the repository (tools/kopia-jdm/pull.php) is the master copy — it contains no secret.

declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

const API = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/kopia';
const BUDZET_S = 240;            // one run works at most this long
const PORCJA = 20;               // records per request
const MAX_LOG = 1048576;         // log.txt is rotated at 1 MB

$dir = __DIR__;
$pliki = $dir . '/pliki';
umask(0077);
$start = time();
$stat = ['pobrano' => 0, 'bajty' => 0, 'bledy' => 0, 'usunieto' => 0, 'zostalo' => 0];
$uwagi = [];

function zapisz_log(string $dir, string $linia): void {
    $f = $dir . '/log.txt';
    if (is_file($f) && filesize($f) > MAX_LOG) { @rename($f, $dir . '/log.1.txt'); }
    @file_put_contents($f, gmdate('Y-m-d\TH:i:s\Z') . ' ' . $linia . "\n", FILE_APPEND | LOCK_EX);
    @chmod($f, 0600);
}
function koniec(string $dir, array $stat, array $uwagi, int $start, int $kod): never {
    $ok = $kod === 0 ? 'ok' : 'BLAD';
    $l = sprintf('%s pobrano=%d bajty=%d bledy=%d usunieto=%d zostalo=%d czas=%ds', $ok, $stat['pobrano'], $stat['bajty'], $stat['bledy'], $stat['usunieto'], $stat['zostalo'], time() - $start);
    if ($uwagi) { $l .= ' uwagi=' . implode('; ', array_slice(array_unique($uwagi), 0, 5)); }
    zapisz_log($dir, $l);
    echo $l, "\n";
    exit($kod);
}
// A relative path made only of plain segments: no "..", no ".", no empty ones, no backslashes or control characters.
function bezpieczna(mixed $p): ?string {
    if (!is_string($p) || $p === '' || strlen($p) > 2000) { return null; }
    if (preg_match('/[\x00-\x1f\x7f\\\\]/', $p)) { return null; }
    if ($p[0] === '/' || str_ends_with($p, '/')) { return null; }
    foreach (explode('/', $p) as $s) {
        if ($s === '' || $s === '.' || $s === '..' || strlen($s) > 255) { return null; }
    }
    return $p;
}
// bucket and version are single segments of letters, digits, dot, dash, underscore — never starting with a dot
function segment(mixed $s): ?string {
    return is_string($s) && preg_match('/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/', $s) ? $s : null;
}
function miejsce(string $pliki, mixed $bucket, mixed $wersja, mixed $sciezka): ?string {
    $b = segment($bucket); $w = segment($wersja); $s = bezpieczna($sciezka);
    return ($b === null || $w === null || $s === null) ? null : $pliki . '/' . $b . '/' . $w . '/' . $s;
}
function api(string $klucz, array $body): array {
    $ch = curl_init(API);
    curl_setopt_array($ch, [
        CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 60, CURLOPT_CONNECTTIMEOUT => 15,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'x-kopia-key: ' . $klucz],
        CURLOPT_POSTFIELDS => json_encode($body),
    ]);
    $odp = curl_exec($ch);
    $kod = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    $j = is_string($odp) ? json_decode($odp, true) : null;
    return [$kod, is_array($j) ? $j : []];
}
// only links to the portal's own storage are ever followed
function pobierz(string $url, string $cel): bool {
    if (!str_starts_with($url, 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/storage/v1/object/sign/kopie/')) { return false; }
    $fh = fopen($cel, 'wb');
    if (!$fh) { return false; }
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_FILE => $fh, CURLOPT_TIMEOUT => 600, CURLOPT_CONNECTTIMEOUT => 15, CURLOPT_FAILONERROR => true,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_FOLLOWLOCATION => false,
    ]);
    $ok = curl_exec($ch) === true && (int) curl_getinfo($ch, CURLINFO_HTTP_CODE) === 200;
    curl_close($ch);
    fclose($fh);
    return $ok;
}

// ---- one run at a time
$lock = fopen($dir . '/.lock', 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) { echo "inna kopia jeszcze pracuje\n"; exit(0); }

$klucz = trim((string) @file_get_contents($dir . '/.klucz'));
if (!preg_match('/^[0-9a-f]{64}$/', $klucz)) { $uwagi[] = 'brak klucza (.klucz)'; koniec($dir, $stat, $uwagi, $start, 1); }
if (!is_dir($pliki) && !mkdir($pliki, 0700, true)) { $uwagi[] = 'nie mozna utworzyc katalogu pliki'; koniec($dir, $stat, $uwagi, $start, 1); }

// ---- download and confirm
$po = 0; $kod_wyjscia = 0;
while (time() - $start < BUDZET_S) {
    [$kod, $odp] = api($klucz, ['action' => 'czekajace', 'limit' => PORCJA, 'po_id' => $po]);
    if ($kod === 429) { $uwagi[] = 'limit wywolan'; break; }
    if ($kod !== 200 || !isset($odp['pliki']) || !is_array($odp['pliki'])) { $uwagi[] = 'czekajace: HTTP ' . $kod; $kod_wyjscia = 1; break; }
    $stat['zostalo'] = (int) ($odp['zostalo'] ?? 0);
    if (!$odp['pliki'] && empty($odp['ostatni_id'])) { break; }
    foreach ($odp['pliki'] as $p) {
        if (time() - $start >= BUDZET_S) { break 2; }
        $id = (int) ($p['id'] ?? 0);
        $cel = miejsce($pliki, $p['bucket'] ?? null, $p['wersja'] ?? null, $p['sciezka'] ?? null);
        if ($id <= 0 || $cel === null || !is_string($p['url'] ?? null)) { $stat['bledy']++; $uwagi[] = 'odrzucona sciezka (id ' . $id . ')'; continue; }
        if (!is_dir(dirname($cel)) && !mkdir(dirname($cel), 0700, true)) { $stat['bledy']++; $uwagi[] = 'katalog (id ' . $id . ')'; continue; }
        $tmp = $cel . '.czesc';
        if (!pobierz($p['url'], $tmp)) { @unlink($tmp); $stat['bledy']++; $uwagi[] = 'pobieranie (id ' . $id . ')'; continue; }
        clearstatcache(true, $tmp);
        $rozmiar = filesize($tmp); $sha = hash_file('sha256', $tmp);
        if ($rozmiar === false || $sha === false || $rozmiar !== (int) ($p['rozmiar'] ?? -1)) { @unlink($tmp); $stat['bledy']++; $uwagi[] = 'rozmiar (id ' . $id . ')'; continue; }
        [$k2, $o2] = api($klucz, ['action' => 'potwierdz', 'id' => $id, 'sha256' => $sha, 'rozmiar' => $rozmiar]);
        if ($k2 !== 200 || empty($o2['ok'])) { @unlink($tmp); $stat['bledy']++; $uwagi[] = 'potwierdzenie HTTP ' . $k2 . ' (id ' . $id . ')'; if ($k2 === 429) { break 2; } continue; }
        if (!rename($tmp, $cel)) { @unlink($tmp); $stat['bledy']++; $uwagi[] = 'zapis (id ' . $id . ')'; continue; }
        @chmod($cel, 0600);
        $stat['pobrano']++; $stat['bajty'] += $rozmiar;
    }
    $po = (int) ($odp['ostatni_id'] ?? 0);      // go past this page: a file that keeps failing must not block the rest
    if ($po <= 0) { break; }
}

// ---- retention: what the portal removed is removed here too
if ($kod_wyjscia === 0 && time() - $start < BUDZET_S) {
    [$kod, $odp] = api($klucz, ['action' => 'usuniete']);
    if ($kod === 200 && is_array($odp['pliki'] ?? null) && $odp['pliki']) {
        $ids = [];
        foreach ($odp['pliki'] as $p) {
            $id = (int) ($p['id'] ?? 0);
            $cel = miejsce($pliki, $p['bucket'] ?? null, $p['wersja'] ?? null, $p['sciezka'] ?? null);
            if ($id <= 0 || $cel === null) { continue; }
            if (is_file($cel) && !is_link($cel)) { if (!unlink($cel)) { $stat['bledy']++; continue; } $stat['usunieto']++; }
            // empty folders left behind go as well, never above pliki/
            for ($d = dirname($cel); strlen($d) > strlen($pliki) && str_starts_with($d, $pliki . '/'); $d = dirname($d)) { if (!@rmdir($d)) { break; } }
            $ids[] = $id;
        }
        if ($ids) { api($klucz, ['action' => 'potwierdz_usuniecie', 'ids' => $ids]); }
    } elseif ($kod !== 200) { $uwagi[] = 'usuniete: HTTP ' . $kod; }
}
if ($stat['bledy'] > 0) { $kod_wyjscia = 1; }
koniec($dir, $stat, $uwagi, $start, $kod_wyjscia);
