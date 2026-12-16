<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Services\AutoCoverService;
use Bookly\Services\BookIngestService;
use Bookly\Services\ImageService;

final class BookController
{
    public static function index(): never
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();

        $sql = "
            SELECT b.*,
                   u.display_name AS owner_name,
                   s.status AS user_status,
                   s.is_favorite AS user_favorite,
                   s.chapter_index AS user_chapter_index,
                   s.char_offset AS user_char_offset,
                   s.pdf_page AS user_pdf_page,
                   s.progress AS user_progress,
                   s.max_chapter_index AS user_max_chapter_index,
                   s.max_char_offset AS user_max_char_offset,
                   s.max_pdf_page AS user_max_pdf_page,
                   s.max_progress AS user_max_progress,
                   s.last_read_at AS user_last_read_at,
                   s.reflection AS user_reflection,
                   (SELECT COUNT(*) FROM highlights h WHERE h.book_id = b.id AND h.user_id = :uid_hl) AS user_highlights_count,
                   (SELECT COUNT(*) FROM bookmarks bm WHERE bm.book_id = b.id AND bm.user_id = :uid_bm) AS user_bookmarks_count,
                   (SELECT fb.overall_rating FROM book_feedback fb WHERE fb.book_id = b.id AND fb.user_id = :uid_fb LIMIT 1) AS user_feedback_rating
            FROM books b
            JOIN users u ON u.id = b.owner_id
            LEFT JOIN user_book_state s ON s.book_id = b.id AND s.user_id = :uid
            WHERE (
                :is_admin = 1
                OR b.owner_id = :uid2
                OR b.visibility = 'all'
                OR (b.visibility = 'selected' AND EXISTS (
                    SELECT 1 FROM book_shares bs WHERE bs.book_id = b.id AND bs.user_id = :uid3
                ))
            )
            ORDER BY COALESCE(s.last_read_at, b.created_at) DESC
        ";

        $stmt = $pdo->prepare($sql);
        $stmt->execute([
            ':uid' => $user['id'],
            ':uid_hl' => $user['id'],
            ':uid_bm' => $user['id'],
            ':uid_fb' => $user['id'],
            ':is_admin' => $user['role'] === 'admin' ? 1 : 0,
            ':uid2' => $user['id'],
            ':uid3' => $user['id'],
        ]);

        $books = [];
        foreach ($stmt->fetchAll() as $row) {
            $books[] = self::formatBook($row, $user);
        }

