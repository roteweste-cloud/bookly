<?php
declare(strict_types=1);

namespace Bookly\Services;

use Bookly\Bootstrap;
use Bookly\Database;

/**
 * Erzeugt und pflegt pro Benutzer eine strukturierte Geschmacks-Markdown-Datei (.md)
 * auf Basis von Roman-Feedbacks, Lesezeit, Favoriten und Lieblingszitaten –
 * optimiert als Briefing zum Schreiben besserer zukünftiger Romane.
 */
final class TasteProfileService
{
    public static function safeFilenameForUser(array $user): string
    {
        $raw = strtolower(trim((string)($user['username'] ?? ('user_' . ($user['id'] ?? '0')))));
        $safe = preg_replace('/[^a-z0-9._-]+/', '-', $raw) ?: ('user-' . (int)($user['id'] ?? 0));
        return trim($safe, '.-') . '-lesegeschmack.md';
    }

    public static function filePathForUser(array $user): string
    {
        $dir = Bootstrap::tasteProfileDir();
        if (!is_dir($dir)) {
            @mkdir($dir, 0750, true);
        }
        return $dir . '/' . self::safeFilenameForUser($user);
    }

    /**
     * Berechnet das vollständige persönliche Geschmacksprofil eines Nutzers
     * (Feedback + Lesezeit + Favoriten + Bibliotheks-Empfehlungen).
     */
    public static function buildStyleData(array $user): array
    {
        $pdo = Database::pdo();
        $uid = (int)$user['id'];

        // 1. Alle Feedbacks des Nutzers inkl. Buchinfos
        $fbStmt = $pdo->prepare(
            'SELECT f.*, b.title, b.author, b.series_name, b.series_index, b.tags_json,
                    b.description, b.word_count, b.updated_at AS book_updated_at,
                    s.is_favorite, s.status, s.progress
             FROM book_feedback f
             JOIN books b ON b.id = f.book_id
             LEFT JOIN user_book_state s ON s.book_id = f.book_id AND s.user_id = f.user_id
             WHERE f.user_id = ?
             ORDER BY f.updated_at DESC'
        );
        $fbStmt->execute([$uid]);
        $feedbackRows = $fbStmt->fetchAll();

        // 2. Lesezeit pro Buch aus reading_sessions
        $rtStmt = $pdo->prepare(
            'SELECT book_id, COALESCE(SUM(duration_sec), 0) AS total_sec, COUNT(*) AS sessions
             FROM reading_sessions
             WHERE user_id = ?
             GROUP BY book_id'
        );
        $rtStmt->execute([$uid]);
        $readTimeByBook = [];
        $totalReadSec = 0;
        foreach ($rtStmt->fetchAll() as $rt) {
            $bid = (int)$rt['book_id'];
            $sec = (int)$rt['total_sec'];
            $readTimeByBook[$bid] = [
                'seconds' => $sec,
                'minutes' => (int)round($sec / 60),
                'sessions' => (int)$rt['sessions'],
            ];
            $totalReadSec += $sec;
        }

        // 3. Alle für den Nutzer zugänglichen Bücher (für Favoriten-Ranking & Empfehlungen)
        $isAdmin = ($user['role'] ?? 'reader') === 'admin' ? 1 : 0;
        $booksStmt = $pdo->prepare(
            "SELECT b.*, s.status AS user_status, s.is_favorite AS user_favorite,
                    s.progress AS user_progress, s.last_read_at AS user_last_read_at,
                    (SELECT COUNT(*) FROM highlights h WHERE h.book_id = b.id AND h.user_id = :u_hl) AS hl_count
             FROM books b
             LEFT JOIN user_book_state s ON s.book_id = b.id AND s.user_id = :u_st
             WHERE (:adm = 1 OR b.owner_id = :u1 OR b.visibility = 'all'
                    OR (b.visibility = 'selected' AND EXISTS (
                        SELECT 1 FROM book_shares bs WHERE bs.book_id = b.id AND bs.user_id = :u2
                    )))"
        );
        $booksStmt->execute([
            ':u_hl' => $uid,
            ':u_st' => $uid,
            ':adm' => $isAdmin,
            ':u1' => $uid,
            ':u2' => $uid,
        ]);
        $accessibleBooks = $booksStmt->fetchAll();

        $feedbackByBook = [];
        foreach ($feedbackRows as $row) {
            $feedbackByBook[(int)$row['book_id']] = $row;
        }

        // Dimensionen & gewichtete Präferenzen aggregieren
        $dimSums = [
            'writing_style' => [0.0, 0],
            'characters' => [0.0, 0],
            'plot' => [0.0, 0],
            'atmosphere' => [0.0, 0],
            'ending' => [0.0, 0],
            'emotional_impact' => [0.0, 0],
        ];
        $dimCols = [
            'writing_style' => 'writing_style_rating',
            'characters' => 'characters_rating',
            'plot' => 'plot_rating',
            'atmosphere' => 'atmosphere_rating',
            'ending' => 'ending_rating',
            'emotional_impact' => 'emotional_impact',
        ];
        $pacingCounts = ['too_slow' => 0, 'just_right' => 0, 'too_fast' => 0];
        $toneScores = [];
        $lovedScores = [];
        $dislikedScores = [];
        $tagScores = [];
        $authorScores = [];
        $ratingSum = 0.0;
        $ratingCount = 0;

        foreach ($feedbackRows as $fb) {
            $bid = (int)$fb['book_id'];
            $overall = (int)$fb['overall_rating'];
            $similar = (int)$fb['would_read_similar'];
            $mins = $readTimeByBook[$bid]['minutes'] ?? 0;
            if ($overall > 0) {
                $ratingSum += $overall;
                $ratingCount++;
            }

            // Gewicht aus Bewertung + Lesezeit (mehr gelesene & höher bewertete Bücher prägen stärker)
            $posWeight = max(0.5, ($overall >= 4 ? 2.0 : ($overall === 3 ? 1.0 : 0.4)) + min(1.0, $mins / 120));

            foreach ($dimCols as $key => $col) {
                $val = (int)$fb[$col];
                if ($val > 0) {
                    $dimSums[$key][0] += $val;
                    $dimSums[$key][1]++;
                }
            }

            $p = (string)($fb['pacing_pref'] ?? 'just_right');
            if (isset($pacingCounts[$p])) {
                $pacingCounts[$p]++;
            }

            foreach ((json_decode((string)$fb['tone_tags_json'], true) ?: []) as $t) {
                $t = trim((string)$t);
                if ($t !== '') {
                    $toneScores[$t] = ($toneScores[$t] ?? 0.0) + $posWeight;
                }
            }
            foreach ((json_decode((string)$fb['loved_elements_json'], true) ?: []) as $el) {
                $el = trim((string)$el);
                if ($el !== '') {
                    $lovedScores[$el] = ($lovedScores[$el] ?? 0.0) + $posWeight;
                }
            }
            foreach ((json_decode((string)$fb['disliked_elements_json'], true) ?: []) as $dl) {
                $dl = trim((string)$dl);
                if ($dl !== '') {
                    $dislikedScores[$dl] = ($dislikedScores[$dl] ?? 0.0) + 1.0;
                }
            }

            // Tags & Autor aus positiv bewerteten Büchern gewichten
            if ($overall >= 4 || $similar >= 4 || (int)($fb['is_favorite'] ?? 0) === 1) {
                $bTags = json_decode((string)($fb['tags_json'] ?? '[]'), true) ?: [];
                foreach ($bTags as $bt) {
                    $btClean = trim((string)$bt);
                    if ($btClean !== '') {
                        $tagScores[$btClean] = ($tagScores[$btClean] ?? 0.0) + $posWeight;
                    }
                }
                $auth = trim((string)($fb['author'] ?? ''));
                if ($auth !== '') {
                    $authorScores[$auth] = ($authorScores[$auth] ?? 0.0) + $posWeight;
                }
            }
        }

        // Auch Favoriten & lange gelesene Bücher ohne Feedback in Tags/Autoren einbeziehen
        foreach ($accessibleBooks as $b) {
            $bid = (int)$b['id'];
            $isFav = (int)($b['user_favorite'] ?? 0) === 1;
            $mins = $readTimeByBook[$bid]['minutes'] ?? 0;
            if (!$isFav && $mins < 20) {
                continue;
            }
            if (isset($feedbackByBook[$bid])) {
                continue; // schon über Feedback gezählt
            }
            $w = ($isFav ? 1.5 : 0.0) + min(1.2, $mins / 90);
            foreach ((json_decode((string)($b['tags_json'] ?? '[]'), true) ?: []) as $bt) {
                $btClean = trim((string)$bt);
                if ($btClean !== '') {
                    $tagScores[$btClean] = ($tagScores[$btClean] ?? 0.0) + $w;
                }
            }
            $auth = trim((string)($b['author'] ?? ''));
            if ($auth !== '') {
                $authorScores[$auth] = ($authorScores[$auth] ?? 0.0) + $w;
            }
        }

        arsort($toneScores);
        arsort($lovedScores);
        arsort($dislikedScores);
        arsort($tagScores);
        arsort($authorScores);

        $dimensions = [];
        foreach ($dimSums as $k => [$sum, $cnt]) {
            $dimensions[$k] = $cnt > 0 ? round($sum / $cnt, 1) : 0.0;
        }

        $pacingConsensus = 'just_right';
        if ($pacingCounts['too_slow'] > $pacingCounts['just_right'] && $pacingCounts['too_slow'] >= $pacingCounts['too_fast']) {
            $pacingConsensus = 'faster';
        } elseif ($pacingCounts['too_fast'] > $pacingCounts['just_right'] && $pacingCounts['too_fast'] > $pacingCounts['too_slow']) {
            $pacingConsensus = 'slower';
        }

        // 4. Lieblingsromane (Kombination aus Feedback + Lesezeit + Favorit + Markierungen)
        $favoriteBooks = [];
        foreach ($accessibleBooks as $b) {
            $bid = (int)$b['id'];
            $fb = $feedbackByBook[$bid] ?? null;
            $mins = $readTimeByBook[$bid]['minutes'] ?? 0;
            $isFav = (int)($b['user_favorite'] ?? 0) === 1;
            $hlCount = (int)($b['hl_count'] ?? 0);
            $overall = $fb ? (int)$fb['overall_rating'] : 0;
            $similar = $fb ? (int)$fb['would_read_similar'] : 0;

            if ($overall === 0 && !$isFav && $mins < 10) {
                continue;
            }
            if ($overall > 0 && $overall <= 2 && !$isFav) {
                continue;
            }

            $affinity = ($overall * 18)
                + ($similar * 10)
                + ($isFav ? 22 : 0)
                + min(30, $mins * 0.45)
                + min(12, $hlCount * 2);

            $favoriteBooks[] = [
                'id' => $bid,
                'title' => (string)$b['title'],
                'author' => (string)$b['author'],
                'cover_url' => Bootstrap::$basePath . "/api/books/{$bid}/cover?v=" . rawurlencode((string)$b['updated_at']),
                'tags' => json_decode((string)($b['tags_json'] ?? '[]'), true) ?: [],
                'overall_rating' => $overall,
                'would_read_similar' => $similar,
                'is_favorite' => $isFav,
                'read_minutes' => $mins,
                'highlights_count' => $hlCount,
                'has_feedback' => $fb !== null,
                'affinity_score' => round($affinity, 1),
            ];
        }
        usort($favoriteBooks, static fn(array $a, array $b): int => $b['affinity_score'] <=> $a['affinity_score']);
        $favoriteBooks = array_slice($favoriteBooks, 0, 8);

        // 5. Ähnliche Romane aus der eigenen Bookly-Bibliothek (ungelesen oder noch nicht beendet & noch nicht bewertet)
        $topTagsLower = array_map('mb_strtolower', array_keys(array_slice($tagScores, 0, 10, true)));
        $topAuthorsLower = array_map('mb_strtolower', array_keys(array_slice($authorScores, 0, 8, true)));
        $topTonesLower = array_map('mb_strtolower', array_keys(array_slice($toneScores, 0, 8, true)));
        $favSeries = [];
        foreach ($favoriteBooks as $fbItem) {
            foreach ($accessibleBooks as $ab) {
                if ((int)$ab['id'] === $fbItem['id'] && trim((string)$ab['series_name']) !== '') {
                    $favSeries[mb_strtolower(trim((string)$ab['series_name']))] = true;
                }
            }
        }

        $libraryRecs = [];
        foreach ($accessibleBooks as $b) {
            $bid = (int)$b['id'];
            $status = (string)($b['user_status'] ?? 'unread');
            if ($status === 'finished' || isset($feedbackByBook[$bid])) {
                continue;
            }
            $score = 0.0;
            $reasons = [];

            $bTags = json_decode((string)($b['tags_json'] ?? '[]'), true) ?: [];
            $matchedTags = [];
            foreach ($bTags as $bt) {
                $btLow = mb_strtolower(trim((string)$bt));
                if (in_array($btLow, $topTagsLower, true)) {
                    $score += 18;
                    $matchedTags[] = (string)$bt;
                }
            }
            if ($matchedTags !== []) {
                $reasons[] = 'Ähnliche Themen: ' . implode(', ', array_slice($matchedTags, 0, 3));
            }

            $authLow = mb_strtolower(trim((string)($b['author'] ?? '')));
            if ($authLow !== '' && in_array($authLow, $topAuthorsLower, true)) {
                $score += 26;
                $reasons[] = 'Autor deiner Favoriten';
            }

            $serLow = mb_strtolower(trim((string)($b['series_name'] ?? '')));
            if ($serLow !== '' && isset($favSeries[$serLow])) {
                $score += 30;
                $reasons[] = 'Gleiche Reihe (' . (string)$b['series_name'] . ')';
            }

            $hay = mb_strtolower((string)$b['title'] . ' ' . (string)$b['subtitle'] . ' ' . (string)$b['description']);
            $matchedTones = [];
            foreach ($topTonesLower as $toneLow) {
                if (mb_strlen($toneLow) >= 4 && str_contains($hay, $toneLow)) {
                    $score += 10;
                    $matchedTones[] = $toneLow;
                }
            }
            if ($matchedTones !== []) {
                $reasons[] = 'Passende Stimmung';
            }

            if ($score > 0) {
                $libraryRecs[] = [
                    'id' => $bid,
                    'title' => (string)$b['title'],
                    'author' => (string)$b['author'],
                    'series_name' => (string)$b['series_name'],
                    'series_index' => $b['series_index'] !== null ? (float)$b['series_index'] : null,
                    'cover_url' => Bootstrap::$basePath . "/api/books/{$bid}/cover?v=" . rawurlencode((string)$b['updated_at']),
                    'tags' => $bTags,
                    'status' => $status,
                    'match_score' => round($score, 1),
                    'match_reasons' => $reasons,
                ];
            }
        }
        usort($libraryRecs, static fn(array $a, array $b): int => $b['match_score'] <=> $a['match_score']);
        $libraryRecs = array_slice($libraryRecs, 0, 8);

        // 6. Konkrete Schreib-Direktiven ableiten
        $directives = self::buildWritingDirectives($dimensions, $pacingConsensus, $toneScores, $lovedScores, $dislikedScores, $feedbackRows);

        return [
            'profile' => [
                'books_reviewed' => count($feedbackRows),
                'avg_rating' => $ratingCount > 0 ? round($ratingSum / $ratingCount, 2) : 0.0,
                'total_reading_minutes' => (int)round($totalReadSec / 60),
                'dimensions' => $dimensions,
                'pacing_consensus' => $pacingConsensus,
                'top_tones' => array_keys(array_slice($toneScores, 0, 8, true)),
                'top_loved' => array_keys(array_slice($lovedScores, 0, 8, true)),
                'top_disliked' => array_keys(array_slice($dislikedScores, 0, 8, true)),
                'top_tags' => array_keys(array_slice($tagScores, 0, 8, true)),
                'top_authors' => array_keys(array_slice($authorScores, 0, 6, true)),
                'writing_directives' => $directives,
            ],
            'favorite_books' => $favoriteBooks,
            'library_recommendations' => $libraryRecs,
            'feedback_rows' => $feedbackRows,
            'read_time_by_book' => $readTimeByBook,
        ];
    }

