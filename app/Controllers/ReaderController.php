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
        $resetMax = !empty($body['reset_max']);
        $hasAudioTime = array_key_exists('audio_time_sec', $body) && is_numeric($body['audio_time_sec']);
        $audioTimeSec = $hasAudioTime ? max(0.0, (float)$body['audio_time_sec']) : null;
        $lastMode = isset($body['last_mode']) && in_array($body['last_mode'], ['read', 'listen'], true)
            ? (string)$body['last_mode']
            : null;
        $now = Bootstrap::now();

        $pdo = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT status, started_at, max_chapter_index, max_char_offset, max_pdf_page, max_progress, audio_time_sec, last_mode
             FROM user_book_state WHERE user_id = ? AND book_id = ?'
        );
        $stmt->execute([$user['id'], $bookId]);
        $existing = $stmt->fetch();

        $effectiveAudioTime = $audioTimeSec !== null
            ? $audioTimeSec
            : ($existing ? (float)($existing['audio_time_sec'] ?? 0.0) : 0.0);
        $effectiveLastMode = $lastMode !== null
            ? $lastMode
            : ($existing ? (string)($existing['last_mode'] ?? 'read') : 'read');

        $maxChapterIndex = $chapterIndex;
        $maxCharOffset = $charOffset;
        $maxPdfPage = $pdfPage;
        $maxProgress = $progress;

        if ($existing && !$resetMax) {
            $prevMaxCh = (int)($existing['max_chapter_index'] ?? 0);
            $prevMaxOff = (int)($existing['max_char_offset'] ?? 0);
            $prevMaxPdf = max(1, (int)($existing['max_pdf_page'] ?? 1));
            $prevMaxProg = (float)($existing['max_progress'] ?? 0.0);

            $isFurtherText = ($chapterIndex > $prevMaxCh)
                || ($chapterIndex === $prevMaxCh && $charOffset > $prevMaxOff)
                || ($progress > $prevMaxProg + 0.0005);

            if ($isFurtherText) {
                $maxChapterIndex = $chapterIndex;
                $maxCharOffset = $charOffset;
                $maxProgress = max($progress, $prevMaxProg);
            } else {
                $maxChapterIndex = $prevMaxCh;
                $maxCharOffset = $prevMaxOff;
                $maxProgress = $prevMaxProg;
            }
            $maxPdfPage = max($pdfPage, $prevMaxPdf);
        }

        $status = $existing ? (string)$existing['status'] : 'reading';
        if ($status === 'unread' && max($progress, $maxProgress) > 0.005) {
            $status = 'reading';
        }
        if (max($progress, $maxProgress) >= 0.985) {
            $status = 'finished';
        }

        if ($existing) {
            $pdo->prepare(
                'UPDATE user_book_state
                 SET status = ?, chapter_index = ?, char_offset = ?, pdf_page = ?, progress = ?,
                     max_chapter_index = ?, max_char_offset = ?, max_pdf_page = ?, max_progress = ?,
                     audio_time_sec = ?, last_mode = ?,
                     last_read_at = ?, started_at = COALESCE(started_at, ?), updated_at = ?
                 WHERE user_id = ? AND book_id = ?'
            )->execute([
                $status, $chapterIndex, $charOffset, $pdfPage, $progress,
                $maxChapterIndex, $maxCharOffset, $maxPdfPage, $maxProgress,
                $effectiveAudioTime, $effectiveLastMode,
                $now, $now, $now, $user['id'], $bookId
            ]);
        } else {
            $pdo->prepare(
                'INSERT INTO user_book_state (
                     user_id, book_id, status, chapter_index, char_offset, pdf_page, progress,
                     max_chapter_index, max_char_offset, max_pdf_page, max_progress,
                     audio_time_sec, last_mode,
                     last_read_at, started_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([
                $user['id'], $bookId, $status, $chapterIndex, $charOffset, $pdfPage, $progress,
                $maxChapterIndex, $maxCharOffset, $maxPdfPage, $maxProgress,
                $effectiveAudioTime, $effectiveLastMode,
                $now, $now, $now
            ]);
        }

        Http::json([
            'ok' => true,
            'status' => $status,
            'progress' => $progress,
            'max_chapter_index' => $maxChapterIndex,
            'max_char_offset' => $maxCharOffset,
            'max_pdf_page' => $maxPdfPage,
            'max_progress' => $maxProgress,
            'audio_time_sec' => $effectiveAudioTime,
            'last_mode' => $effectiveLastMode,
        ]);
    }

    public static function listHighlights(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);

        $isSharedBook = ($book['visibility'] ?? 'private') !== 'private';
        if ($isSharedBook) {
            $stmt = Database::pdo()->prepare(
                'SELECT h.*, u.display_name AS author_name
                 FROM highlights h
                 JOIN users u ON u.id = h.user_id
                 WHERE h.book_id = ?
                 ORDER BY h.chapter_index ASC, h.start_offset ASC, h.created_at ASC'
            );
            $stmt->execute([$bookId]);
        } else {
            $stmt = Database::pdo()->prepare(
                'SELECT h.*, u.display_name AS author_name
                 FROM highlights h
                 JOIN users u ON u.id = h.user_id
                 WHERE h.user_id = ? AND h.book_id = ?
                 ORDER BY h.chapter_index ASC, h.start_offset ASC, h.created_at ASC'
            );
            $stmt->execute([$user['id'], $bookId]);
        }

        $rows = $stmt->fetchAll();
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['user_id'] = (int)$r['user_id'];
            $r['book_id'] = (int)$r['book_id'];
            $r['chapter_index'] = (int)$r['chapter_index'];
            $r['start_offset'] = (int)$r['start_offset'];
            $r['end_offset'] = (int)$r['end_offset'];
            $r['is_own'] = ((int)$r['user_id'] === (int)$user['id']);
            $r['author_name'] = (string)($r['author_name'] ?? '');
        }
        unset($r);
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

        // Optionale spoilerfreie Begrenzung (nur Stellen vor max_chapter / max_offset)
        $maxChapter = isset($_GET['max_chapter']) && $_GET['max_chapter'] !== '' ? (int)$_GET['max_chapter'] : null;
        $maxOffset = isset($_GET['max_offset']) && $_GET['max_offset'] !== '' ? (int)$_GET['max_offset'] : null;

        $manifestPath = Bootstrap::storagePath("books/{$book['uuid']}/manifest.json");
        $manifest = is_file($manifestPath) ? (json_decode((string)file_get_contents($manifestPath), true) ?: []) : [];
        $chapters = $manifest['chapters'] ?? [];

        $results = [];
        $qLower = mb_strtolower($q);
        $qLen = mb_strlen($q);

        foreach ($chapters as $ch) {
            $cIdx = (int)$ch['index'];
            if ($maxChapter !== null && $cIdx > $maxChapter) {
                break;
            }
            $file = Bootstrap::storagePath("books/{$book['uuid']}/chapters/{$cIdx}.html");
            if (!is_file($file)) {
                continue;
            }
            $plain = HtmlSanitizer::extractPlainText((string)file_get_contents($file));
            $plainLower = mb_strtolower($plain);

            $offset = 0;
            $chapterOccurrence = 0;
            while (($pos = mb_strpos($plainLower, $qLower, $offset)) !== false) {
                if ($maxChapter !== null && $cIdx === $maxChapter && $maxOffset !== null && $pos >= $maxOffset) {
                    break;
                }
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

    /* ---------- Seiden-Lesezeichen (Bookmarks) ---------- */

    public static function listBookmarks(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $stmt = Database::pdo()->prepare(
            'SELECT * FROM bookmarks WHERE user_id = ? AND book_id = ?
             ORDER BY chapter_index ASC, char_offset ASC, created_at ASC'
        );
        $stmt->execute([$user['id'], $bookId]);
        $rows = $stmt->fetchAll();
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['book_id'] = (int)$r['book_id'];
            $r['chapter_index'] = (int)$r['chapter_index'];
            $r['char_offset'] = (int)$r['char_offset'];
        }
        Http::json(['bookmarks' => $rows]);
    }

    public static function createBookmark(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $body = Http::jsonBody();
        $chapterIndex = max(0, (int)($body['chapter_index'] ?? 0));
        $charOffset = max(0, (int)($body['char_offset'] ?? 0));
        $label = mb_substr(trim((string)($body['label'] ?? '')), 0, 160);
        $excerpt = mb_substr(trim((string)($body['excerpt'] ?? '')), 0, 260);
        $now = Bootstrap::now();

        $pdo = Database::pdo();
        $pdo->prepare(
            'INSERT INTO bookmarks (user_id, book_id, chapter_index, char_offset, label, excerpt, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)'
        )->execute([$user['id'], $bookId, $chapterIndex, $charOffset, $label, $excerpt, $now]);

        $id = (int)$pdo->lastInsertId();
        $stmt = $pdo->prepare('SELECT * FROM bookmarks WHERE id = ?');
        $stmt->execute([$id]);
        $bm = $stmt->fetch();
        $bm['id'] = (int)$bm['id'];
        $bm['book_id'] = (int)$bm['book_id'];
        $bm['chapter_index'] = (int)$bm['chapter_index'];
        $bm['char_offset'] = (int)$bm['char_offset'];

        Http::json(['ok' => true, 'bookmark' => $bm], 201);
    }

    public static function deleteBookmark(int $bmId): never
    {
        $user = Auth::requireUser();
        Database::pdo()->prepare('DELETE FROM bookmarks WHERE id = ? AND user_id = ?')
            ->execute([$bmId, $user['id']]);
        Http::json(['ok' => true]);
    }

    /* ---------- Lese-Sitzungen & Persönliches WPM ---------- */

    public static function recordSession(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $body = Http::jsonBody();
        $mode = isset($body['mode']) && in_array($body['mode'], ['read', 'listen'], true)
            ? (string)$body['mode']
            : 'read';
        $durationSec = max(10, min(14400, (int)($body['duration_sec'] ?? 0)));
        $wordsRead = max(0, min(200000, (int)($body['words_read'] ?? 0)));
        $wpm = ($mode === 'read' && $durationSec >= 20 && $wordsRead >= 20)
            ? (int)round($wordsRead / ($durationSec / 60))
            : 0;
        if ($wpm > 800) {
            $wpm = 0; // Ausreißer durch schnelles Durchblättern ignorieren
        }

        $now = Bootstrap::now();
        $startedAt = trim((string)($body['started_at'] ?? ''));
        if ($startedAt === '') {
            $startedAt = date('Y-m-d H:i:s', time() - $durationSec);
        }
        $dateKey = substr($now, 0, 10);

        $pdo = Database::pdo();
        $pdo->prepare(
            'INSERT INTO reading_sessions (user_id, book_id, date_key, duration_sec, words_read, wpm, mode, started_at, ended_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([$user['id'], $bookId, $dateKey, $durationSec, $wordsRead, $wpm, $mode, $startedAt, $now]);

        // Medianes persönliches WPM aktualisieren (nur aus echten Lese-Sitzungen, nicht Hörbuch)
        $wStmt = $pdo->prepare(
            "SELECT wpm FROM reading_sessions
             WHERE user_id = ? AND mode = 'read' AND wpm BETWEEN 60 AND 650 AND duration_sec >= 25
             ORDER BY id DESC LIMIT 40"
        );
        $wStmt->execute([$user['id']]);
        $wpms = array_map('intval', $wStmt->fetchAll(\PDO::FETCH_COLUMN));
        $medianWpm = (int)($user['preferences']['personal_wpm'] ?? 230);
        if (count($wpms) > 0) {
            sort($wpms);
            $mid = intdiv(count($wpms), 2);
            $medianWpm = (count($wpms) % 2 === 1)
                ? $wpms[$mid]
                : (int)round(($wpms[$mid - 1] + $wpms[$mid]) / 2);
        }

        Http::json([
            'ok' => true,
            'personal_wpm' => $medianWpm,
        ], 201);
    }

    /* ---------- Persönlicher Abschlussgedanke (Buch-Ausklang) ---------- */

    public static function saveReflection(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $body = Http::jsonBody();
        $reflection = mb_substr(trim((string)($body['reflection'] ?? '')), 0, 4000);
        $now = Bootstrap::now();

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT 1 FROM user_book_state WHERE user_id = ? AND book_id = ?');
        $stmt->execute([$user['id'], $bookId]);
        if ($stmt->fetchColumn()) {
            $pdo->prepare(
                'UPDATE user_book_state SET reflection = ?, finished_at = COALESCE(finished_at, ?), updated_at = ?
                 WHERE user_id = ? AND book_id = ?'
            )->execute([$reflection, $now, $now, $user['id'], $bookId]);
        } else {
            $pdo->prepare(
                'INSERT INTO user_book_state (user_id, book_id, status, reflection, finished_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?)'
            )->execute([$user['id'], $bookId, 'finished', $reflection, $now, $now]);
        }

        Http::json(['ok' => true, 'reflection' => $reflection]);
    }

    /* ---------- On-Demand Wörterbuch / Kurzdefinition (Wiktionary / Wikipedia) ---------- */

    public static function lookupWord(): never
    {
        Auth::requireUser();
        $word = trim((string)($_GET['word'] ?? ''));
        $lang = preg_replace('/[^a-z]/', '', strtolower((string)($_GET['lang'] ?? 'de'))) ?: 'de';
        if (strlen($lang) > 2) {
            $lang = substr($lang, 0, 2);
        }
        if ($word === '' || mb_strlen($word) > 80) {
            Http::error('Bitte ein gültiges Wort angeben.', 422);
        }

        $encoded = rawurlencode($word);
        $ctx = stream_context_create([
            'http' => [
                'method' => 'GET',
                'timeout' => 5,
                'header' => "User-Agent: BooklyReader/1.1 (Private Reading Room)\r\nAccept: application/json\r\n",
                'ignore_errors' => true,
            ],
        ]);

        // 1. Wikipedia REST Summary (liefert gestochen scharfe Kurzdefinitionen & Begriffe)
        $wikiUrl = "https://{$lang}.wikipedia.org/api/rest_v1/page/summary/{$encoded}";
        $raw = @file_get_contents($wikiUrl, false, $ctx);
        if (is_string($raw) && $raw !== '') {
            $data = json_decode($raw, true);
            if (is_array($data) && !empty($data['extract']) && ($data['type'] ?? '') !== 'https://mediawiki.org/wiki/HyperSwitch/errors/not_found') {
                Http::json([
                    'found' => true,
                    'word' => (string)($data['title'] ?? $word),
                    'summary' => mb_substr(trim((string)$data['extract']), 0, 520),
                    'source' => strtoupper($lang) . ' Wikipedia',
                    'url' => (string)($data['content_urls']['desktop']['page'] ?? ''),
                ]);
            }
        }

        // 2. Fallback: Wiktionary Action API (Plaintext-Auszug)
        $wiktUrl = "https://{$lang}.wiktionary.org/w/api.php?" . http_build_query([
            'action' => 'query',
            'titles' => $word,
            'prop' => 'extracts',
            'exintro' => '1',
            'explaintext' => '1',
            'format' => 'json',
        ]);
        $rawW = @file_get_contents($wiktUrl, false, $ctx);
        if (is_string($rawW) && $rawW !== '') {
            $dataW = json_decode($rawW, true);
            $pages = $dataW['query']['pages'] ?? [];
            if (is_array($pages)) {
                foreach ($pages as $pid => $page) {
                    if ((int)$pid > 0 && !empty($page['extract'])) {
                        Http::json([
                            'found' => true,
                            'word' => (string)($page['title'] ?? $word),
                            'summary' => mb_substr(trim((string)$page['extract']), 0, 520),
                            'source' => strtoupper($lang) . ' Wiktionary',
                            'url' => "https://{$lang}.wiktionary.org/wiki/{$encoded}",
                        ]);
                    }
                }
            }
        }

        Http::json([
            'found' => false,
            'word' => $word,
            'summary' => 'Kein Eintrag gefunden.',
            'source' => '',
            'url' => '',
        ]);
    }
}
