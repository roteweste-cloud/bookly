<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Services\BookIngestService;
use Bookly\Services\EpubBuilder;
use Bookly\Services\ImageService;
use Bookly\Services\KindleClippingsParser;
use Bookly\Services\MailService;
use Bookly\Services\TagService;

final class KindleController
{
    private const MAX_DEVICES = 10;
    private const RATE_LIMIT_PER_HOUR = 10;

    public static function config(): never
    {
        $user = Auth::requireUser();
        $cfg = MailService::getConfig();
        Http::json([
            'mail_enabled' => MailService::isEnabled(),
            'from_email' => MailService::isEnabled() ? (string)$cfg['from_email'] : '',
            'max_attachment_mb' => (int)$cfg['max_attachment_mb'],
            'devices' => self::devicesOf($user),
            'is_admin' => $user['role'] === 'admin',
        ]);
    }

    public static function saveDevices(): never
    {
        $user = Auth::requireUser();
        $body = Http::jsonBody();
        $in = $body['devices'] ?? null;
        if (!is_array($in) || count($in) > self::MAX_DEVICES) {
            Http::error('Ungültige Geräteliste (maximal ' . self::MAX_DEVICES . ' Geräte).', 422);
        }

        $devices = [];
        $seen = [];
        foreach ($in as $d) {
            if (!is_array($d)) {
                continue;
            }
            $name = mb_substr(trim((string)($d['name'] ?? '')), 0, 60);
            $email = strtolower(trim((string)($d['email'] ?? '')));
            if ($name === '') {
                Http::error('Bitte jedem Kindle einen Namen geben.', 422);
            }
            if (!MailService::isKindleAddress($email)) {
                Http::error("„{$email}“ ist keine gültige Kindle-Adresse (z. B. name_1234@kindle.com).", 422);
            }
            if (isset($seen[$email])) {
                continue;
            }
            $seen[$email] = true;
            $id = preg_match('/^[a-f0-9]{8,32}$/', (string)($d['id'] ?? '')) ? (string)$d['id'] : bin2hex(random_bytes(6));
            $devices[] = ['id' => $id, 'name' => $name, 'email' => $email, 'is_default' => !empty($d['is_default'])];
        }
        $hasDefault = false;
        foreach ($devices as &$d) {
            if ($d['is_default'] && !$hasDefault) {
                $hasDefault = true;
            } else {
                $d['is_default'] = false;
            }
        }
        unset($d);
        if (!$hasDefault && $devices !== []) {
            $devices[0]['is_default'] = true;
        }

        $prefs = $user['preferences'];
        $prefs['kindle_devices'] = $devices;
        Database::pdo()->prepare('UPDATE users SET preferences_json = ? WHERE id = ?')
            ->execute([json_encode($prefs, JSON_UNESCAPED_UNICODE), $user['id']]);

        Http::json(['ok' => true, 'devices' => $devices]);
    }

