<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Services\MetadataFetcher;
use Bookly\Services\TasteProfileService;

final class FeedbackController
{
    public static function show(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $stmt = Database::pdo()->prepare(
            'SELECT * FROM book_feedback WHERE user_id = ? AND book_id = ?'
        );
        $stmt->execute([$user['id'], $bookId]);
        $row = $stmt->fetch();

        Http::json([
            'feedback' => $row ? self::formatFeedback($row) : null,
        ]);
    }

    public static function save(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);

        $body = Http::jsonBody();
        $clamp = static fn($v): int => max(0, min(5, (int)$v));

        $overall = $clamp($body['overall_rating'] ?? 0);
        if ($overall < 1) {
            Http::error('Bitte gib mindestens eine Gesamtbewertung (1–5 Sterne) an.', 422);
        }

        $wouldReadSimilar = $clamp($body['would_read_similar'] ?? $overall);
        $pacing = (string)($body['pacing_pref'] ?? 'just_right');
        if (!in_array($pacing, ['too_slow', 'just_right', 'too_fast'], true)) {
            $pacing = 'just_right';
        }

        $writingStyle = $clamp($body['writing_style_rating'] ?? 0);
        $characters = $clamp($body['characters_rating'] ?? 0);
        $plot = $clamp($body['plot_rating'] ?? 0);
        $atmosphere = $clamp($body['atmosphere_rating'] ?? 0);
        $ending = $clamp($body['ending_rating'] ?? 0);
        $emotional = $clamp($body['emotional_impact'] ?? 0);

        $cleanList = static function ($arr): string {
            if (!is_array($arr)) {
                return '[]';
            }
            $out = [];
            foreach ($arr as $item) {
                $s = mb_substr(trim((string)$item), 0, 60);
                if ($s !== '') {
                    $out[] = $s;
                }
            }
            return json_encode(array_values(array_unique(array_slice($out, 0, 20))), JSON_UNESCAPED_UNICODE) ?: '[]';
        };

        $toneJson = $cleanList($body['tone_tags'] ?? []);
        $lovedJson = $cleanList($body['loved_elements'] ?? []);
        $dislikedJson = $cleanList($body['disliked_elements'] ?? []);

        $favoriteMoment = mb_substr(trim((string)($body['favorite_moment'] ?? '')), 0, 2000);
        $wishForNext = mb_substr(trim((string)($body['wish_for_next'] ?? '')), 0, 2000);
        $generalNotes = mb_substr(trim((string)($body['general_notes'] ?? '')), 0, 5000);
        $now = Bootstrap::now();

        $pdo = Database::pdo();
        $exists = $pdo->prepare('SELECT id FROM book_feedback WHERE user_id = ? AND book_id = ?');
        $exists->execute([$user['id'], $bookId]);
        $existingId = $exists->fetchColumn();