        Http::json(['books' => $books]);
    }

    public static function show(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        Http::json(['book' => self::formatBook($book, $user)]);
    }

    public static function upload(): never
    {
        $user = Auth::requireUser();
        if (!$user['can_upload'] && $user['role'] !== 'admin') {
            Http::error('Du hast derzeit keine Berechtigung zum Hochladen neuer Bücher.', 403);
        }

        if (empty($_FILES['file']) || !is_uploaded_file($_FILES['file']['tmp_name'])) {
            Http::error('Bitte eine Buchdatei auswählen.', 422);
        }

        $file = $_FILES['file'];
        $maxBytes = (int)(Bootstrap::$config['max_upload_bytes'] ?? (64 * 1024 * 1024));
        if ((int)$file['size'] > $maxBytes) {
            Http::error('Die Datei überschreitet die maximal zulässige Größe.', 413);
        }

        try {
            $row = BookIngestService::ingestFile($user['id'], $file['tmp_name'], (string)$file['name']);
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $full = self::findAuthorizedBook((int)$row['id'], $user);
        Http::json(['ok' => true, 'book' => self::formatBook($full, $user)], 201);
    }

    public static function createFromMarkdown(): never
    {
        $user = Auth::requireUser();
        if (!$user['can_upload'] && $user['role'] !== 'admin') {
            Http::error('Du hast derzeit keine Berechtigung zum Anlegen neuer Bücher.', 403);
        }

        $body = Http::jsonBody();
        $markdown = (string)($body['markdown'] ?? '');
        $title = trim((string)($body['title'] ?? ''));

        try {
            $row = BookIngestService::ingestMarkdownText($user['id'], $markdown, $title !== '' ? $title : 'Neues Buch');
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $full = self::findAuthorizedBook((int)$row['id'], $user);
        Http::json(['ok' => true, 'book' => self::formatBook($full, $user)], 201);
    }

    public static function reupload(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Aktualisieren dieses Buches.', 403);
        }

        try {
            if (!empty($_FILES['file']) && is_uploaded_file($_FILES['file']['tmp_name'])) {
                $res = BookIngestService::reuploadMarkdown($book, $_FILES['file']['tmp_name'], false, (string)$_FILES['file']['name']);
            } else {
                $body = Http::jsonBody();
                $markdown = (string)($body['markdown'] ?? '');
                if (trim($markdown) === '') {
                    Http::error('Bitte eine Datei oder Markdown-Text angeben.', 422);
                }
                $res = BookIngestService::reuploadMarkdown($book, $markdown, true);
            }
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $updated = self::findAuthorizedBook($id, $user);
        Http::json(['ok' => true, 'result' => $res, 'book' => self::formatBook($updated, $user)]);
    }

    public static function update(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Bearbeiten dieses Buches.', 403);
        }

        $body = Http::jsonBody();
        $fields = [];
        $params = [];

        $textFields = [
            'title' => 250, 'subtitle' => 250, 'author' => 250, 'description' => 10000,
            'language' => 10, 'series_name' => 180, 'publisher' => 180,
            'published_year' => 16, 'isbn' => 32, 'cover_preset' => 32, 'cover_color' => 32,
        ];
        foreach ($textFields as $col => $maxLen) {
            if (array_key_exists($col, $body)) {
                $val = mb_substr(trim((string)$body[$col]), 0, $maxLen);
                if ($col === 'title' && $val === '') {
                    Http::error('Der Buchtitel darf nicht leer sein.', 422);
                }
                $fields[] = "{$col} = ?";
                $params[] = $val;
            }
        }

        if (array_key_exists('series_index', $body)) {
            $fields[] = 'series_index = ?';
            $params[] = ($body['series_index'] === '' || $body['series_index'] === null)
                ? null
                : (float)$body['series_index'];
        }

        if (array_key_exists('tags', $body) && is_array($body['tags'])) {
            $clean = array_values(array_unique(array_filter(array_map(
                static fn($t): string => mb_substr(trim((string)$t), 0, 40),
                $body['tags']
            ))));
            $fields[] = 'tags_json = ?';
            $params[] = json_encode(array_slice($clean, 0, 15), JSON_UNESCAPED_UNICODE);
        }

        if ($fields !== []) {
            $fields[] = 'updated_at = ?';
            $params[] = Bootstrap::now();
            $params[] = $id;
            Database::pdo()->prepare('UPDATE books SET ' . implode(', ', $fields) . ' WHERE id = ?')
                ->execute($params);
        }

        $updated = self::findAuthorizedBook($id, $user);
        Http::json(['ok' => true, 'book' => self::formatBook($updated, $user)]);
    }

    public static function delete(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Löschen dieses Buches.', 403);
        }

        BookIngestService::deleteBookFiles($book);
        Database::pdo()->prepare('DELETE FROM books WHERE id = ?')->execute([$id]);
        Http::json(['ok' => true]);
    }

    public static function serveCover(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        self::serveCoverForBook($book);
    }

    public static function serveSharedCover(string $token): never
    {
        $book = self::findByShareToken($token);
        self::serveCoverForBook($book);
    }

    private static function serveCoverForBook(array $book): never
    {
        if ($book['cover_type'] === 'file' && !empty($book['cover_path'])) {
            $full = Bootstrap::storagePath((string)$book['cover_path']);
            if (is_file($full)) {
                $ext = pathinfo($full, PATHINFO_EXTENSION);
                Http::streamFile($full, ImageService::mimeForExtension($ext), null, true, 3600);
            }
        }

        $svg = AutoCoverService::renderSvg($book);
        header('Content-Type: image/svg+xml; charset=utf-8');
        header('Cache-Control: private, max-age=300');
        echo $svg;
        exit;
    }

    public static function updateCover(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Ändern des Covers.', 403);
        }

        $pdo = Database::pdo();
        $uuid = (string)$book['uuid'];

        try {
            if (!empty($_FILES['cover']) && is_uploaded_file($_FILES['cover']['tmp_name'])) {
                $bytes = file_get_contents($_FILES['cover']['tmp_name']) ?: '';
                $rel = ImageService::saveCoverBytes($uuid, $bytes);
                $pdo->prepare("UPDATE books SET cover_type = 'file', cover_path = ?, updated_at = ? WHERE id = ?")
                    ->execute([$rel, Bootstrap::now(), $id]);
            } else {
                $body = Http::jsonBody();
                $mode = (string)($body['mode'] ?? '');
                if ($mode === 'auto') {
                    $preset = in_array($body['preset'] ?? '', ['classic', 'editorial', 'linen', 'minimal'], true)
                        ? (string)$body['preset'] : (string)$book['cover_preset'];
                    $color = trim((string)($body['color'] ?? $book['cover_color']));
                    $pdo->prepare("UPDATE books SET cover_type = 'auto', cover_preset = ?, cover_color = ?, updated_at = ? WHERE id = ?")
                        ->execute([$preset, $color, Bootstrap::now(), $id]);
                } elseif (!empty($body['url'])) {
                    $rel = ImageService::saveCoverFromUrl($uuid, (string)$body['url']);
                    $pdo->prepare("UPDATE books SET cover_type = 'file', cover_path = ?, updated_at = ? WHERE id = ?")
                        ->execute([$rel, Bootstrap::now(), $id]);
                } elseif (!empty($body['data_url'])) {
                    $rel = ImageService::saveCoverFromDataUrl($uuid, (string)$body['data_url']);
                    $pdo->prepare("UPDATE books SET cover_type = 'file', cover_path = ?, updated_at = ? WHERE id = ?")
                        ->execute([$rel, Bootstrap::now(), $id]);
                } else {
                    Http::error('Keine gültige Cover-Quelle angegeben.', 422);
                }
            }
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $updated = self::findAuthorizedBook($id, $user);
        Http::json(['ok' => true, 'book' => self::formatBook($updated, $user)]);
    }

    public static function getShares(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung.', 403);
        }

        $stmt = Database::pdo()->prepare('SELECT user_id FROM book_shares WHERE book_id = ?');
        $stmt->execute([$id]);
        $userIds = array_map('intval', $stmt->fetchAll(\PDO::FETCH_COLUMN));

        Http::json([
            'visibility' => (string)$book['visibility'],
            'user_ids' => $userIds,
            'share_token' => !empty($book['share_token']) ? (string)$book['share_token'] : null,
        ]);
    }

    public static function createShareLink(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Teilen dieses Buches.', 403);
        }

        $token = bin2hex(random_bytes(16));
        Database::pdo()->prepare('UPDATE books SET share_token = ?, updated_at = ? WHERE id = ?')
            ->execute([$token, Bootstrap::now(), $id]);

        Http::json(['ok' => true, 'share_token' => $token]);
    }

    public static function deleteShareLink(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Ändern der Freigabe.', 403);
        }

        Database::pdo()->prepare('UPDATE books SET share_token = NULL, updated_at = ? WHERE id = ?')
            ->execute([Bootstrap::now(), $id]);

        Http::json(['ok' => true, 'share_token' => null]);
    }

    public static function updateShares(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Ändern der Freigabe.', 403);
        }

        $body = Http::jsonBody();
        $visibility = (string)($body['visibility'] ?? 'private');
        if (!in_array($visibility, ['private', 'selected', 'all'], true)) {
            Http::error('Ungültiger Sichtbarkeitswert.', 422);
        }

        $pdo = Database::pdo();
        $pdo->beginTransaction();
        try {
            $pdo->prepare('UPDATE books SET visibility = ?, updated_at = ? WHERE id = ?')
                ->execute([$visibility, Bootstrap::now(), $id]);
            $pdo->prepare('DELETE FROM book_shares WHERE book_id = ?')->execute([$id]);

            if ($visibility === 'selected' && !empty($body['user_ids']) && is_array($body['user_ids'])) {
                $ins = $pdo->prepare('INSERT INTO book_shares (book_id, user_id, created_at) VALUES (?, ?, ?)');
                $now = Bootstrap::now();
                foreach (array_unique(array_map('intval', $body['user_ids'])) as $targetId) {
                    if ($targetId > 0 && $targetId !== (int)$book['owner_id']) {
                        $ins->execute([$id, $targetId, $now]);
                    }
                }
            }
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Http::json(['ok' => true, 'visibility' => $visibility]);
    }

    public static function updateState(int $id): never
    {
        $user = Auth::requireUser();
        self::findAuthorizedBook($id, $user);

        $body = Http::jsonBody();
        $pdo = Database::pdo();
        $now = Bootstrap::now();

        $stmt = $pdo->prepare('SELECT * FROM user_book_state WHERE user_id = ? AND book_id = ?');
        $stmt->execute([$user['id'], $id]);
        $existing = $stmt->fetch();

        $status = $existing ? (string)$existing['status'] : 'unread';
        $fav = $existing ? (int)$existing['is_favorite'] : 0;

        if (isset($body['status']) && in_array($body['status'], ['unread', 'reading', 'finished'], true)) {
            $status = $body['status'];
        }
        if (array_key_exists('is_favorite', $body)) {
            $fav = !empty($body['is_favorite']) ? 1 : 0;
        }

        if ($existing) {
            $pdo->prepare('UPDATE user_book_state SET status = ?, is_favorite = ?, updated_at = ? WHERE user_id = ? AND book_id = ?')
                ->execute([$status, $fav, $now, $user['id'], $id]);
        } else {
            $pdo->prepare(
                'INSERT INTO user_book_state (user_id, book_id, status, is_favorite, updated_at)
                 VALUES (?, ?, ?, ?, ?)'
            )->execute([$user['id'], $id, $status, $fav, $now]);
        }

        Http::json(['ok' => true, 'status' => $status, 'is_favorite' => $fav === 1]);
    }

    public static function serveOriginalFile(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        self::serveOriginalFileForBook($book);
    }

    public static function serveSharedFile(string $token): never
    {
        $book = self::findByShareToken($token);
        self::serveOriginalFileForBook($book);
    }

    private static function serveOriginalFileForBook(array $book): never
    {
        $ext = $book['format'] === 'mdzip' ? 'zip' : (string)$book['format'];
        $path = Bootstrap::storagePath("books/{$book['uuid']}/original.{$ext}");
        $mime = match ($ext) {
            'pdf' => 'application/pdf',
            'epub' => 'application/epub+zip',
            'zip' => 'application/zip',
            default => 'text/markdown; charset=utf-8',
        };
        $inline = ($ext === 'pdf') && empty($_GET['download']);
        $name = (string)($book['original_filename'] ?: ($book['title'] . '.' . $ext));
        Http::streamFile($path, $mime, $name, $inline, 0);
    }

    public static function findByShareToken(string $token): array
    {
        $token = trim($token);
        if ($token === '' || !preg_match('/^[a-f0-9]{16,64}$/i', $token)) {
            Http::error('Dieser Freigabe-Link ist ungültig oder wurde deaktiviert.', 404);
        }

        $stmt = Database::pdo()->prepare(
            'SELECT b.*, u.display_name AS owner_name
             FROM books b
             JOIN users u ON u.id = b.owner_id
             WHERE b.share_token = ?'
        );
        $stmt->execute([$token]);
        $book = $stmt->fetch();
        if (!$book) {
            Http::error('Dieser Freigabe-Link ist ungültig oder wurde deaktiviert.', 404);
        }
        return $book;
    }

    public static function formatSharedBook(array $row, string $token): array
    {
        return [
            'id' => null,
            'is_shared_view' => true,
            'share_token' => $token,
            'owner_name' => (string)($row['owner_name'] ?? ''),
            'can_edit' => false,
            'is_owner' => false,
            'format' => (string)$row['format'],
            'title' => (string)$row['title'],
            'subtitle' => (string)$row['subtitle'],
            'author' => (string)$row['author'],
            'description' => (string)$row['description'],
            'language' => (string)$row['language'],
            'series_name' => (string)$row['series_name'],
            'series_index' => $row['series_index'] !== null ? (float)$row['series_index'] : null,
            'publisher' => (string)$row['publisher'],
            'published_year' => (string)$row['published_year'],
            'cover_url' => Bootstrap::$basePath . "/api/share/{$token}/cover?v=" . rawurlencode((string)$row['updated_at']),
            'chapter_count' => (int)$row['chapter_count'],
            'word_count' => (int)$row['word_count'],
            'char_count' => (int)$row['char_count'],
            'file_size' => (int)$row['file_size'],
            'state' => [
                'status' => 'unread',
                'is_favorite' => false,
                'chapter_index' => 0,
                'char_offset' => 0,
                'pdf_page' => 1,
                'progress' => 0.0,
                'max_chapter_index' => 0,
                'max_char_offset' => 0,
                'max_pdf_page' => 1,
                'max_progress' => 0.0,
                'last_read_at' => null,
            ],
        ];
    }

    public static function findAuthorizedBook(int $id, array $user): array
    {
        $stmt = Database::pdo()->prepare(
            'SELECT b.*, u.display_name AS owner_name,
                    s.status AS user_status, s.is_favorite AS user_favorite,
                    s.chapter_index AS user_chapter_index, s.char_offset AS user_char_offset,
                    s.pdf_page AS user_pdf_page, s.progress AS user_progress,
                    s.max_chapter_index AS user_max_chapter_index, s.max_char_offset AS user_max_char_offset,
                    s.max_pdf_page AS user_max_pdf_page, s.max_progress AS user_max_progress,
                    s.last_read_at AS user_last_read_at,
                    s.reflection AS user_reflection,
                    (SELECT COUNT(*) FROM highlights h WHERE h.book_id = b.id AND h.user_id = ?) AS user_highlights_count,
                    (SELECT COUNT(*) FROM bookmarks bm WHERE bm.book_id = b.id AND bm.user_id = ?) AS user_bookmarks_count,
                    (SELECT fb.overall_rating FROM book_feedback fb WHERE fb.book_id = b.id AND fb.user_id = ? LIMIT 1) AS user_feedback_rating
             FROM books b
             JOIN users u ON u.id = b.owner_id
             LEFT JOIN user_book_state s ON s.book_id = b.id AND s.user_id = ?
             WHERE b.id = ?'
        );
        $stmt->execute([$user['id'], $user['id'], $user['id'], $user['id'], $id]);
        $book = $stmt->fetch();
        if (!$book) {
            Http::error('Buch nicht gefunden.', 404);
        }
        if (!Auth::canAccessBook($user, $book)) {
            Http::error('Kein Zugriff auf dieses Buch.', 403);
        }
        return $book;
    }

    public static function formatBook(array $row, array $user): array
    {
        $id = (int)$row['id'];
        return [
            'id' => $id,
            'uuid' => (string)$row['uuid'],
            'owner_id' => (int)$row['owner_id'],
            'owner_name' => (string)($row['owner_name'] ?? ''),
            'can_edit' => Auth::canEditBook($user, $row),
            'is_owner' => (int)$row['owner_id'] === (int)$user['id'],
            'format' => (string)$row['format'],
            'title' => (string)$row['title'],
            'subtitle' => (string)$row['subtitle'],
            'author' => (string)$row['author'],
            'description' => (string)$row['description'],
            'language' => (string)$row['language'],
            'series_name' => (string)$row['series_name'],
            'series_index' => $row['series_index'] !== null ? (float)$row['series_index'] : null,
            'publisher' => (string)$row['publisher'],
            'published_year' => (string)$row['published_year'],
            'isbn' => (string)$row['isbn'],
            'tags' => json_decode((string)$row['tags_json'], true) ?: [],
            'visibility' => (string)$row['visibility'],
            'has_share_link' => !empty($row['share_token']),
            'share_token' => (Auth::canEditBook($user, $row) && !empty($row['share_token'])) ? (string)$row['share_token'] : null,
            'cover_type' => (string)$row['cover_type'],
            'cover_preset' => (string)$row['cover_preset'],
            'cover_color' => (string)$row['cover_color'],
            'cover_url' => Bootstrap::$basePath . "/api/books/{$id}/cover?v=" . rawurlencode((string)$row['updated_at']),
            'chapter_count' => (int)$row['chapter_count'],
            'word_count' => (int)$row['word_count'],
            'char_count' => (int)$row['char_count'],
            'file_size' => (int)$row['file_size'],
            'original_filename' => (string)($row['original_filename'] ?? ''),
            'highlights_count' => (int)($row['user_highlights_count'] ?? 0),
            'bookmarks_count' => (int)($row['user_bookmarks_count'] ?? 0),
            'user_rating' => $row['user_feedback_rating'] !== null ? (int)$row['user_feedback_rating'] : 0,
            'has_feedback' => $row['user_feedback_rating'] !== null,
            'created_at' => (string)$row['created_at'],
            'updated_at' => (string)$row['updated_at'],
            'state' => [
                'status' => (string)($row['user_status'] ?? 'unread'),
                'is_favorite' => (int)($row['user_favorite'] ?? 0) === 1,
                'chapter_index' => (int)($row['user_chapter_index'] ?? 0),
                'char_offset' => (int)($row['user_char_offset'] ?? 0),
                'pdf_page' => (int)($row['user_pdf_page'] ?? 1),
                'progress' => (float)($row['user_progress'] ?? 0.0),
                'max_chapter_index' => (int)($row['user_max_chapter_index'] ?? ($row['user_chapter_index'] ?? 0)),
                'max_char_offset' => (int)($row['user_max_char_offset'] ?? ($row['user_char_offset'] ?? 0)),
                'max_pdf_page' => (int)($row['user_max_pdf_page'] ?? ($row['user_pdf_page'] ?? 1)),
                'max_progress' => max((float)($row['user_max_progress'] ?? 0.0), (float)($row['user_progress'] ?? 0.0)),
                'last_read_at' => $row['user_last_read_at'] ?? null,
                'reflection' => (string)($row['user_reflection'] ?? ''),
            ],
        ];
    }
}