    /**
     * Erzeugt die Markdown-Datei für den Benutzer und schreibt sie atomar auf die Festplatte.
     */
    public static function regenerateMarkdownForUser(array $user): array
    {
        $data = self::buildStyleData($user);
        $md = self::renderMarkdown($user, $data);
        $path = self::filePathForUser($user);
        $tmp = $path . '.tmp.' . bin2hex(random_bytes(4));
        @file_put_contents($tmp, $md);
        if (is_file($tmp)) {
            @rename($tmp, $path);
        } else {
            @file_put_contents($path, $md);
        }

        return [
            'filename' => self::safeFilenameForUser($user),
            'path' => $path,
            'updated_at' => Bootstrap::now(),
            'markdown' => $md,
        ];
    }

    private static function buildWritingDirectives(
        array $dimensions,
        string $pacingConsensus,
        array $toneScores,
        array $lovedScores,
        array $dislikedScores,
        array $feedbackRows
    ): array {
        $dirs = [];

        if ($pacingConsensus === 'faster') {
            $dirs[] = 'Erzähltempo straffer halten: Längen vermeiden, Szenen zügig vorantreiben.';
        } elseif ($pacingConsensus === 'slower') {
            $dirs[] = 'Mehr Raum zum Atmen geben: Figuren und Atmosphäre langsamer entfalten.';
        } elseif ($feedbackRows !== []) {
            $dirs[] = 'Ausgewogenes Erzähltempo beibehalten – ruhige Szenen mit spannenden Wendepunkten abwechseln.';
        }

        $dimLabels = [
            'writing_style' => 'Sprache & Stil',
            'characters' => 'Figuren & psychologische Tiefe',
            'plot' => 'Handlung & Spannungsbogen',
            'atmosphere' => 'Atmosphäre & Weltbau',
            'ending' => 'überzeugende Auflösung am Ende',
            'emotional_impact' => 'emotionale Resonanz',
        ];
        $sortedDims = array_filter($dimensions, static fn(float $v): bool => $v > 0);
        arsort($sortedDims);
        $topDims = array_slice(array_keys($sortedDims), 0, 2);
        if ($topDims !== []) {
            $names = array_map(static fn(string $k): string => $dimLabels[$k] ?? $k, $topDims);
            $dirs[] = 'Höchste Priorität legen auf: ' . implode(' und ', $names) . '.';
        }

        $topTones = array_keys(array_slice($toneScores, 0, 4, true));
        if ($topTones !== []) {
            $dirs[] = 'Bevorzugte Grundstimmung treffen: ' . implode(', ', $topTones) . '.';
        }

        $topLoved = array_keys(array_slice($lovedScores, 0, 4, true));
        if ($topLoved !== []) {
            $dirs[] = 'Besonders wirksame Elemente einbauen: ' . implode(', ', $topLoved) . '.';
        }

        $topDisliked = array_keys(array_slice($dislikedScores, 0, 4, true));
        if ($topDisliked !== []) {
            $dirs[] = 'Konsequent vermeiden (No-Gos): ' . implode(', ', $topDisliked) . '.';
        }

        return $dirs;
    }

