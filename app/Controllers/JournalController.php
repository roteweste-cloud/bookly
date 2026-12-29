<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Services\HtmlSanitizer;

final class JournalController
{
    /**
     * GET /api/journal
     * Ruhiges Lese-Tagebuch: 120-Tage-Mosaik, heutige Leseminuten, medianes WPM, letzte Sitzungen.
     */
    public static function overview(): never
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $uid = (int)$user['id'];

        $today = date('Y-m-d');
        $since = date('Y-m-d', strtotime('-119 days'));

        // Tages-Aggregation der letzten 120 Tage
        $stmt = $pdo->prepare(
            'SELECT date_key, SUM(duration_sec) AS sec, SUM(words_read) AS words, COUNT(*) AS sessions
             FROM reading_sessions
             WHERE user_id = ? AND date_key >= ?
             GROUP BY date_key
             ORDER BY date_key ASC'
        );
        $stmt->execute([$uid, $since]);
        $days = [];
        $todaySec = 0;
        $totalSec120 = 0;
        foreach ($stmt->fetchAll() as $r) {
            $sec = (int)$r['sec'];
            $dk = (string)$r['date_key'];
            $days[$dk] = [
                'date' => $dk,
                'minutes' => (int)round($sec / 60),
                'seconds' => $sec,
                'words' => (int)$r['words'],
                'sessions' => (int)$r['sessions'],
            ];
            $totalSec120 += $sec;
            if ($dk === $today) {
                $todaySec = $sec;
            }
        }

        // Gesamtwerte über alle Zeiten
        $totStmt = $pdo->prepare(
            'SELECT COALESCE(SUM(duration_sec), 0) AS total_sec,
                    COALESCE(SUM(words_read), 0) AS total_words,
                    COUNT(*) AS total_sessions
             FROM reading_sessions WHERE user_id = ?'
        );
        $totStmt->execute([$uid]);
        $totals = $totStmt->fetch() ?: ['total_sec' => 0, 'total_words' => 0, 'total_sessions' => 0];

        // Beendete & aktive Bücher
        $bStmt = $pdo->prepare(
            "SELECT
                SUM(CASE WHEN status = 'finished' THEN 1 ELSE 0 END) AS finished_books,
                SUM(CASE WHEN status = 'reading' THEN 1 ELSE 0 END) AS reading_books
             FROM user_book_state WHERE user_id = ?"
        );
        $bStmt->execute([$uid]);
        $bookStats = $bStmt->fetch() ?: ['finished_books' => 0, 'reading_books' => 0];

        // Medianes persönliches WPM aus realistischen Lese-Sitzungen (60..650 WPM, ohne Hörbuch)
        $wpmStmt = $pdo->prepare(
            "SELECT wpm FROM reading_sessions
             WHERE user_id = ? AND mode = 'read' AND wpm BETWEEN 60 AND 650 AND duration_sec >= 25
             ORDER BY id DESC LIMIT 40"
        );
        $wpmStmt->execute([$uid]);
        $wpms = array_map('intval', $wpmStmt->fetchAll(\PDO::FETCH_COLUMN));
        $medianWpm = 230;
        if (count($wpms) > 0) {
            sort($wpms);
            $mid = intdiv(count($wpms), 2);
            $medianWpm = (count($wpms) % 2 === 1)
                ? $wpms[$mid]
                : (int)round(($wpms[$mid - 1] + $wpms[$mid]) / 2);
        } elseif (!empty($user['preferences']['personal_wpm'])) {
            $medianWpm = max(80, min(600, (int)$user['preferences']['personal_wpm']));
        }

        // Letzte 20 Lese- & Hör-Sitzungen mit Buchinfos
        $recStmt = $pdo->prepare(
            'SELECT rs.id, rs.book_id, rs.date_key, rs.duration_sec, rs.words_read, rs.wpm, rs.mode, rs.started_at, rs.ended_at,
                    b.title AS book_title, b.author AS book_author
             FROM reading_sessions rs
             JOIN books b ON b.id = rs.book_id
             WHERE rs.user_id = ?
             ORDER BY rs.ended_at DESC
             LIMIT 20'
        );
        $recStmt->execute([$uid]);
        $recent = [];
        foreach ($recStmt->fetchAll() as $row) {
            $recent[] = [
                'id' => (int)$row['id'],
                'book_id' => (int)$row['book_id'],
                'book_title' => (string)$row['book_title'],
                'book_author' => (string)$row['book_author'],
                'date_key' => (string)$row['date_key'],
                'duration_sec' => (int)$row['duration_sec'],
                'words_read' => (int)$row['words_read'],
                'wpm' => (int)$row['wpm'],
                'mode' => (string)($row['mode'] ?? 'read'),
                'started_at' => (string)$row['started_at'],
                'ended_at' => (string)$row['ended_at'],
            ];
        }