    public static function sendBook(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        if (($book['format'] ?? '') === 'kindle') {
            Http::error('Kindle-Katalog-Einträge enthalten keine Datei zum Versenden.', 422);
        }

        if (!MailService::isEnabled()) {
            Http::error('Der E-Mail-Versand ist noch nicht eingerichtet. Bitte den Administrator bitten, ihn unter „Verwaltung“ zu aktivieren – oder lade das Kindle-EPUB herunter.', 503);
        }

        $body = Http::jsonBody();
        $device = self::resolveDevice($user, $body);
        $mode = (string)($body['mode'] ?? 'auto');

        // Rate-Limit
        $since = gmdate('Y-m-d H:i:s', time() - 3600);
        $cnt = Database::pdo()->prepare("SELECT COUNT(*) FROM kindle_sends WHERE user_id = ? AND status = 'sent' AND created_at > ?");
        $cnt->execute([$user['id'], $since]);
        if ((int)$cnt->fetchColumn() >= self::RATE_LIMIT_PER_HOUR) {
            Http::error('Zu viele Sendungen in der letzten Stunde (max. ' . self::RATE_LIMIT_PER_HOUR . '). Bitte später erneut versuchen.', 429);
        }

        $cfg = MailService::getConfig();
        $maxBytes = (int)$cfg['max_attachment_mb'] * 1024 * 1024;
        $tmpPath = null;
        $subject = (string)$book['title'];
        $sentFormat = '';

        try {
            $format = (string)$book['format'];
            if ($format === 'pdf') {
                $path = Bootstrap::storagePath("books/{$book['uuid']}/original.pdf");
                $name = EpubBuilder::safeFilename($book, 'pdf');
                $mime = 'application/pdf';
                if ($mode === 'convert') {
                    $subject = 'Convert';
                    $sentFormat = 'pdf_convert';
                } else {
                    $sentFormat = 'pdf';
                }
            } elseif ($format === 'epub' && $mode !== 'rebuild') {
                $path = Bootstrap::storagePath("books/{$book['uuid']}/original.epub");
                $name = EpubBuilder::safeFilename($book, 'epub');
                $mime = 'application/epub+zip';
                $sentFormat = 'epub';
            } else {
                $built = EpubBuilder::buildToTempFile($book);
                $path = $tmpPath = $built['path'];
                $name = $built['filename'];
                $mime = 'application/epub+zip';
                $sentFormat = 'epub_rebuilt';
            }

            if (!is_file($path)) {
                Http::error('Die Buchdatei wurde nicht gefunden.', 404);
            }
            $size = (int)filesize($path);
            if ($size > $maxBytes) {
                Http::error(sprintf(
                    'Die Datei ist mit %.1f MB zu groß für den E-Mail-Versand (Limit %d MB). Lade das EPUB herunter und sende es über amazon.de/sendtokindle.',
                    $size / 1048576,
                    (int)$cfg['max_attachment_mb']
                ), 413);
            }

            try {
                MailService::send(
                    $device['email'],
                    $subject,
                    "„{$book['title']}“ wurde von Bookly an dein Kindle gesendet.",
                    ['path' => $path, 'name' => $name, 'mime' => $mime]
                );
                self::log($user['id'], $bookId, $device, $sentFormat, $size, 'sent', '');
            } catch (\Throwable $e) {
                self::log($user['id'], $bookId, $device, $sentFormat, $size, 'failed', $e->getMessage());
                Http::error($e->getMessage(), 502);
            }
        } finally {
            if ($tmpPath !== null) {
                @unlink($tmpPath);
            }
        }

        Http::json(['ok' => true, 'device' => $device['name'], 'format' => $sentFormat]);
    }

    public static function exportEpub(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        if ($book['format'] === 'kindle') {
            Http::error('Kindle-Katalog-Einträge enthalten keine EPUB-Datei zum Export.', 422);
        }
        if ($book['format'] === 'pdf') {
            Http::error('PDF-Bücher können nicht in EPUB umgewandelt werden – nutze „Original laden“.', 422);
        }

        if ($book['format'] === 'epub' && empty($_GET['rebuild'])) {
            $path = Bootstrap::storagePath("books/{$book['uuid']}/original.epub");
            Http::streamFile($path, 'application/epub+zip', EpubBuilder::safeFilename($book, 'epub'), false, 0);
        }

        try {
            $built = EpubBuilder::buildToTempFile($book);
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }
        register_shutdown_function(static function () use ($built): void {
            @unlink($built['path']);
        });
        Http::streamFile($built['path'], 'application/epub+zip', $built['filename'], false, 0);
    }