        if ($existingId) {
            $pdo->prepare(
                'UPDATE book_feedback
                 SET overall_rating = ?, would_read_similar = ?, pacing_pref = ?,
                     writing_style_rating = ?, characters_rating = ?, plot_rating = ?,
                     atmosphere_rating = ?, ending_rating = ?, emotional_impact = ?,
                     tone_tags_json = ?, loved_elements_json = ?, disliked_elements_json = ?,
                     favorite_moment = ?, wish_for_next = ?, general_notes = ?, updated_at = ?
                 WHERE id = ?'
            )->execute([
                $overall, $wouldReadSimilar, $pacing,
                $writingStyle, $characters, $plot, $atmosphere, $ending, $emotional,
                $toneJson, $lovedJson, $dislikedJson,
                $favoriteMoment, $wishForNext, $generalNotes, $now, (int)$existingId,
            ]);
        } else {
            $pdo->prepare(
                'INSERT INTO book_feedback (
                     user_id, book_id, overall_rating, would_read_similar, pacing_pref,
                     writing_style_rating, characters_rating, plot_rating,
                     atmosphere_rating, ending_rating, emotional_impact,
                     tone_tags_json, loved_elements_json, disliked_elements_json,
                     favorite_moment, wish_for_next, general_notes, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([
                $user['id'], $bookId, $overall, $wouldReadSimilar, $pacing,
                $writingStyle, $characters, $plot, $atmosphere, $ending, $emotional,
                $toneJson, $lovedJson, $dislikedJson,
                $favoriteMoment, $wishForNext, $generalNotes, $now, $now,
            ]);
        }

        // Optional auch kurzen Abschlussgedanken in user_book_state aktualisieren, falls leer
        if ($generalNotes !== '' || $favoriteMoment !== '') {
            $st = $pdo->prepare('SELECT reflection FROM user_book_state WHERE user_id = ? AND book_id = ?');
            $st->execute([$user['id'], $bookId]);
            $stRow = $st->fetch();
            if ($stRow && trim((string)$stRow['reflection']) === '') {
                $short = mb_substr($favoriteMoment !== '' ? $favoriteMoment : $generalNotes, 0, 500);
                $pdo->prepare('UPDATE user_book_state SET reflection = ?, updated_at = ? WHERE user_id = ? AND book_id = ?')
                    ->execute([$short, $now, $user['id'], $bookId]);
            }
        }

        // Persönliche Geschmacks-Markdown-Datei automatisch neu generieren
        $mdInfo = TasteProfileService::regenerateMarkdownForUser($user);

        $stmt = $pdo->prepare('SELECT * FROM book_feedback WHERE user_id = ? AND book_id = ?');
        $stmt->execute([$user['id'], $bookId]);
        $saved = $stmt->fetch();

        Http::json([
            'ok' => true,
            'feedback' => $saved ? self::formatFeedback($saved) : null,
            'taste_profile' => [
                'filename' => $mdInfo['filename'],
                'updated_at' => $mdInfo['updated_at'],
            ],
        ]);
    }

    public static function styleOverview(): never
    {
        $user = Auth::requireUser();
        $data = TasteProfileService::buildStyleData($user);
        $mdInfo = TasteProfileService::regenerateMarkdownForUser($user);

        $allProfiles = [];
        if ($user['role'] === 'admin') {
            $uRows = Database::pdo()->query(
                "SELECT id, username, display_name FROM users WHERE status = 'active' ORDER BY display_name ASC"
            )->fetchAll();
            foreach ($uRows as $u) {
                $fname = TasteProfileService::safeFilenameForUser($u);
                $fpath = TasteProfileService::filePathForUser($u);
                $allProfiles[] = [
                    'user_id' => (int)$u['id'],
                    'username' => (string)$u['username'],
                    'display_name' => (string)$u['display_name'],
                    'filename' => $fname,
                    'exists' => is_file($fpath),
                    'updated_at' => is_file($fpath) ? gmdate('Y-m-d H:i:s', (int)filemtime($fpath)) : null,
                ];
            }
        }

        Http::json([
            'profile' => $data['profile'],
            'favorite_books' => $data['favorite_books'],
            'library_recommendations' => $data['library_recommendations'],
            'taste_markdown' => [
                'filename' => $mdInfo['filename'],
                'updated_at' => $mdInfo['updated_at'],
                'content' => $mdInfo['markdown'],
            ],
            'all_user_profiles' => $allProfiles,
        ]);
    }

