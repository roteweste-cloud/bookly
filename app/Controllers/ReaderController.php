<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Services\HtmlSanitizer;
use Bookly\Services\ImageService;

final class ReaderController
{
    public static function manifest(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);

        Http::json([
            'book' => BookController::formatBook($book, $user),
            'manifest' => self::loadManifest($book),
        ]);
    }

    public static function sharedManifest(string $token): never
    {
        $book = BookController::findByShareToken($token);

        Http::json([
            'book' => BookController::formatSharedBook($book, $token),
            'manifest' => self::loadManifest($book),
        ]);
    }

    private static function loadManifest(array $book): array
    {
        $manifestPath = Bootstrap::storagePath("books/{$book['uuid']}/manifest.json");
        return is_file($manifestPath)
            ? (json_decode((string)file_get_contents($manifestPath), true) ?: ['chapters' => [], 'total_chars' => 0])
            : ['chapters' => [], 'total_chars' => 0];
    }

    public static function chapter(int $bookId, int $chapterIndex): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);

        $file = Bootstrap::storagePath("books/{$book['uuid']}/chapters/{$chapterIndex}.html");
        if (!is_file($file)) {
            Http::error('Kapitel nicht gefunden.', 404);
        }

        Http::json([
            'chapter_index' => $chapterIndex,
            'html' => (string)file_get_contents($file),
        ]);
    }

    public static function sharedChapter(string $token, int $chapterIndex): never
    {
        $book = BookController::findByShareToken($token);

        $file = Bootstrap::storagePath("books/{$book['uuid']}/chapters/{$chapterIndex}.html");
        if (!is_file($file)) {
            Http::error('Kapitel nicht gefunden.', 404);
        }

        $html = (string)file_get_contents($file);
        $bookId = (int)$book['id'];
        $privatePrefix = Bootstrap::$basePath . "/api/books/{$bookId}/asset/";
        $publicPrefix = Bootstrap::$basePath . "/api/share/{$token}/asset/";
        $html = str_replace($privatePrefix, $publicPrefix, $html);

        Http::json([
            'chapter_index' => $chapterIndex,
            'html' => $html,
        ]);
    }

    public static function asset(int $bookId, string $assetName): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        self::streamBookAsset($book, $assetName);
    }

    public static function sharedAsset(string $token, string $assetName): never
    {
        $book = BookController::findByShareToken($token);
        self::streamBookAsset($book, $assetName);
    }

    private static function streamBookAsset(array $book, string $assetName): never
    {
        $safe = basename($assetName);
        if ($safe === '' || str_contains($safe, '..')) {
            Http::error('Ungültiger Asset-Pfad.', 400);
        }

        $path = Bootstrap::storagePath("books/{$book['uuid']}/assets/{$safe}");
        if (!is_file($path)) {
            Http::error('Bild nicht gefunden.', 404);
        }

        $ext = pathinfo($path, PATHINFO_EXTENSION);
        Http::streamFile($path, ImageService::mimeForExtension($ext), null, true, 86400);
    }

    public static function saveProgress(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $body = Http::jsonBody();
        $chapterIndex = max(0, (int)($body['chapter_index'] ?? 0));
        $charOffset = max(0, (int)($body['char_offset'] ?? 0));
        $pdfPage = max(1, (int)($body['pdf_page'] ?? 1));
        $progress = max(0.0, min(1.0, (float)($body['progress'] ?? 0.0)));
        $now = Bootstrap::now();

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT status, started_at FROM user_book_state WHERE user_id = ? AND book_id = ?');
        $stmt->execute([$user['id'], $bookId]);
        $existing = $stmt->fetch();

        $status = $existing ? (string)$existing['status'] : 'reading';
        if ($status === 'unread' && $progress > 0.005) {
            $status = 'reading';
        }
        if ($progress >= 0.985) {
            $status = 'finished';
        }

        if ($existing) {
            $pdo->prepare(
                'UPDATE user_book_state
                 SET status = ?, chapter_index = ?, char_offset = ?, pdf_page = ?, progress = ?,
                     last_read_at = ?, started_at = COALESCE(started_at, ?), updated_at = ?
                 WHERE user_id = ? AND book_id = ?'
            )->execute([$status, $chapterIndex, $charOffset, $pdfPage, $progress, $now, $now, $now, $user['id'], $bookId]);
        } else {
            $pdo->prepare(
                'INSERT INTO user_book_state (user_id, book_id, status, chapter_index, char_offset, pdf_page, progress, last_read_at, started_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([$user['id'], $bookId, $status, $chapterIndex, $charOffset, $pdfPage, $progress, $now, $now, $now]);
        }

        Http::json(['ok' => true, 'status' => $status, 'progress' => $progress]);
    }

    public static function listHighlights(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $stmt = Database::pdo()->prepare(
            'SELECT * FROM highlights WHERE user_id = ? AND book_id = ?
             ORDER BY chapter_index ASC, start_offset ASC, created_at ASC'
        );
        $stmt->execute([$user['id'], $bookId]);
        $rows = $stmt->fetchAll();
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['chapter_index'] = (int)$r['chapter_index'];
            $r['start_offset'] = (int)$r['start_offset'];
            $r['end_offset'] = (int)$r['end_offset'];
        }
        Http::json(['highlights' => $rows]);
    }

    public static function createHighlight(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $body = Http::jsonBody();
        $chapterIndex = max(0, (int)($body['chapter_index'] ?? 0));
        $startOffset = max(0, (int)($body['start_offset'] ?? 0));
        $endOffset = max($startOffset, (int)($body['end_offset'] ?? $startOffset));
        $quote = trim((string)($body['quote_exact'] ?? ''));
        $prefix = mb_substr((string)($body['quote_prefix'] ?? ''), -48);
        $suffix = mb_substr((string)($body['quote_suffix'] ?? ''), 0, 48);
        $color = in_array($body['color'] ?? '', ['sand', 'sage', 'rose', 'mist'], true) ? (string)$body['color'] : 'sand';
        $note = mb_substr(trim((string)($body['note'] ?? '')), 0, 4000);

        if ($quote === '') {
            Http::error('Kein markierter Text angegeben.', 422);
        }

        $now = Bootstrap::now();
        $uuid = Bootstrap::uuid();
        $pdo = Database::pdo();
        $pdo->prepare(
            'INSERT INTO highlights (uuid, user_id, book_id, chapter_index, start_offset, end_offset, quote_exact, quote_prefix, quote_suffix, color, note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([$uuid, $user['id'], $bookId, $chapterIndex, $startOffset, $endOffset, $quote, $prefix, $suffix, $color, $note, $now, $now]);

        $id = (int)$pdo->lastInsertId();
        $stmt = $pdo->prepare('SELECT * FROM highlights WHERE id = ?');
        $stmt->execute([$id]);
        $hl = $stmt->fetch();
        $hl['id'] = (int)$hl['id'];
        $hl['chapter_index'] = (int)$hl['chapter_index'];
        $hl['start_offset'] = (int)$hl['start_offset'];
        $hl['end_offset'] = (int)$hl['end_offset'];

        Http::json(['ok' => true, 'highlight' => $hl], 201);
    }

    public static function updateHighlight(int $hlId): never
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT * FROM highlights WHERE id = ? AND user_id = ?');
        $stmt->execute([$hlId, $user['id']]);
        if (!$stmt->fetch()) {
            Http::error('Markierung nicht gefunden.', 404);
        }

        $body = Http::jsonBody();
        $updates = [];
        $params = [];
        if (isset($body['color']) && in_array($body['color'], ['sand', 'sage', 'rose', 'mist'], true)) {
            $updates[] = 'color = ?';
            $params[] = $body['color'];
        }
        if (array_key_exists('note', $body)) {
            $updates[] = 'note = ?';
            $params[] = mb_substr(trim((string)$body['note']), 0, 4000);
        }
        if ($updates !== []) {
            $updates[] = 'updated_at = ?';
            $params[] = Bootstrap::now();
            $params[] = $hlId;
            $pdo->prepare('UPDATE highlights SET ' . implode(', ', $updates) . ' WHERE id = ?')->execute($params);
        }

        Http::json(['ok' => true]);
    }

    public static function deleteHighlight(int $hlId): never
    {
        $user = Auth::requireUser();
        Database::pdo()->prepare('DELETE FROM highlights WHERE id = ? AND user_id = ?')
            ->execute([$hlId, $user['id']]);
        Http::json(['ok' => true]);
    }

    public static function exportHighlights(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);

        $manifestPath = Bootstrap::storagePath("books/{$book['uuid']}/manifest.json");
        $manifest = is_file($manifestPath) ? (json_decode((string)file_get_contents($manifestPath), true) ?: []) : [];
        $chapterTitles = [];
        foreach (($manifest['chapters'] ?? []) as $ch) {
            $chapterTitles[(int)$ch['index']] = (string)$ch['title'];
        }

        $stmt = Database::pdo()->prepare(
            'SELECT * FROM highlights WHERE user_id = ? AND book_id = ? ORDER BY chapter_index ASC, start_offset ASC'
        );
        $stmt->execute([$user['id'], $bookId]);
        $highlights = $stmt->fetchAll();

        $md = '# ' . $book['title'] . "\n";
        if (!empty($book['author'])) {
            $md .= '*' . $book['author'] . "*\n";
        }
        $md .= "\nExportierte Markierungen & Notizen (" . date('d.m.Y') . ")\n\n---\n\n";

        $lastCh = -1;
        foreach ($highlights as $hl) {
            $cIdx = (int)$hl['chapter_index'];
            if ($cIdx !== $lastCh) {
                $md .= '## ' . ($chapterTitles[$cIdx] ?? ('Kapitel ' . ($cIdx + 1))) . "\n\n";
                $lastCh = $cIdx;
            }
            $quoteLines = explode("\n", trim((string)$hl['quote_exact']));
            foreach ($quoteLines as $ql) {
                $md .= '> ' . $ql . "\n";
            }
            $md .= "\n";
            if (trim((string)$hl['note']) !== '') {
                $md .= '**Notiz:** ' . trim((string)$hl['note']) . "\n\n";
            }
        }

        $safeName = preg_replace('/[^\w\-. ÄÖÜäöüß]/u', '_', (string)$book['title']) ?: 'markierungen';
        header('Content-Type: text/markdown; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $safeName . ' - Markierungen.md"');
        echo $md;
        exit;
    }

    public static function search(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        self::searchInBook($book);
    }

    public static function sharedSearch(string $token): never
    {
        $book = BookController::findByShareToken($token);
        self::searchInBook($book);
    }

    private static function searchInBook(array $book): never
    {
        $q = trim((string)($_GET['q'] ?? ''));
        if (mb_strlen($q) < 2) {
            Http::json(['results' => []]);
        }

        $manifestPath = Bootstrap::storagePath("books/{$book['uuid']}/manifest.json");
        $manifest = is_file($manifestPath) ? (json_decode((string)file_get_contents($manifestPath), true) ?: []) : [];
        $chapters = $manifest['chapters'] ?? [];

        $results = [];
        $qLower = mb_strtolower($q);
        $qLen = mb_strlen($q);

        foreach ($chapters as $ch) {
            $cIdx = (int)$ch['index'];
            $file = Bootstrap::storagePath("books/{$book['uuid']}/chapters/{$cIdx}.html");
            if (!is_file($file)) {
                continue;
            }
            $plain = HtmlSanitizer::extractPlainText((string)file_get_contents($file));
            $plainLower = mb_strtolower($plain);

            $offset = 0;
            $chapterOccurrence = 0;
            while (($pos = mb_strpos($plainLower, $qLower, $offset)) !== false) {
                $startCtx = max(0, $pos - 55);
                $snippet = mb_substr($plain, $startCtx, $qLen + 110);
                if ($startCtx > 0) {
                    $snippet = '…' . $snippet;
                }
                if ($startCtx + $qLen + 110 < mb_strlen($plain)) {
                    $snippet .= '…';
                }

                $prefixStart = max(0, $pos - 40);
                $prefix = mb_substr($plain, $prefixStart, $pos - $prefixStart);
                $suffix = mb_substr($plain, $pos + $qLen, 40);

                $results[] = [
                    'chapter_index' => $cIdx,
                    'chapter_title' => (string)$ch['title'],
                    'offset' => $pos,
                    'occurrence' => $chapterOccurrence,
                    'prefix' => $prefix,
                    'suffix' => $suffix,
                    'snippet' => $snippet,
                    'match' => mb_substr($plain, $pos, $qLen),
                ];

                $chapterOccurrence++;
                $offset = $pos + $qLen;
                if (count($results) >= 60) {
                    break 2;
                }
            }
        }

        Http::json(['results' => $results]);
    }
}