    public static function history(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);
        $stmt = Database::pdo()->prepare(
            'SELECT device_name, sent_format, status, created_at FROM kindle_sends
             WHERE user_id = ? AND book_id = ? ORDER BY created_at DESC, id DESC LIMIT 5'
        );
        $stmt->execute([$user['id'], $bookId]);
        Http::json(['history' => $stmt->fetchAll()]);
    }

    /**
     * POST /api/kindle/clippings/preview – Parst My Clippings.txt und zeigt Vorschau inkl. Matching.
     */
    public static function previewClippings(): never
    {
        $user = Auth::requireUser();
        $raw = '';
        if (!empty($_FILES['file']) && is_uploaded_file($_FILES['file']['tmp_name'])) {
            if ((int)$_FILES['file']['size'] > 10 * 1024 * 1024) {
                Http::error('Die Clippings-Datei ist zu groß (max. 10 MB).', 413);
            }
            $raw = (string)file_get_contents($_FILES['file']['tmp_name']);
        } else {
            $body = Http::jsonBody();
            $raw = (string)($body['content'] ?? '');
        }

        if (trim($raw) === '') {
            Http::error('Bitte eine gültige „My Clippings.txt“-Datei auswählen.', 422);
        }

        $parsed = KindleClippingsParser::parse($raw);
        if ($parsed === []) {
            Http::error('In dieser Datei wurden keine Kindle-Markierungen gefunden.', 422);
        }

        // Zugängliche Bücher des Nutzers zum Matching laden
        $pdo = Database::pdo();
        $accSql = Auth::accessibleBooksSql('b', ':adm', ':u1', ':u2', ':u3');
        $bStmt = $pdo->prepare("SELECT b.id, b.title, b.author FROM books b WHERE {$accSql}");
        $bStmt->execute([
            ':adm' => $user['role'] === 'admin' ? 1 : 0,
            ':u1' => $user['id'],
            ':u2' => $user['id'],
            ':u3' => $user['id'],
        ]);
        $existingBooks = $bStmt->fetchAll();

        $byKey = [];
        $byTitle = [];
        foreach ($existingBooks as $eb) {
            $tk = KindleClippingsParser::normalizeKey((string)$eb['title']);
            $ak = KindleClippingsParser::normalizeKey((string)$eb['author']);
            $byKey["{$tk}|{$ak}"] = $eb;
            if ($tk !== '' && !isset($byTitle[$tk])) {
                $byTitle[$tk] = $eb;
            }
        }

        $items = [];
        foreach ($parsed as $p) {
            $tk = KindleClippingsParser::normalizeKey($p['title']);
            $ak = KindleClippingsParser::normalizeKey($p['author']);
            $matched = $byKey["{$tk}|{$ak}"] ?? ($byTitle[$tk] ?? null);

            $existingQuotes = [];
            if ($matched) {
                $qStmt = $pdo->prepare('SELECT quote_exact FROM highlights WHERE user_id = ? AND book_id = ?');
                $qStmt->execute([$user['id'], (int)$matched['id']]);
                foreach ($qStmt->fetchAll(\PDO::FETCH_COLUMN) as $q) {
                    $existingQuotes[mb_strtolower(trim((string)$q))] = true;
                }
            }

            $newCount = 0;
            foreach ($p['highlights'] as $hl) {
                if (!isset($existingQuotes[mb_strtolower(trim($hl['quote']))])) {
                    $newCount++;
                }
            }

            $items[] = [
                'key' => $p['key'],
                'title' => $p['title'],
                'author' => $p['author'],
                'matched_book_id' => $matched ? (int)$matched['id'] : null,
                'matched_book_title' => $matched ? (string)$matched['title'] : null,
                'total_highlights' => count($p['highlights']),
                'new_highlights' => $newCount,
                'highlights' => $p['highlights'],
            ];
        }

        Http::json([
            'ok' => true,
            'can_create_books' => $user['role'] === 'admin' || $user['can_upload'],
            'books' => $items,
        ]);
    }

    /**
     * POST /api/kindle/clippings/import – Importiert ausgewählte Bücher & Markierungen aus My Clippings.txt.
     */
    public static function importClippings(): never
    {
        $user = Auth::requireUser();
        $body = Http::jsonBody();
        $items = $body['books'] ?? null;
        if (!is_array($items) || $items === []) {
            Http::error('Keine Bücher zum Import ausgewählt.', 422);
        }

        $visibility = (string)($body['visibility'] ?? 'private');
        if (!in_array($visibility, ['private', 'selected', 'all'], true)) {
            $visibility = 'private';
        }
        $canCreate = $user['role'] === 'admin' || $user['can_upload'];
        $pdo = Database::pdo();
        $now = Bootstrap::now();

        $createdBooks = 0;
        $importedHighlights = 0;
        $skippedDuplicates = 0;

        foreach ($items as $item) {
            if (!is_array($item)) {
                continue;
            }
            $bookId = isset($item['matched_book_id']) && (int)$item['matched_book_id'] > 0
                ? (int)$item['matched_book_id']
                : 0;

            if ($bookId > 0) {
                BookController::findAuthorizedBook($bookId, $user);
            } else {
                if (!$canCreate) {
                    continue;
                }
                $title = trim((string)($item['title'] ?? ''));
                if ($title === '') {
                    continue;
                }
                $created = BookIngestService::createKindleCatalogBook($user['id'], [
                    'title' => $title,
                    'author' => trim((string)($item['author'] ?? '')),
                    'visibility' => $visibility,
                    'tags' => is_array($item['tags'] ?? null) ? $item['tags'] : [],
                ]);
                $bookId = (int)$created['id'];
                $createdBooks++;
            }

            $qStmt = $pdo->prepare('SELECT quote_exact FROM highlights WHERE user_id = ? AND book_id = ?');
            $qStmt->execute([$user['id'], $bookId]);
            $existingQuotes = [];
            foreach ($qStmt->fetchAll(\PDO::FETCH_COLUMN) as $q) {
                $existingQuotes[mb_strtolower(trim((string)$q))] = true;
            }

            $ins = $pdo->prepare(
                'INSERT INTO highlights (uuid, user_id, book_id, chapter_index, start_offset, end_offset, quote_exact, quote_prefix, quote_suffix, color, note, created_at, updated_at)
                 VALUES (?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?)'
            );

            foreach ((array)($item['highlights'] ?? []) as $hl) {
                if (!is_array($hl)) {
                    continue;
                }
                $quote = trim((string)($hl['quote'] ?? ''));
                if ($quote === '') {
                    continue;
                }
                $qKey = mb_strtolower($quote);
                if (isset($existingQuotes[$qKey])) {
                    $skippedDuplicates++;
                    continue;
                }
                $existingQuotes[$qKey] = true;
                $noteParts = [];
                if (!empty($hl['note'])) {
                    $noteParts[] = trim((string)$hl['note']);
                }
                $locMeta = [];
                if (!empty($hl['page'])) {
                    $locMeta[] = 'S. ' . $hl['page'];
                }
                if (!empty($hl['location'])) {
                    $locMeta[] = 'Pos. ' . $hl['location'];
                }
                $suffix = $locMeta !== [] ? ('Kindle (' . implode(', ', $locMeta) . ')') : 'Kindle';
                $ins->execute([
                    Bootstrap::uuid(),
                    $user['id'],
                    $bookId,
                    $quote,
                    '',
                    $suffix,
                    'sand',
                    implode("\n", $noteParts),
                    $now,
                    $now,
                ]);
                $importedHighlights++;
            }
        }

        Http::json([
            'ok' => true,
            'created_books' => $createdBooks,
            'imported_highlights' => $importedHighlights,
            'skipped_duplicates' => $skippedDuplicates,
        ], 201);
    }

    /**
     * POST /api/kindle/library/preview – Vorschau & Deduplizierung für den Amazon-Kindle-Bibliotheks-Sync.
     * Unterstützt:
     *  1) Direktes Amazon-JSON von lesen.amazon.de/kindle-library/search (itemsList + paginationToken)
     *  2) Gespeicherte HTML-Seite von lesen.amazon.de/kindle-library (Strg+S)
     *  3) Bookly-JSON ({ books: [...] }) oder JSON-Array
     */
    public static function previewLibrarySync(): never
    {
        $user = Auth::requireUser();
        $rawText = '';
        $rawBooks = null;
        $nextToken = '';

        if (!empty($_FILES['file']) && is_uploaded_file($_FILES['file']['tmp_name'])) {
            if ((int)$_FILES['file']['size'] > 15 * 1024 * 1024) {
                Http::error('Die Import-Datei ist zu groß (max. 15 MB).', 413);
            }
            $rawText = (string)file_get_contents($_FILES['file']['tmp_name']);
        } else {
            $body = Http::jsonBody();
            if (is_array($body['books'] ?? null)) {
                $rawBooks = $body['books'];
            } elseif (is_array($body['itemsList'] ?? null)) {
                $rawBooks = $body['itemsList'];
                $nextToken = trim((string)($body['paginationToken'] ?? ''));
            } elseif (isset($body['raw']) && is_string($body['raw'])) {
                $rawText = $body['raw'];
            } elseif (isset($body['json']) && is_string($body['json'])) {
                $rawText = $body['json'];
            }
        }

        if ($rawBooks === null && trim($rawText) !== '') {
            $trimmed = ltrim($rawText, "\xEF\xBB\xBF \t\r\n");
            if (str_starts_with($trimmed, '{') || str_starts_with($trimmed, '[')) {
                $decoded = json_decode($trimmed, true);
                if (is_array($decoded)) {
                    if (is_array($decoded['itemsList'] ?? null)) {
                        $rawBooks = $decoded['itemsList'];
                        $nextToken = trim((string)($decoded['paginationToken'] ?? ''));
                    } elseif (is_array($decoded['books'] ?? null)) {
                        $rawBooks = $decoded['books'];
                        $nextToken = trim((string)($decoded['paginationToken'] ?? ''));
                    } else {
                        $rawBooks = $decoded;
                    }
                }
            } elseif (str_contains(strtolower($trimmed), '<html') || str_contains($trimmed, 'library-item-option-')) {
                $rawBooks = self::parseKindleLibraryHtml($trimmed);
            }
        }

        if (!is_array($rawBooks) || $rawBooks === []) {
            Http::error('Keine Amazon-Kindle-Bücher erkannt. Bitte das JSON von lesen.amazon.de oder die gespeicherte HTML-Seite (Strg+S) verwenden.', 422);
        }

        $pdo = Database::pdo();
        $accSql = Auth::accessibleBooksSql('b', ':adm', ':u1', ':u2', ':u3');
        $bStmt = $pdo->prepare("SELECT b.id, b.title, b.author, b.format, b.external_asin, b.external_url, b.cover_type FROM books b WHERE {$accSql}");
        $bStmt->execute([
            ':adm' => $user['role'] === 'admin' ? 1 : 0,
            ':u1' => $user['id'],
            ':u2' => $user['id'],
            ':u3' => $user['id'],
        ]);
        $existingBooks = $bStmt->fetchAll();

        $byAsin = [];
        $byKey = [];
        foreach ($existingBooks as $eb) {
            $asinKey = strtoupper(trim((string)($eb['external_asin'] ?? '')));
            if ($asinKey !== '') {
                $byAsin[$asinKey] = $eb;
            }
            $tk = KindleClippingsParser::normalizeKey((string)$eb['title']);
            $ak = KindleClippingsParser::normalizeKey((string)$eb['author']);
            if ($tk !== '') {
                $byKey["{$tk}|{$ak}"] = $eb;
            }
        }

        $seenAsins = [];
        $items = [];
        foreach (array_slice($rawBooks, 0, 1000) as $row) {
            if (!is_array($row)) {
                continue;
            }
            $title = self::cleanAmazonTitle((string)($row['title'] ?? ''));
            if ($title === '') {
                continue;
            }
            $author = self::cleanAmazonAuthors($row['authors'] ?? ($row['author'] ?? ''));
            $rawAsin = trim((string)($row['asin'] ?? $row['external_asin'] ?? ''));
            $rawUrl = trim((string)($row['webReaderUrl'] ?? $row['read_url'] ?? $row['url'] ?? $row['external_url'] ?? ''));
            $asin = BookIngestService::extractAsin($rawAsin !== '' ? $rawAsin : $rawUrl);
            if ($asin !== '') {
                if (isset($seenAsins[$asin])) {
                    continue;
                }
                $seenAsins[$asin] = true;
            }
            $readUrl = BookIngestService::normalizeKindleUrl($rawUrl, $asin);
            $coverUrl = trim((string)($row['cover_url'] ?? $row['productUrl'] ?? $row['cover'] ?? ''));
            if ($coverUrl !== '' && !preg_match('/^https?:\/\//i', $coverUrl)) {
                $coverUrl = '';
            }
            $isSample = strtoupper((string)($row['resourceType'] ?? '')) === 'EBOOK_SAMPLE' || !empty($row['is_sample']);

            $matched = ($asin !== '' && isset($byAsin[$asin])) ? $byAsin[$asin] : null;
            if ($matched === null) {
                $tk = KindleClippingsParser::normalizeKey($title);
                $ak = KindleClippingsParser::normalizeKey($author);
                $matched = $byKey["{$tk}|{$ak}"] ?? null;
            }

            $status = 'new';
            if ($matched !== null) {
                $needsAsin = $asin !== '' && trim((string)($matched['external_asin'] ?? '')) === '';
                $needsCover = $coverUrl !== '' && ($matched['cover_type'] ?? 'auto') !== 'file';
                $status = ($needsAsin || $needsCover) ? 'enrich' : 'exists';
            }

            $items[] = [
                'asin' => $asin,
                'title' => mb_substr($title, 0, 250),
                'author' => mb_substr($author, 0, 250),
                'cover_url' => mb_substr($coverUrl, 0, 500),
                'read_url' => $readUrl,
                'is_sample' => $isSample,
                'status' => $status,
                'matched_book_id' => $matched ? (int)$matched['id'] : null,
                'matched_book_title' => $matched ? (string)$matched['title'] : null,
                'matched_format' => $matched ? (string)$matched['format'] : null,
            ];
        }

        Http::json([
            'ok' => true,
            'can_create_books' => $user['role'] === 'admin' || $user['can_upload'],
            'next_token' => $nextToken,
            'books' => $items,
        ]);
    }

    /**
     * Bereinigt Amazon-Titel (z. B. entfernt "(German Edition)" am Ende).
     */
    public static function cleanAmazonTitle(string $title): string
    {
        $t = trim(preg_replace('/\s+/u', ' ', $title) ?? $title);
        $t = preg_replace('/\s*\((?:German|English|Kindle)\s+Edition\)\s*$/iu', '', $t) ?? $t;
        return trim($t);
    }

    /**
     * Wandelt Amazons Autorenformat ["Droste, Julian:Gaschler, Christian:"] in "Julian Droste, Christian Gaschler" um.
     * @param mixed $raw
     */
    public static function cleanAmazonAuthors(mixed $raw): string
    {
        $parts = [];
        $list = is_array($raw) ? $raw : [(string)$raw];
        foreach ($list as $entry) {
            foreach (explode(':', (string)$entry) as $seg) {
                $seg = trim($seg, " \t\n\r\0\x0B;,");
                if ($seg === '') {
                    continue;
                }
                if (str_contains($seg, ',')) {
                    [$last, $first] = array_map('trim', explode(',', $seg, 2));
                    $seg = ($first !== '' && $last !== '') ? "{$first} {$last}" : trim($seg, ', ');
                }
                $parts[] = $seg;
            }
        }
        return implode(', ', array_values(array_unique($parts)));
    }

    /**
     * Parst eine per Strg+S gespeicherte HTML-Seite von lesen.amazon.de/kindle-library.
     * @return array<int, array<string, mixed>>
     */
    public static function parseKindleLibraryHtml(string $html): array
    {
        $prev = libxml_use_internal_errors(true);
        $dom = new \DOMDocument('1.0', 'UTF-8');
        $dom->loadHTML('<?xml encoding="utf-8" ?>' . $html, LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        $xp = new \DOMXPath($dom);
        $items = [];
        foreach ($xp->query('//li[starts-with(@id, "library-item-option-")]') ?: [] as $li) {
            /** @var \DOMElement $li */
            $id = (string)$li->getAttribute('id');
            $isSample = str_contains($id, 'sample-main-');
            if (!preg_match('/([A-Z0-9]{10})$/i', $id, $m)) {
                continue;
            }
            $asin = strtoupper($m[1]);
            $titleNode = $xp->query('.//*[starts-with(@id, "title-")]', $li)?->item(0);
            $authorNode = $xp->query('.//*[starts-with(@id, "author-")]', $li)?->item(0);
            $imgNode = $xp->query('.//img', $li)?->item(0);
            $title = trim($titleNode ? $titleNode->textContent : ($imgNode instanceof \DOMElement ? $imgNode->getAttribute('alt') : ''));
            if ($title === '') {
                continue;
            }
            $author = trim($authorNode ? $authorNode->textContent : '');
            $cover = $imgNode instanceof \DOMElement ? trim($imgNode->getAttribute('src')) : '';
            $items[] = [
                'asin' => $asin,
                'title' => $title,
                'author' => str_replace(';', ':', $author),
                'cover_url' => $cover,
                'webReaderUrl' => 'https://lesen.amazon.de/?asin=' . $asin,
                'is_sample' => $isSample,
            ];
        }
        return $items;
    }

    /**
     * POST /api/kindle/library/import – Importiert ausgewählte Amazon-Kindle-Bücher (dedupliziert per ASIN).
     */
    public static function importLibrarySync(): never
    {
        $user = Auth::requireUser();
        if (!$user['can_upload'] && $user['role'] !== 'admin') {
            Http::error('Du hast derzeit keine Berechtigung zum Anlegen neuer Bücher.', 403);
        }

        $body = Http::jsonBody();
        $items = $body['books'] ?? null;
        if (!is_array($items) || $items === []) {
            Http::error('Keine Bücher zum Import ausgewählt.', 422);
        }

        $visibility = (string)($body['visibility'] ?? Database::getSetting('default_upload_visibility', 'private'));
        if (!in_array($visibility, ['private', 'selected', 'all'], true)) {
            $visibility = 'private';
        }
        $enrichExisting = !array_key_exists('enrich_existing', $body) || !empty($body['enrich_existing']);

        $pdo = Database::pdo();
        $now = Bootstrap::now();
        $created = 0;
        $enriched = 0;
        $skipped = 0;

        foreach (array_slice($items, 0, 500) as $item) {
            if (!is_array($item)) {
                continue;
            }
            $title = trim((string)($item['title'] ?? ''));
            if ($title === '') {
                continue;
            }
            $author = trim((string)($item['author'] ?? ''));
            $asin = BookIngestService::extractAsin((string)($item['asin'] ?? $item['external_asin'] ?? $item['read_url'] ?? ''));
            $readUrl = BookIngestService::normalizeKindleUrl((string)($item['read_url'] ?? $item['external_url'] ?? ''), $asin);
            $coverUrl = trim((string)($item['cover_url'] ?? ''));

            // Duplikatsprüfung über ASIN oder matched_book_id
            $existing = null;
            if ($asin !== '') {
                $s = $pdo->prepare('SELECT * FROM books WHERE owner_id = ? AND UPPER(external_asin) = ? LIMIT 1');
                $s->execute([$user['id'], strtoupper($asin)]);
                $existing = $s->fetch() ?: null;
            }
            if ($existing === null && !empty($item['matched_book_id'])) {
                $s = $pdo->prepare('SELECT * FROM books WHERE id = ? LIMIT 1');
                $s->execute([(int)$item['matched_book_id']]);
                $cand = $s->fetch() ?: null;
                if ($cand && Auth::canEditBook($user, $cand)) {
                    $existing = $cand;
                }
            }

            if ($existing !== null) {
                if (!$enrichExisting) {
                    $skipped++;
                    continue;
                }
                $updates = [];
                $params = [];
                if ($asin !== '' && trim((string)($existing['external_asin'] ?? '')) === '') {
                    $updates[] = 'external_asin = ?';
                    $params[] = $asin;
                }
                if ($readUrl !== '' && trim((string)($existing['external_url'] ?? '')) === '') {
                    $updates[] = 'external_url = ?';
                    $params[] = $readUrl;
                }
                if ($coverUrl !== '' && ($existing['cover_type'] ?? 'auto') !== 'file') {
                    try {
                        $rel = ImageService::saveCoverFromUrl((string)$existing['uuid'], $coverUrl);
                        $updates[] = "cover_type = 'file'";
                        $updates[] = 'cover_path = ?';
                        $params[] = $rel;
                    } catch (\Throwable) {
                        // Cover-Download optional
                    }
                }
                $curTags = json_decode((string)($existing['tags_json'] ?? '[]'), true);
                $curTags = is_array($curTags) ? $curTags : [];
                $nextTags = TagService::applySystemTags($curTags, [
                    'format' => (string)$existing['format'],
                    'author' => (string)$existing['author'],
                    'external_asin' => $asin !== '' ? $asin : (string)($existing['external_asin'] ?? ''),
                    'external_url' => $readUrl !== '' ? $readUrl : (string)($existing['external_url'] ?? ''),
                ]);
                if ($nextTags !== $curTags) {
                    $updates[] = 'tags_json = ?';
                    $params[] = json_encode($nextTags, JSON_UNESCAPED_UNICODE);
                }
                if ($updates !== []) {
                    $updates[] = 'updated_at = ?';
                    $params[] = $now;
                    $params[] = (int)$existing['id'];
                    $pdo->prepare('UPDATE books SET ' . implode(', ', $updates) . ' WHERE id = ?')->execute($params);
                    $enriched++;
                } else {
                    $skipped++;
                }
                continue;
            }

            $suggested = TagService::suggestTagsForBook([
                'title' => $title,
                'author' => $author,
                'format' => 'kindle',
                'external_asin' => $asin,
                'external_url' => $readUrl,
            ]);

            BookIngestService::createKindleCatalogBook($user['id'], [
                'title' => $title,
                'author' => $author,
                'external_asin' => $asin,
                'external_url' => $readUrl,
                'cover_url' => $coverUrl,
                'visibility' => $visibility,
                'tags' => $suggested,
            ]);
            $created++;
        }

        Http::json([
            'ok' => true,
            'created' => $created,
            'enriched' => $enriched,
            'skipped' => $skipped,
        ], 201);
    }

    // ------------------------------------------------------------ intern

    /** @return array<int, array{id:string,name:string,email:string,is_default:bool}> */
    private static function devicesOf(array $user): array
    {
        $raw = $user['preferences']['kindle_devices'] ?? [];
        $out = [];
        foreach (is_array($raw) ? $raw : [] as $d) {
            if (is_array($d) && !empty($d['email'])) {
                $out[] = [
                    'id' => (string)($d['id'] ?? ''),
                    'name' => (string)($d['name'] ?? 'Kindle'),
                    'email' => (string)$d['email'],
                    'is_default' => !empty($d['is_default']),
                ];
            }
        }
        return $out;
    }

    private static function resolveDevice(array $user, array $body): array
    {
        $devices = self::devicesOf($user);
        $id = (string)($body['device_id'] ?? '');
        if ($id !== '') {
            foreach ($devices as $d) {
                if ($d['id'] === $id) {
                    return $d;
                }
            }
            Http::error('Das gewählte Kindle-Gerät wurde nicht gefunden.', 422);
        }
        $email = strtolower(trim((string)($body['email'] ?? '')));
        if ($email !== '') {
            if (!MailService::isKindleAddress($email)) {
                Http::error('Bitte eine gültige Kindle-Adresse (…@kindle.com) angeben.', 422);
            }
            return ['id' => '', 'name' => 'Kindle', 'email' => $email, 'is_default' => false];
        }
        foreach ($devices as $d) {
            if ($d['is_default']) {
                return $d;
            }
        }
        if ($devices !== []) {
            return $devices[0];
        }
        Http::error('Bitte zuerst ein Kindle-Gerät mit seiner @kindle.com-Adresse hinterlegen.', 422);
    }

    private static function log(int $userId, int $bookId, array $device, string $format, int $size, string $status, string $error): void
    {
        Database::pdo()->prepare(
            'INSERT INTO kindle_sends (user_id, book_id, device_name, target_email, sent_format, file_size, status, error_message, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([$userId, $bookId, mb_substr($device['name'], 0, 80), $device['email'], $format, $size, $status, mb_substr($error, 0, 500), Bootstrap::now()]);
    }
}