    /**
     * GET /api/profile/discover
     * Getrennter Bereich: Externe Roman-Entdeckungen basierend auf Top-Tags, Autoren & Stimmungen.
     */
    public static function discoverExternal(): never
    {
        $user = Auth::requireUser();
        $data = TasteProfileService::buildStyleData($user);
        $p = $data['profile'];

        $queries = [];
        if (!empty($p['top_authors'])) {
            $queries[] = ['q' => (string)$p['top_authors'][0], 'author' => (string)$p['top_authors'][0]];
        }
        if (!empty($p['top_tags'])) {
            $queries[] = ['q' => implode(' ', array_slice($p['top_tags'], 0, 2)) . ' Roman', 'author' => ''];
        }
        if (!empty($p['top_tones'])) {
            $queries[] = ['q' => (string)$p['top_tones'][0] . ' Roman', 'author' => ''];
        }
        if ($queries === []) {
            $queries[] = ['q' => 'Atmosphärischer Roman Literatur', 'author' => ''];
        }

        // Bereits vorhandene Titel ermitteln, um Duplikate zu vermeiden
        $ownStmt = Database::pdo()->query('SELECT LOWER(title) FROM books');
        $existingTitles = array_flip(array_map('strval', $ownStmt->fetchAll(\PDO::FETCH_COLUMN)));

        $results = [];
        $seen = [];
        foreach (array_slice($queries, 0, 2) as $qry) {
            try {
                $found = MetadataFetcher::search($qry['q'], $qry['author']);
                foreach ($found as $item) {
                    $tLow = mb_strtolower(trim((string)($item['title'] ?? '')));
                    if ($tLow === '' || isset($existingTitles[$tLow]) || isset($seen[$tLow])) {
                        continue;
                    }
                    $seen[$tLow] = true;
                    $results[] = $item;
                    if (count($results) >= 8) {
                        break 2;
                    }
                }
            } catch (\Throwable) {
                // Netzwerkfehler still überspringen
            }
        }

        Http::json([
            'discover' => $results,
            'based_on' => [
                'tags' => array_slice($p['top_tags'] ?? [], 0, 3),
                'authors' => array_slice($p['top_authors'] ?? [], 0, 2),
                'tones' => array_slice($p['top_tones'] ?? [], 0, 3),
            ],
        ]);
    }

    public static function tasteMarkdown(): never
    {
        $user = Auth::requireUser();
        $targetUser = $user;

        if (!empty($_GET['user_id']) && $user['role'] === 'admin') {
            $stmt = Database::pdo()->prepare('SELECT id, username, display_name, role FROM users WHERE id = ?');
            $stmt->execute([(int)$_GET['user_id']]);
            $uRow = $stmt->fetch();
            if (!$uRow) {
                Http::error('Benutzer nicht gefunden.', 404);
            }
            $targetUser = $uRow;
        }

        $mdInfo = TasteProfileService::regenerateMarkdownForUser($targetUser);
        if (!empty($_GET['download'])) {
            header('Content-Type: text/markdown; charset=utf-8');
            header('Content-Disposition: attachment; filename="' . $mdInfo['filename'] . '"');
            echo $mdInfo['markdown'];
            exit;
        }

        Http::json([
            'filename' => $mdInfo['filename'],
            'updated_at' => $mdInfo['updated_at'],
            'content' => $mdInfo['markdown'],
        ]);
    }

    private static function formatFeedback(array $row): array
    {
        return [
            'id' => (int)$row['id'],
            'book_id' => (int)$row['book_id'],
            'overall_rating' => (int)$row['overall_rating'],
            'would_read_similar' => (int)$row['would_read_similar'],
            'pacing_pref' => (string)$row['pacing_pref'],
            'writing_style_rating' => (int)$row['writing_style_rating'],
            'characters_rating' => (int)$row['characters_rating'],
            'plot_rating' => (int)$row['plot_rating'],
            'atmosphere_rating' => (int)$row['atmosphere_rating'],
            'ending_rating' => (int)$row['ending_rating'],
            'emotional_impact' => (int)$row['emotional_impact'],
            'tone_tags' => json_decode((string)$row['tone_tags_json'], true) ?: [],
            'loved_elements' => json_decode((string)$row['loved_elements_json'], true) ?: [],
            'disliked_elements' => json_decode((string)$row['disliked_elements_json'], true) ?: [],
            'favorite_moment' => (string)$row['favorite_moment'],
            'wish_for_next' => (string)$row['wish_for_next'],
            'general_notes' => (string)$row['general_notes'],
            'updated_at' => (string)$row['updated_at'],
        ];
    }
}