    private static function renderMarkdown(array $user, array $data): string
    {
        $p = $data['profile'];
        $uid = (int)$user['id'];
        $displayName = (string)($user['display_name'] ?? $user['username'] ?? 'Leser');
        $username = (string)($user['username'] ?? ('user_' . $uid));
        $now = Bootstrap::now();
        $hours = round(($p['total_reading_minutes'] ?? 0) / 60, 1);

        $pacingText = match ($p['pacing_consensus']) {
            'faster' => 'Eher zügig / straff (Längen vermeiden)',
            'slower' => 'Eher ruhig / ausführlich (Raum für Atmosphäre)',
            default => 'Ausgewogen',
        };

        $md = "---\n";
        $md .= "user: \"{$username}\"\n";
        $md .= "display_name: \"" . str_replace('"', '\"', $displayName) . "\"\n";
        $md .= "updated_at: \"{$now} UTC\"\n";
        $md .= "books_reviewed: {$p['books_reviewed']}\n";
        $md .= "avg_rating: {$p['avg_rating']}\n";
        $md .= "total_reading_hours: {$hours}\n";
        $md .= "---\n\n";

        $md .= "# Lesegeschmack & Roman-Briefing: {$displayName}\n\n";
        $md .= "> Automatisch gepflegtes Geschmacksprofil aus Bookly. Wird nach jedem Roman-Feedback aktualisiert, damit zukünftige Romane den persönlichen Geschmack immer präziser treffen.\n\n";

        $md .= "## 1. Kern-Präferenzen (Synthese)\n\n";
        $md .= "- **Bewertete Romane:** {$p['books_reviewed']} (Ø {$p['avg_rating']} / 5 ★)\n";
        $md .= "- **Erfasste Lesezeit:** {$p['total_reading_minutes']} Min. ({$hours} Std.)\n";
        $md .= "- **Bevorzugtes Erzähltempo:** {$pacingText}\n";
        if ($p['top_tones'] !== []) {
            $md .= '- **Bevorzugte Stimmungen:** ' . implode(', ', $p['top_tones']) . "\n";
        }
        if ($p['top_loved'] !== []) {
            $md .= '- **Was besonders begeistert:** ' . implode(', ', $p['top_loved']) . "\n";
        }
        if ($p['top_disliked'] !== []) {
            $md .= '- **Bitte vermeiden (Störfaktoren):** ' . implode(', ', $p['top_disliked']) . "\n";
        }
        if ($p['top_tags'] !== []) {
            $md .= '- **Lieblings-Genres / Tags:** ' . implode(', ', $p['top_tags']) . "\n";
        }
        if ($p['top_authors'] !== []) {
            $md .= '- **Geschätzte Autoren:** ' . implode(', ', $p['top_authors']) . "\n";
        }

        $d = $p['dimensions'];
        $md .= "\n### Qualitäts-Dimensionen (Durchschnitt 1–5)\n\n";
        $md .= "| Dimension | Wert |\n|---|---|\n";
        $md .= "| Sprache & Stil | " . ($d['writing_style'] ?: '–') . " |\n";
        $md .= "| Figuren & Tiefe | " . ($d['characters'] ?: '–') . " |\n";
        $md .= "| Handlung & Spannung | " . ($d['plot'] ?: '–') . " |\n";
        $md .= "| Atmosphäre & Weltbau | " . ($d['atmosphere'] ?: '–') . " |\n";
        $md .= "| Ende & Auflösung | " . ($d['ending'] ?: '–') . " |\n";
        $md .= "| Emotionale Wirkung | " . ($d['emotional_impact'] ?: '–') . " |\n\n";

        $md .= "## 2. Konkrete Schreibanweisungen für zukünftige Romane\n\n";
        if ($p['writing_directives'] === []) {
            $md .= "- Noch keine Feedbackbögen ausgefüllt. Sobald das erste Buch bewertet wird, erscheinen hier konkrete Schreib-Leitlinien.\n\n";
        } else {
            foreach ($p['writing_directives'] as $dir) {
                $md .= "- {$dir}\n";
            }
            $md .= "\n";
        }

        $md .= "## 3. Einzel-Feedbacks (Chronologie)\n\n";
        if ($data['feedback_rows'] === []) {
            $md .= "_Noch keine Roman-Feedbacks vorhanden._\n\n";
        } else {
            foreach ($data['feedback_rows'] as $fb) {
                $bid = (int)$fb['book_id'];
                $mins = $data['read_time_by_book'][$bid]['minutes'] ?? 0;
                $stars = str_repeat('★', max(0, (int)$fb['overall_rating'])) . str_repeat('☆', max(0, 5 - (int)$fb['overall_rating']));
                $md .= "### {$fb['title']}" . (!empty($fb['author']) ? " – {$fb['author']}" : '') . "\n\n";
                $md .= "- **Bewertung:** {$stars} ({$fb['overall_rating']}/5) · **Mehr davon:** {$fb['would_read_similar']}/5 · **Tempo:** {$fb['pacing_pref']} · **Lesezeit:** {$mins} Min.\n";
                $tones = json_decode((string)$fb['tone_tags_json'], true) ?: [];
                $loved = json_decode((string)$fb['loved_elements_json'], true) ?: [];
                $disliked = json_decode((string)$fb['disliked_elements_json'], true) ?: [];
                if ($tones !== []) {
                    $md .= '- **Stimmung:** ' . implode(', ', $tones) . "\n";
                }
                if ($loved !== []) {
                    $md .= '- **Highlights:** ' . implode(', ', $loved) . "\n";
                }
                if ($disliked !== []) {
                    $md .= '- **Störfaktoren:** ' . implode(', ', $disliked) . "\n";
                }
                if (trim((string)$fb['favorite_moment']) !== '') {
                    $md .= '- **Besonders im Kopf geblieben:** ' . trim((string)$fb['favorite_moment']) . "\n";
                }
                if (trim((string)$fb['wish_for_next']) !== '') {
                    $md .= '- **Wunsch für zukünftige Romane:** ' . trim((string)$fb['wish_for_next']) . "\n";
                }
                if (trim((string)$fb['general_notes']) !== '') {
                    $md .= "\n**Generelles Feedback:**\n\n> " . str_replace("\n", "\n> ", trim((string)$fb['general_notes'])) . "\n";
                }
                $md .= "\n";
            }
        }

        // Top-Zitate als Stil-Referenz
        $qStmt = Database::pdo()->prepare(
            'SELECT h.quote_exact, b.title
             FROM highlights h
             JOIN books b ON b.id = h.book_id
             LEFT JOIN book_feedback f ON f.book_id = h.book_id AND f.user_id = h.user_id
             WHERE h.user_id = ?
             ORDER BY COALESCE(f.overall_rating, 3) DESC, h.created_at DESC
             LIMIT 6'
        );
        $qStmt->execute([$uid]);
        $quotes = $qStmt->fetchAll();
        if ($quotes !== []) {
            $md .= "## 4. Lieblingszitate als Stil-Referenz\n\n";
            foreach ($quotes as $q) {
                $md .= '> „' . trim((string)$q['quote_exact']) . '“ — *' . (string)$q['title'] . "*\n\n";
            }
        }

        return $md;
    }
}
