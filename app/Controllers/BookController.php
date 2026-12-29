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
use Bookly\Services\TagService;

final class BookController
{
    public static function index(): never
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();

        $accSql = Auth::accessibleBooksSql('b', ':is_admin', ':uid2', ':uid3', ':uid4');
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
                   s.audio_time_sec AS user_audio_time_sec,
                   s.last_mode AS user_last_mode,
                   s.last_read_at AS user_last_read_at,
                   s.reflection AS user_reflection,
                   (SELECT COUNT(*) FROM highlights h WHERE h.book_id = b.id AND h.user_id = :uid_hl) AS user_highlights_count,
                   (SELECT COUNT(*) FROM bookmarks bm WHERE bm.book_id = b.id AND bm.user_id = :uid_bm) AS user_bookmarks_count,
                   (SELECT fb.overall_rating FROM book_feedback fb WHERE fb.book_id = b.id AND fb.user_id = :uid_fb LIMIT 1) AS user_feedback_rating
            FROM books b
            JOIN users u ON u.id = b.owner_id
            LEFT JOIN user_book_state s ON s.book_id = b.id AND s.user_id = :uid
            WHERE {$accSql}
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
            ':uid4' => $user['id'],
        ]);

        $rows = $stmt->fetchAll();
        $shareMeta = self::loadShareMetaForBooks($rows, $user);

        $books = [];
        foreach ($rows as $row) {
            $bid = (int)$row['id'];
            $books[] = self::formatBook($row, $user, $shareMeta[$bid] ?? null);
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

        $visibility = (string)($_POST['visibility'] ?? Database::getSetting('default_upload_visibility', 'private'));
        $rawTags = isset($_POST['tags']) ? (json_decode((string)$_POST['tags'], true) ?: []) : [];
        $shareUserIds = isset($_POST['share_user_ids']) ? (json_decode((string)$_POST['share_user_ids'], true) ?: []) : [];
        $shareGroupIds = isset($_POST['share_group_ids']) ? (json_decode((string)$_POST['share_group_ids'], true) ?: []) : [];

        try {
            $row = BookIngestService::ingestFile($user['id'], $file['tmp_name'], (string)$file['name'], [
                'visibility' => $visibility,
                'tags' => is_array($rawTags) ? $rawTags : [],
            ]);
            if ($visibility === 'selected') {
                self::persistInitialShares((int)$row['id'], (int)$user['id'], $shareUserIds, $shareGroupIds);
            }
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $full = self::findAuthorizedBook((int)$row['id'], $user);
        $meta = self::loadShareMetaForBooks([$full], $user)[(int)$full['id']] ?? null;
        Http::json(['ok' => true, 'book' => self::formatBook($full, $user, $meta)], 201);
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
        $visibility = (string)($body['visibility'] ?? Database::getSetting('default_upload_visibility', 'private'));
        $rawTags = is_array($body['tags'] ?? null) ? $body['tags'] : [];
        $shareUserIds = is_array($body['share_user_ids'] ?? null) ? $body['share_user_ids'] : [];
        $shareGroupIds = is_array($body['share_group_ids'] ?? null) ? $body['share_group_ids'] : [];

        try {
            $row = BookIngestService::ingestMarkdownText($user['id'], $markdown, $title !== '' ? $title : 'Neues Buch', [
                'visibility' => $visibility,
                'tags' => $rawTags,
            ]);
            if ($visibility === 'selected') {
                self::persistInitialShares((int)$row['id'], (int)$user['id'], $shareUserIds, $shareGroupIds);
            }
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $full = self::findAuthorizedBook((int)$row['id'], $user);
        $meta = self::loadShareMetaForBooks([$full], $user)[(int)$full['id']] ?? null;
        Http::json(['ok' => true, 'book' => self::formatBook($full, $user, $meta)], 201);
    }

    public static function createKindle(): never
    {
        $user = Auth::requireUser();
        if (!$user['can_upload'] && $user['role'] !== 'admin') {
            Http::error('Du hast derzeit keine Berechtigung zum Anlegen neuer Bücher.', 403);
        }

        $body = Http::jsonBody();
        if (empty($body['visibility'])) {
            $body['visibility'] = Database::getSetting('default_upload_visibility', 'private');
        }
        $shareUserIds = is_array($body['share_user_ids'] ?? null) ? $body['share_user_ids'] : [];
        $shareGroupIds = is_array($body['share_group_ids'] ?? null) ? $body['share_group_ids'] : [];

        try {
            $row = BookIngestService::createKindleCatalogBook($user['id'], $body);
            if (($row['visibility'] ?? 'private') === 'selected') {
                self::persistInitialShares((int)$row['id'], (int)$user['id'], $shareUserIds, $shareGroupIds);
            }
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $full = self::findAuthorizedBook((int)$row['id'], $user);
        $meta = self::loadShareMetaForBooks([$full], $user)[(int)$full['id']] ?? null;
        Http::json(['ok' => true, 'book' => self::formatBook($full, $user, $meta)], 201);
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

    /**
     * POST /api/books/{id}/attach-file – Ergänzt ein Amazon-Kindle-Buch um eine E-Book-Datei (.epub, .md, .zip, .pdf).
     */
    public static function attachFile(int $id): never
    {
        $user = Auth::requireUser();
        $book = self::findAuthorizedBook($id, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Bearbeiten dieses Buches.', 403);
        }

        if (empty($_FILES['file']) || !is_uploaded_file($_FILES['file']['tmp_name'])) {
            Http::error('Bitte eine E-Book-Datei (.epub, .md, .zip oder .pdf) auswählen.', 422);
        }

        $file = $_FILES['file'];
        $maxBytes = (int)(Bootstrap::$config['max_upload_bytes'] ?? (64 * 1024 * 1024));
        if ((int)$file['size'] > $maxBytes) {
            Http::error('Die Datei überschreitet die maximal zulässige Größe.', 413);
        }

        try {
            $res = BookIngestService::attachFileToBook($book, $file['tmp_name'], (string)$file['name']);
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $updated = self::findAuthorizedBook($id, $user);
        $meta = self::loadShareMetaForBooks([$updated], $user)[(int)$updated['id']] ?? null;
        Http::json(['ok' => true, 'result' => $res, 'book' => self::formatBook($updated, $user, $meta)]);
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

        $newAsin = (string)($book['external_asin'] ?? '');
        if (array_key_exists('external_asin', $body)) {
            $rawAsin = trim((string)$body['external_asin']);
            $asin = $rawAsin === '' ? '' : (BookIngestService::extractAsin($rawAsin) ?: mb_substr($rawAsin, 0, 32));
            $newAsin = $asin;
            $fields[] = 'external_asin = ?';
            $params[] = $asin;
        }
        if (array_key_exists('external_url', $body)) {
            $fields[] = 'external_url = ?';
            $params[] = BookIngestService::normalizeKindleUrl((string)$body['external_url'], $newAsin);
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

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT user_id FROM book_shares WHERE book_id = ?');
        $stmt->execute([$id]);
        $userIds = array_map('intval', $stmt->fetchAll(\PDO::FETCH_COLUMN));

        $gStmt = $pdo->prepare('SELECT group_id FROM book_group_shares WHERE book_id = ?');
        $gStmt->execute([$id]);
        $groupIds = array_map('intval', $gStmt->fetchAll(\PDO::FETCH_COLUMN));

        Http::json([
            'visibility' => (string)$book['visibility'],
            'user_ids' => $userIds,
            'group_ids' => $groupIds,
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
            $pdo->prepare('DELETE FROM book_group_shares WHERE book_id = ?')->execute([$id]);

            if ($visibility === 'selected') {
                $now = Bootstrap::now();
                if (!empty($body['user_ids']) && is_array($body['user_ids'])) {
                    $ins = $pdo->prepare('INSERT INTO book_shares (book_id, user_id, created_at) VALUES (?, ?, ?)');
                    foreach (array_unique(array_map('intval', $body['user_ids'])) as $targetId) {
                        if ($targetId > 0 && $targetId !== (int)$book['owner_id']) {
                            $ins->execute([$id, $targetId, $now]);
                        }
                    }
                }
                if (!empty($body['group_ids']) && is_array($body['group_ids'])) {
                    $gIns = $pdo->prepare('INSERT INTO book_group_shares (book_id, group_id, created_at) VALUES (?, ?, ?)');
                    foreach (array_unique(array_map('intval', $body['group_ids'])) as $gid) {
                        if ($gid > 0) {
                            $gIns->execute([$id, $gid, $now]);
                        }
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
        $progress = $existing ? (float)$existing['progress'] : 0.0;
        $maxProgress = $existing ? (float)$existing['max_progress'] : 0.0;
        $lastReadAt = $existing ? ($existing['last_read_at'] ?? null) : null;

        if (isset($body['status']) && in_array($body['status'], ['unread', 'reading', 'finished'], true)) {
            $status = $body['status'];
        }
        if (array_key_exists('is_favorite', $body)) {
            $fav = !empty($body['is_favorite']) ? 1 : 0;
        }
        if (array_key_exists('progress', $body) && is_numeric($body['progress'])) {
            $progress = max(0.0, min(1.0, (float)$body['progress']));
            $maxProgress = max($maxProgress, $progress);
            $lastReadAt = $now;
            if (!isset($body['status'])) {
                if ($progress >= 0.995) {
                    $status = 'finished';
                } elseif ($progress > 0.0) {
                    $status = 'reading';
                }
            }
        }

        if ($existing) {
            $pdo->prepare('UPDATE user_book_state SET status = ?, is_favorite = ?, progress = ?, max_progress = ?, last_read_at = ?, updated_at = ? WHERE user_id = ? AND book_id = ?')
                ->execute([$status, $fav, $progress, $maxProgress, $lastReadAt, $now, $user['id'], $id]);
        } else {
            $pdo->prepare(
                'INSERT INTO user_book_state (user_id, book_id, status, is_favorite, progress, max_progress, last_read_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([$user['id'], $id, $status, $fav, $progress, $maxProgress, $lastReadAt, $now]);
        }

        Http::json(['ok' => true, 'status' => $status, 'is_favorite' => $fav === 1, 'progress' => $progress]);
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
        if (($book['format'] ?? '') === 'kindle') {
            Http::error('Für Kindle-Katalog-Einträge ist keine lokale Buchdatei hinterlegt.', 422);
        }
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
            'has_audiobook' => (int)($row['has_audiobook'] ?? 0) === 1,
            'audio_track_count' => (int)($row['audio_track_count'] ?? 0),
            'audio_total_duration_sec' => (float)($row['audio_total_duration_sec'] ?? 0.0),
            'audio_total_size' => (int)($row['audio_total_size'] ?? 0),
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
                'audio_time_sec' => 0.0,
                'last_mode' => 'read',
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
                    s.audio_time_sec AS user_audio_time_sec, s.last_mode AS user_last_mode,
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

    public static function formatBook(array $row, array $user, ?array $shareMeta = null): array
    {
        $id = (int)$row['id'];
        $canEdit = Auth::canEditBook($user, $row);
        return [
            'id' => $id,
            'uuid' => (string)$row['uuid'],
            'owner_id' => (int)$row['owner_id'],
            'owner_name' => (string)($row['owner_name'] ?? ''),
            'can_edit' => $canEdit,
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
            'external_asin' => (string)($row['external_asin'] ?? ''),
            'external_url' => (string)($row['external_url'] ?? ''),
            'visibility' => (string)$row['visibility'],
            'share_user_count' => $canEdit && $shareMeta ? (int)($shareMeta['user_count'] ?? 0) : 0,
            'share_group_names' => $canEdit && $shareMeta ? (array)($shareMeta['group_names'] ?? []) : [],
            'has_share_link' => !empty($row['share_token']),
            'share_token' => ($canEdit && !empty($row['share_token'])) ? (string)$row['share_token'] : null,
            'cover_type' => (string)$row['cover_type'],
            'cover_preset' => (string)$row['cover_preset'],
            'cover_color' => (string)$row['cover_color'],
            'cover_url' => Bootstrap::$basePath . "/api/books/{$id}/cover?v=" . rawurlencode((string)$row['updated_at']),
            'chapter_count' => (int)$row['chapter_count'],
            'word_count' => (int)$row['word_count'],
            'char_count' => (int)$row['char_count'],
            'file_size' => (int)$row['file_size'],
            'original_filename' => (string)($row['original_filename'] ?? ''),
            'has_audiobook' => (int)($row['has_audiobook'] ?? 0) === 1,
            'audio_track_count' => (int)($row['audio_track_count'] ?? 0),
            'audio_total_duration_sec' => (float)($row['audio_total_duration_sec'] ?? 0.0),
            'audio_total_size' => (int)($row['audio_total_size'] ?? 0),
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
                'audio_time_sec' => (float)($row['user_audio_time_sec'] ?? 0.0),
                'last_mode' => (string)($row['user_last_mode'] ?? 'read'),
                'last_read_at' => $row['user_last_read_at'] ?? null,
                'reflection' => (string)($row['user_reflection'] ?? ''),
            ],
        ];
    }

    /**
     * GET /api/tags – Liefert alle im sichtbaren Bestand verwendeten Tags mit Buchanzahl + Standard-Genres.
     */
    public static function listTags(): never
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $accSql = Auth::accessibleBooksSql('b', ':adm', ':u1', ':u2', ':u3');
        $stmt = $pdo->prepare("SELECT b.tags_json FROM books b WHERE {$accSql}");
        $stmt->execute([
            ':adm' => $user['role'] === 'admin' ? 1 : 0,
            ':u1' => $user['id'],
            ':u2' => $user['id'],
            ':u3' => $user['id'],
        ]);

        $counts = [];
        $displayNames = [];
        $untagged = 0;

        foreach ($stmt->fetchAll(\PDO::FETCH_COLUMN) as $rawJson) {
            $tags = json_decode((string)$rawJson, true);
            if (!is_array($tags) || $tags === []) {
                $untagged++;
                continue;
            }
            $seenInBook = [];
            foreach ($tags as $t) {
                $t = trim((string)$t);
                if ($t === '') {
                    continue;
                }
                $low = mb_strtolower($t);
                if (isset($seenInBook[$low])) {
                    continue;
                }
                $seenInBook[$low] = true;
                if (!isset($displayNames[$low])) {
                    $displayNames[$low] = $t;
                    $counts[$low] = 0;
                }
                $counts[$low]++;
            }
            if ($seenInBook === []) {
                $untagged++;
            }
        }

        arsort($counts);
        $tagList = [];
        foreach ($counts as $low => $cnt) {
            $tagList[] = ['name' => $displayNames[$low], 'count' => $cnt];
        }

        Http::json([
            'tags' => $tagList,
            'untagged_count' => $untagged,
            'standard_categories' => TagService::STANDARD_CATEGORIES,
        ]);
    }

    /**
     * POST /api/books/auto-categorize – Vorschau oder Anwenden automatischer Tag-Vorschläge.
     */
    public static function autoCategorize(): never
    {
        $user = Auth::requireUser();
        if (!$user['can_upload'] && $user['role'] !== 'admin') {
            Http::error('Keine Berechtigung zum Kategorisieren von Büchern.', 403);
        }

        $body = Http::jsonBody();
        $dryRun = !array_key_exists('dry_run', $body) || !empty($body['dry_run']);
        $pdo = Database::pdo();

        if (!$dryRun && !empty($body['assignments']) && is_array($body['assignments'])) {
            $updated = 0;
            $now = Bootstrap::now();
            $pdo->beginTransaction();
            try {
                foreach ($body['assignments'] as $item) {
                    if (!is_array($item) || empty($item['book_id'])) {
                        continue;
                    }
                    $bid = (int)$item['book_id'];
                    $stmt = $pdo->prepare('SELECT id, owner_id FROM books WHERE id = ?');
                    $stmt->execute([$bid]);
                    $b = $stmt->fetch();
                    if (!$b || !Auth::canEditBook($user, $b)) {
                        continue;
                    }
                    $clean = array_values(array_unique(array_filter(array_map(
                        static fn($t): string => mb_substr(trim((string)$t), 0, 40),
                        is_array($item['tags'] ?? null) ? $item['tags'] : []
                    ))));
                    $pdo->prepare('UPDATE books SET tags_json = ?, updated_at = ? WHERE id = ?')
                        ->execute([json_encode(array_slice($clean, 0, 15), JSON_UNESCAPED_UNICODE), $now, $bid]);
                    $updated++;
                }
                $pdo->commit();
            } catch (\Throwable $e) {
                $pdo->rollBack();
                throw $e;
            }
            Http::json(['ok' => true, 'updated' => $updated]);
        }

        // Dry-Run / Vorschau berechnen
        $scope = (string)($body['scope'] ?? 'untagged'); // untagged | all
        $bookId = isset($body['book_id']) ? (int)$body['book_id'] : 0;

        if ($bookId > 0) {
            $b = self::findAuthorizedBook($bookId, $user);
            if (!Auth::canEditBook($user, $b)) {
                Http::error('Keine Berechtigung.', 403);
            }
            $rows = [$b];
        } else {
            if ($user['role'] === 'admin') {
                $rows = $pdo->query('SELECT * FROM books ORDER BY title ASC')->fetchAll();
            } else {
                $st = $pdo->prepare('SELECT * FROM books WHERE owner_id = ? ORDER BY title ASC');
                $st->execute([$user['id']]);
                $rows = $st->fetchAll();
            }
        }

        $suggestions = [];
        foreach ($rows as $r) {
            $current = json_decode((string)$r['tags_json'], true) ?: [];
            if ($bookId === 0 && $scope === 'untagged' && $current !== []) {
                continue;
            }
            $suggested = TagService::suggestTagsForBook($r);
            $suggestions[] = [
                'book_id' => (int)$r['id'],
                'title' => (string)$r['title'],
                'author' => (string)$r['author'],
                'current_tags' => $current,
                'suggested_tags' => $suggested,
            ];
        }

        Http::json([
            'ok' => true,
            'suggestions' => $suggestions,
            'standard_categories' => TagService::STANDARD_CATEGORIES,
        ]);
    }

    /**
     * POST /api/admin/tags/rename – Benennt ein Tag über alle Bücher um, führt zusammen oder entfernt es.
     */
    public static function renameTag(): never
    {
        Auth::requireAdmin();
        $body = Http::jsonBody();
        $from = trim((string)($body['from'] ?? ''));
        $to = mb_substr(trim((string)($body['to'] ?? '')), 0, 40);

        if ($from === '') {
            Http::error('Bitte das zu ändernde Tag angeben.', 422);
        }

        $fromLow = mb_strtolower($from);
        $pdo = Database::pdo();
        $rows = $pdo->query('SELECT id, tags_json FROM books')->fetchAll();
        $now = Bootstrap::now();
        $changed = 0;

        $pdo->beginTransaction();
        try {
            $upd = $pdo->prepare('UPDATE books SET tags_json = ?, updated_at = ? WHERE id = ?');
            foreach ($rows as $r) {
                $tags = json_decode((string)$r['tags_json'], true);
                if (!is_array($tags) || $tags === []) {
                    continue;
                }
                $hit = false;
                $next = [];
                $seen = [];
                foreach ($tags as $t) {
                    $tStr = trim((string)$t);
                    if (mb_strtolower($tStr) === $fromLow) {
                        $hit = true;
                        if ($to !== '') {
                            $tStr = $to;
                        } else {
                            continue;
                        }
                    }
                    $low = mb_strtolower($tStr);
                    if ($tStr !== '' && !isset($seen[$low])) {
                        $seen[$low] = true;
                        $next[] = $tStr;
                    }
                }
                if ($hit) {
                    $upd->execute([json_encode($next, JSON_UNESCAPED_UNICODE), $now, (int)$r['id']]);
                    $changed++;
                }
            }
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Http::json(['ok' => true, 'updated_books' => $changed]);
    }

    private static function persistInitialShares(int $bookId, int $ownerId, array $userIds, array $groupIds): void
    {
        $pdo = Database::pdo();
        $now = Bootstrap::now();
        if ($userIds !== []) {
            $ins = $pdo->prepare('INSERT OR IGNORE INTO book_shares (book_id, user_id, created_at) VALUES (?, ?, ?)');
            if (Database::driver() === 'mysql') {
                $ins = $pdo->prepare('INSERT IGNORE INTO book_shares (book_id, user_id, created_at) VALUES (?, ?, ?)');
            }
            foreach (array_unique(array_map('intval', $userIds)) as $uid) {
                if ($uid > 0 && $uid !== $ownerId) {
                    $ins->execute([$bookId, $uid, $now]);
                }
            }
        }
        if ($groupIds !== []) {
            $gIns = $pdo->prepare('INSERT OR IGNORE INTO book_group_shares (book_id, group_id, created_at) VALUES (?, ?, ?)');
            if (Database::driver() === 'mysql') {
                $gIns = $pdo->prepare('INSERT IGNORE INTO book_group_shares (book_id, group_id, created_at) VALUES (?, ?, ?)');
            }
            foreach (array_unique(array_map('intval', $groupIds)) as $gid) {
                if ($gid > 0) {
                    $gIns->execute([$bookId, $gid, $now]);
                }
            }
        }
    }

    /**
     * Lädt kompakte Freigabe-Infos (Anzahl Personen + Gruppennamen) für bearbeitbare Bücher.
     * @param array<int, array<string, mixed>> $rows
     * @return array<int, array{user_count: int, group_names: string[]}>
     */
    private static function loadShareMetaForBooks(array $rows, array $user): array
    {
        $ids = [];
        foreach ($rows as $r) {
            if (($r['visibility'] ?? 'private') === 'selected' && Auth::canEditBook($user, $r)) {
                $ids[] = (int)$r['id'];
            }
        }
        if ($ids === []) {
            return [];
        }

        $pdo = Database::pdo();
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $meta = [];
        foreach ($ids as $bid) {
            $meta[$bid] = ['user_count' => 0, 'group_names' => []];
        }

        $uStmt = $pdo->prepare("SELECT book_id, COUNT(*) AS cnt FROM book_shares WHERE book_id IN ({$ph}) GROUP BY book_id");
        $uStmt->execute($ids);
        foreach ($uStmt->fetchAll() as $u) {
            $meta[(int)$u['book_id']]['user_count'] = (int)$u['cnt'];
        }

        $gStmt = $pdo->prepare(
            "SELECT bgs.book_id, rg.name
             FROM book_group_shares bgs
             JOIN reading_groups rg ON rg.id = bgs.group_id
             WHERE bgs.book_id IN ({$ph})
             ORDER BY rg.name ASC"
        );
        $gStmt->execute($ids);
        foreach ($gStmt->fetchAll() as $g) {
            $meta[(int)$g['book_id']]['group_names'][] = (string)$g['name'];
        }

        return $meta;
    }
}