        $dailyGoalMin = max(5, min(240, (int)($user['preferences']['daily_goal_min'] ?? 15)));

        Http::json([
            'today' => $today,
            'today_minutes' => (int)round($todaySec / 60),
            'today_seconds' => $todaySec,
            'daily_goal_min' => $dailyGoalMin,
            'personal_wpm' => $medianWpm,
            'total_minutes' => (int)round(((int)$totals['total_sec']) / 60),
            'total_words' => (int)$totals['total_words'],
            'total_sessions' => (int)$totals['total_sessions'],
            'minutes_120d' => (int)round($totalSec120 / 60),
            'active_days_120d' => count($days),
            'finished_books' => (int)($bookStats['finished_books'] ?? 0),
            'reading_books' => (int)($bookStats['reading_books'] ?? 0),
            'days' => array_values($days),
            'recent_sessions' => $recent,
        ]);
    }

    /**
     * GET /api/highlights/all
     * Commonplace Book: Alle Markierungen & Notizen des Nutzers über alle Bücher hinweg.
     */
    public static function allHighlights(): never
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $uid = (int)$user['id'];

        $stmt = $pdo->prepare(
            'SELECT h.*, b.title AS book_title, b.author AS book_author, b.uuid AS book_uuid, b.updated_at AS book_updated_at
             FROM highlights h
             JOIN books b ON b.id = h.book_id
             WHERE h.user_id = ?
             ORDER BY h.created_at DESC'
        );
        $stmt->execute([$uid]);
        $rows = $stmt->fetchAll();

        $manifestCache = [];
        $items = [];
        foreach ($rows as $r) {
            $bUuid = (string)$r['book_uuid'];
            if (!isset($manifestCache[$bUuid])) {
                $mPath = Bootstrap::storagePath("books/{$bUuid}/manifest.json");
                $m = is_file($mPath) ? (json_decode((string)file_get_contents($mPath), true) ?: []) : [];
                $titles = [];
                foreach (($m['chapters'] ?? []) as $ch) {
                    $titles[(int)$ch['index']] = (string)$ch['title'];
                }
                $manifestCache[$bUuid] = $titles;
            }
            $chIdx = (int)$r['chapter_index'];
            $items[] = [
                'id' => (int)$r['id'],
                'book_id' => (int)$r['book_id'],
                'book_title' => (string)$r['book_title'],
                'book_author' => (string)$r['book_author'],
                'cover_url' => Bootstrap::$basePath . '/api/books/' . (int)$r['book_id'] . '/cover?v=' . rawurlencode((string)$r['book_updated_at']),
                'chapter_index' => $chIdx,
                'chapter_title' => $manifestCache[$bUuid][$chIdx] ?? ('Kapitel ' . ($chIdx + 1)),
                'start_offset' => (int)$r['start_offset'],
                'end_offset' => (int)$r['end_offset'],
                'quote_exact' => (string)$r['quote_exact'],
                'color' => (string)$r['color'],
                'note' => (string)$r['note'],
                'created_at' => (string)$r['created_at'],
            ];
        }

        // Frischer Zufalls-Funke bei jedem Laden der Bibliothek
        $spark = null;
        if (count($items) > 0) {
            $spark = $items[random_int(0, count($items) - 1)];
            $spark['kind'] = 'highlight';
        }

        Http::json([
            'highlights' => $items,
            'spark' => $spark,
        ]);
    }

    /**
     * GET /api/spark?mode=highlights|teaser|mixed&exclude=...
     * Liefert bei jedem Aufruf einen frischen Funken: entweder aus eigenen Markierungen
     * oder als spoilerarmen Ausblick aus dem kommenden Kapitel eines aktuell gelesenen Buches.
     */
    public static function spark(): never
    {
        $user = Auth::requireUser();
        $mode = (string)($_GET['mode'] ?? ($user['preferences']['spark_mode'] ?? 'mixed'));
        if (!in_array($mode, ['highlights', 'teaser', 'mixed'], true)) {
            $mode = 'mixed';
        }
        $exclude = trim((string)($_GET['exclude'] ?? ''));

        $highlightSpark = null;
        $teaserSpark = null;

        if ($mode === 'highlights') {
            $highlightSpark = self::pickRandomHighlightSpark((int)$user['id'], $exclude);
            $chosen = $highlightSpark ?? self::pickUpcomingChapterTeaser((int)$user['id'], $exclude);
        } elseif ($mode === 'teaser') {
            $teaserSpark = self::pickUpcomingChapterTeaser((int)$user['id'], $exclude);
            $chosen = $teaserSpark ?? self::pickRandomHighlightSpark((int)$user['id'], $exclude);
        } else {
            // Mixed: zufällig zwischen Ausblick und eigenem Zitat wechseln
            $preferTeaser = random_int(0, 1) === 1;
            if ($preferTeaser) {
                $teaserSpark = self::pickUpcomingChapterTeaser((int)$user['id'], $exclude);
                $chosen = $teaserSpark ?? self::pickRandomHighlightSpark((int)$user['id'], $exclude);
            } else {
                $highlightSpark = self::pickRandomHighlightSpark((int)$user['id'], $exclude);
                $chosen = $highlightSpark ?? self::pickUpcomingChapterTeaser((int)$user['id'], $exclude);
            }
        }

        Http::json([
            'mode' => $mode,
            'spark' => $chosen,
        ]);
    }

    private static function pickRandomHighlightSpark(int $uid, string $exclude = ''): ?array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT h.*, b.title AS book_title, b.author AS book_author, b.uuid AS book_uuid
             FROM highlights h
             JOIN books b ON b.id = h.book_id
             WHERE h.user_id = ?
             ORDER BY h.created_at DESC
             LIMIT 200'
        );
        $stmt->execute([$uid]);
        $rows = $stmt->fetchAll();
        if ($rows === []) {
            return null;
        }

        $candidates = $rows;
        if ($exclude !== '' && count($rows) > 1) {
            $filtered = array_values(array_filter(
                $rows,
                static fn(array $r): bool => ('hl_' . (int)$r['id']) !== $exclude && (string)$r['id'] !== $exclude
            ));
            if ($filtered !== []) {
                $candidates = $filtered;
            }
        }

        $r = $candidates[random_int(0, count($candidates) - 1)];
        $chIdx = (int)$r['chapter_index'];
        $chTitle = 'Kapitel ' . ($chIdx + 1);
        $mPath = Bootstrap::storagePath("books/{$r['book_uuid']}/manifest.json");
        if (is_file($mPath)) {
            $m = json_decode((string)file_get_contents($mPath), true) ?: [];
            foreach (($m['chapters'] ?? []) as $ch) {
                if ((int)($ch['index'] ?? -1) === $chIdx) {
                    $chTitle = (string)($ch['title'] ?? $chTitle);
                    break;
                }
            }
        }

        return [
            'kind' => 'highlight',
            'spark_key' => 'hl_' . (int)$r['id'],
            'id' => (int)$r['id'],
            'book_id' => (int)$r['book_id'],
            'book_title' => (string)$r['book_title'],
            'book_author' => (string)$r['book_author'],
            'chapter_index' => $chIdx,
            'chapter_title' => $chTitle,
            'start_offset' => (int)$r['start_offset'],
            'quote_exact' => (string)$r['quote_exact'],
            'note' => (string)$r['note'],
        ];
    }

    /**
     * Zieht ein stimmungsvolles, spoilerarmes Zufallszitat aus dem nächsten Kapitel
     * eines aktuell gelesenen Buches.
     */
    public static function pickUpcomingChapterTeaser(int $uid, string $exclude = ''): ?array
    {
        $pdo = Database::pdo();
        $stmt = $pdo->prepare(
            "SELECT b.id, b.uuid, b.title, b.author, b.chapter_count,
                    s.chapter_index, s.max_chapter_index, s.max_char_offset, s.progress, s.last_read_at
             FROM user_book_state s
             JOIN books b ON b.id = s.book_id
             WHERE s.user_id = ?
               AND b.format NOT IN ('pdf', 'kindle')
               AND b.chapter_count >= 1
               AND (s.status = 'reading' OR (s.progress > 0.005 AND s.progress < 0.96))
             ORDER BY COALESCE(s.last_read_at, s.updated_at) DESC
             LIMIT 6"
        );
        $stmt->execute([$uid]);
        $books = $stmt->fetchAll();

        // Fallback: falls noch kein Buch aktiv gelesen wird, das neueste ungelesene Text-Buch nehmen
        if ($books === []) {
            $accSql = Auth::accessibleBooksSql('b', ':adm', ':u1', ':u2', ':u3');
            $fbStmt = $pdo->prepare(
                "SELECT b.id, b.uuid, b.title, b.author, b.chapter_count,
                        0 AS chapter_index, 0 AS max_chapter_index, 0 AS max_char_offset, 0.0 AS progress, b.created_at AS last_read_at
                 FROM books b
                 WHERE b.format NOT IN ('pdf', 'kindle') AND b.chapter_count >= 1
                   AND {$accSql}
                 ORDER BY b.created_at DESC
                 LIMIT 4"
            );
            $fbStmt->execute([':adm' => 0, ':u1' => $uid, ':u2' => $uid, ':u3' => $uid]);
            $books = $fbStmt->fetchAll();
        }
        if ($books === []) {
            return null;
        }

        // Bevorzugt das zuletzt gelesene Buch (70 %), sonst zufällig eines der aktiven Bücher
        $book = (count($books) > 1 && random_int(1, 10) > 7)
            ? $books[random_int(1, count($books) - 1)]
            : $books[0];

        $uuid = (string)$book['uuid'];
        $mPath = Bootstrap::storagePath("books/{$uuid}/manifest.json");
        if (!is_file($mPath)) {
            return null;
        }
        $manifest = json_decode((string)file_get_contents($mPath), true) ?: [];
        $chapters = $manifest['chapters'] ?? [];
        $chCount = count($chapters);
        if ($chCount === 0) {
            return null;
        }

        $curCh = max((int)($book['max_chapter_index'] ?? 0), (int)($book['chapter_index'] ?? 0));
        $targetCh = $curCh + 1;
        $minOffset = 0;

        if ($targetCh >= $chCount) {
            // Schon im letzten Kapitel: späteren ungelesenen Abschnitt desselben Kapitels wählen
            $targetCh = $chCount - 1;
            $minOffset = (int)($book['max_char_offset'] ?? 0) + 500;
        }

        $htmlFile = Bootstrap::storagePath("books/{$uuid}/chapters/{$targetCh}.html");
        if (!is_file($htmlFile)) {
            return null;
        }
        $plain = HtmlSanitizer::extractPlainText((string)file_get_contents($htmlFile));
        $plainLen = mb_strlen($plain);
        if ($plainLen < 120) {
            // Wenn das nächste Kapitel sehr kurz ist (z. B. Trennseite), eins weiter springen
            if ($targetCh + 1 < $chCount) {
                $targetCh++;
                $htmlFile = Bootstrap::storagePath("books/{$uuid}/chapters/{$targetCh}.html");
                if (is_file($htmlFile)) {
                    $plain = HtmlSanitizer::extractPlainText((string)file_get_contents($htmlFile));
                    $plainLen = mb_strlen($plain);
                }
            }
        }
        if ($plainLen < 80) {
            return null;
        }

        // Nur die ersten ~72 % des kommenden Kapitels nutzen (vermeidet Kapitelende/Climax-Spoiler)
        $sliceStart = min($minOffset, max(0, $plainLen - 400));
        $sliceEnd = (int)max($sliceStart + 250, min($plainLen, round($plainLen * 0.72)));
        $window = mb_substr($plain, $sliceStart, max(120, $sliceEnd - $sliceStart));

        $sentences = preg_split('/(?<=[.!?…»“])\s+/u', trim($window)) ?: [];
        $candidates = [];
        $sCount = count($sentences);
        for ($i = 0; $i < $sCount; $i++) {
            $s = trim($sentences[$i]);
            $len = mb_strlen($s);
            if ($len < 35) {
                continue;
            }
            // Optional nächsten kurzen Satz anhängen, wenn der erste recht kurz ist
            if ($len < 95 && $i + 1 < $sCount) {
                $next = trim($sentences[$i + 1]);
                if (mb_strlen($next) >= 20 && ($len + mb_strlen($next) + 1) <= 220) {
                    $s .= ' ' . $next;
                    $len = mb_strlen($s);
                }
            }
            if ($len >= 65 && $len <= 235) {
                $key = 'ts_' . substr(md5($book['id'] . ':' . $targetCh . ':' . $s), 0, 10);
                if ($key !== $exclude) {
                    $candidates[] = ['text' => $s, 'key' => $key];
                }
            }
        }

        if ($candidates === []) {
            $fallback = trim(mb_substr($window, 0, 180));
            if ($fallback === '') {
                return null;
            }
            $candidates[] = [
                'text' => $fallback . '…',
                'key' => 'ts_' . substr(md5($book['id'] . ':' . $targetCh . ':' . $fallback), 0, 10),
            ];
        }

        $pick = $candidates[random_int(0, count($candidates) - 1)];
        $chTitle = (string)($chapters[$targetCh]['title'] ?? ('Kapitel ' . ($targetCh + 1)));

        return [
            'kind' => 'teaser',
            'spark_key' => $pick['key'],
            'book_id' => (int)$book['id'],
            'book_title' => (string)$book['title'],
            'book_author' => (string)$book['author'],
            'chapter_index' => $targetCh,
            'chapter_title' => $chTitle,
            'chapters_ahead' => max(0, $targetCh - $curCh),
            'quote_exact' => $pick['text'],
        ];
    }
}
