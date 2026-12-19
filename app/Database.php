<?php
declare(strict_types=1);

namespace Bookly;

use PDO;
use RuntimeException;

final class Database
{
    private static ?PDO $pdo = null;
    private static string $driver = 'sqlite';

    public static function pdo(): PDO
    {
        if (self::$pdo !== null) {
            return self::$pdo;
        }

        $driver = strtolower((string)(Bootstrap::$config['db_driver'] ?? 'sqlite'));
        self::$driver = $driver;

        if ($driver === 'mysql') {
            $cfg = Bootstrap::$config['mysql'] ?? [];
            $dsn = sprintf(
                'mysql:host=%s;port=%d;dbname=%s;charset=%s',
                $cfg['host'] ?? '127.0.0.1',
                (int)($cfg['port'] ?? 3306),
                $cfg['database'] ?? 'bookly',
                $cfg['charset'] ?? 'utf8mb4'
            );
            $pdo = new PDO($dsn, (string)($cfg['username'] ?? ''), (string)($cfg['password'] ?? ''), [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
            ]);
        } else {
            $path = Bootstrap::$config['sqlite_path'] ?: Bootstrap::storagePath('bookly.sqlite');
            $dir = dirname($path);
            if (!is_dir($dir)) {
                @mkdir($dir, 0750, true);
            }
            $pdo = new PDO('sqlite:' . $path, null, null, [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            ]);
            $pdo->exec('PRAGMA foreign_keys = ON;');
            $pdo->exec('PRAGMA journal_mode = WAL;');
            $pdo->exec('PRAGMA busy_timeout = 5000;');
        }

        self::$pdo = $pdo;
        self::ensureSchema();
        return self::$pdo;
    }

    public static function reset(): void
    {
        self::$pdo = null;
    }

    public static function driver(): string
    {
        return self::$driver;
    }

    private static function ensureSchema(): void
    {
        $pdo = self::$pdo;
        if ($pdo === null) {
            return;
        }

        // Prüfen, ob settings-Tabelle existiert
        $exists = false;
        if (self::$driver === 'mysql') {
            $stmt = $pdo->query("SHOW TABLES LIKE 'settings'");
            $exists = (bool)$stmt->fetchColumn();
        } else {
            $stmt = $pdo->query("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'");
            $exists = (bool)$stmt->fetchColumn();
        }

        if (!$exists) {
            $schemaFile = Bootstrap::$rootDir . '/database/schema.' . (self::$driver === 'mysql' ? 'mysql' : 'sqlite') . '.sql';
            if (!is_file($schemaFile)) {
                throw new RuntimeException('Datenbank-Schema nicht gefunden: ' . $schemaFile);
            }
            $sql = file_get_contents($schemaFile);
            if ($sql === false) {
                throw new RuntimeException('Datenbank-Schema konnte nicht gelesen werden.');
            }

            // Kommentarzeilen entfernen und Statements einzeln ausführen (kompatibel mit SQLite & MySQL)
            $cleanSql = preg_replace('/^\s*--.*$/m', '', $sql) ?? $sql;
            $statements = array_filter(
                array_map('trim', preg_split('/;\s*(?:\r?\n|$)/', $cleanSql) ?: []),
                static fn(string $s): bool => $s !== ''
            );
            foreach ($statements as $statement) {
                $pdo->exec($statement);
            }

            // Standard-Einstellungen setzen
            self::setSetting('site_name', 'Bookly – Privates Lesezimmer');
            self::setSetting('allow_access_requests', '0');
            self::setSetting('registration_mode', 'closed');
            self::setSetting('default_upload_visibility', 'private');
            self::setSetting('schema_version', '7');
        }

        self::migrateSchema($pdo);
    }

    private static function migrateSchema(PDO $pdo): void
    {
        $hasShareToken = false;
        if (self::$driver === 'mysql') {
            $stmt = $pdo->query("SHOW COLUMNS FROM books LIKE 'share_token'");
            $hasShareToken = (bool)$stmt->fetch();
        } else {
            $stmt = $pdo->query('PRAGMA table_info(books)');
            foreach ($stmt->fetchAll() as $col) {
                if (($col['name'] ?? '') === 'share_token') {
                    $hasShareToken = true;
                    break;
                }
            }
        }

        if (!$hasShareToken) {
            if (self::$driver === 'mysql') {
                $pdo->exec('ALTER TABLE books ADD COLUMN share_token VARCHAR(64) NULL UNIQUE AFTER visibility');
            } else {
                $pdo->exec('ALTER TABLE books ADD COLUMN share_token TEXT');
                $pdo->exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_books_share_token ON books(share_token)');
            }
            self::setSetting('schema_version', '2');
        }

        // Migration v3: Weitester Lesestand (Kindle-Prinzip) in user_book_state
        $hasMaxProgress = false;
        if (self::$driver === 'mysql') {
            $stmt = $pdo->query("SHOW COLUMNS FROM user_book_state LIKE 'max_progress'");
            $hasMaxProgress = (bool)$stmt->fetch();
        } else {
            $stmt = $pdo->query('PRAGMA table_info(user_book_state)');
            foreach ($stmt->fetchAll() as $col) {
                if (($col['name'] ?? '') === 'max_progress') {
                    $hasMaxProgress = true;
                    break;
                }
            }
        }

        if (!$hasMaxProgress) {
            if (self::$driver === 'mysql') {
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN max_chapter_index INT NOT NULL DEFAULT 0 AFTER progress');
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN max_char_offset INT NOT NULL DEFAULT 0 AFTER max_chapter_index');
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN max_pdf_page INT NOT NULL DEFAULT 1 AFTER max_char_offset');
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN max_progress DOUBLE NOT NULL DEFAULT 0.0 AFTER max_pdf_page');
            } else {
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN max_chapter_index INTEGER NOT NULL DEFAULT 0');
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN max_char_offset INTEGER NOT NULL DEFAULT 0');
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN max_pdf_page INTEGER NOT NULL DEFAULT 1');
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN max_progress REAL NOT NULL DEFAULT 0.0');
            }
            $pdo->exec(
                'UPDATE user_book_state
                 SET max_chapter_index = chapter_index,
                     max_char_offset = char_offset,
                     max_pdf_page = pdf_page,
                     max_progress = progress'
            );
            self::setSetting('schema_version', '3');
        }

        // Migration v4: Lesezeichen (bookmarks), Lese-Sitzungen (reading_sessions) & Buch-Reflexion
        $hasReflection = false;
        if (self::$driver === 'mysql') {
            $stmt = $pdo->query("SHOW COLUMNS FROM user_book_state LIKE 'reflection'");
            $hasReflection = (bool)$stmt->fetch();
        } else {
            $stmt = $pdo->query('PRAGMA table_info(user_book_state)');
            foreach ($stmt->fetchAll() as $col) {
                if (($col['name'] ?? '') === 'reflection') {
                    $hasReflection = true;
                    break;
                }
            }
        }
        if (!$hasReflection) {
            if (self::$driver === 'mysql') {
                $pdo->exec('ALTER TABLE user_book_state ADD COLUMN reflection TEXT NULL AFTER finished_at');
            } else {
                $pdo->exec("ALTER TABLE user_book_state ADD COLUMN reflection TEXT NOT NULL DEFAULT ''");
            }
        }

        if (self::$driver === 'mysql') {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS bookmarks (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    user_id INT NOT NULL,
                    book_id INT NOT NULL,
                    chapter_index INT NOT NULL DEFAULT 0,
                    char_offset INT NOT NULL DEFAULT 0,
                    label VARCHAR(160) NOT NULL DEFAULT '',
                    excerpt VARCHAR(280) NOT NULL DEFAULT '',
                    created_at DATETIME NOT NULL,
                    INDEX idx_bookmarks_user_book (user_id, book_id, chapter_index),
                    CONSTRAINT fk_bm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    CONSTRAINT fk_bm_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS reading_sessions (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    user_id INT NOT NULL,
                    book_id INT NOT NULL,
                    date_key VARCHAR(10) NOT NULL,
                    duration_sec INT NOT NULL DEFAULT 0,
                    words_read INT NOT NULL DEFAULT 0,
                    wpm INT NOT NULL DEFAULT 0,
                    started_at DATETIME NOT NULL,
                    ended_at DATETIME NOT NULL,
                    INDEX idx_reading_sessions_user_date (user_id, date_key),
                    INDEX idx_reading_sessions_user_book (user_id, book_id),
                    CONSTRAINT fk_rs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    CONSTRAINT fk_rs_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
        } else {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS bookmarks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    book_id INTEGER NOT NULL,
                    chapter_index INTEGER NOT NULL DEFAULT 0,
                    char_offset INTEGER NOT NULL DEFAULT 0,
                    label TEXT NOT NULL DEFAULT '',
                    excerpt TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                )
            ");
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS reading_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    book_id INTEGER NOT NULL,
                    date_key TEXT NOT NULL,
                    duration_sec INTEGER NOT NULL DEFAULT 0,
                    words_read INTEGER NOT NULL DEFAULT 0,
                    wpm INTEGER NOT NULL DEFAULT 0,
                    started_at TEXT NOT NULL,
                    ended_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                )
            ");
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_bookmarks_user_book ON bookmarks(user_id, book_id, chapter_index)');
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_reading_sessions_user_date ON reading_sessions(user_id, date_key)');
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_reading_sessions_user_book ON reading_sessions(user_id, book_id)');
        }

        // Migration v5: Ausführliches Roman-Feedback (book_feedback) & Index für geteilte Markierungen
        if (self::$driver === 'mysql') {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS book_feedback (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    user_id INT NOT NULL,
                    book_id INT NOT NULL,
                    overall_rating TINYINT NOT NULL DEFAULT 0,
                    would_read_similar TINYINT NOT NULL DEFAULT 0,
                    pacing_pref VARCHAR(20) NOT NULL DEFAULT 'just_right',
                    writing_style_rating TINYINT NOT NULL DEFAULT 0,
                    characters_rating TINYINT NOT NULL DEFAULT 0,
                    plot_rating TINYINT NOT NULL DEFAULT 0,
                    atmosphere_rating TINYINT NOT NULL DEFAULT 0,
                    ending_rating TINYINT NOT NULL DEFAULT 0,
                    emotional_impact TINYINT NOT NULL DEFAULT 0,
                    tone_tags_json TEXT NOT NULL,
                    loved_elements_json TEXT NOT NULL,
                    disliked_elements_json TEXT NOT NULL,
                    favorite_moment TEXT NOT NULL,
                    wish_for_next TEXT NOT NULL,
                    general_notes TEXT NOT NULL,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL,
                    UNIQUE KEY uq_book_feedback_user_book (user_id, book_id),
                    INDEX idx_book_feedback_user (user_id, updated_at),
                    CONSTRAINT fk_fb_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    CONSTRAINT fk_fb_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
        } else {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS book_feedback (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    book_id INTEGER NOT NULL,
                    overall_rating INTEGER NOT NULL DEFAULT 0,
                    would_read_similar INTEGER NOT NULL DEFAULT 0,
                    pacing_pref TEXT NOT NULL DEFAULT 'just_right',
                    writing_style_rating INTEGER NOT NULL DEFAULT 0,
                    characters_rating INTEGER NOT NULL DEFAULT 0,
                    plot_rating INTEGER NOT NULL DEFAULT 0,
                    atmosphere_rating INTEGER NOT NULL DEFAULT 0,
                    ending_rating INTEGER NOT NULL DEFAULT 0,
                    emotional_impact INTEGER NOT NULL DEFAULT 0,
                    tone_tags_json TEXT NOT NULL DEFAULT '[]',
                    loved_elements_json TEXT NOT NULL DEFAULT '[]',
                    disliked_elements_json TEXT NOT NULL DEFAULT '[]',
                    favorite_moment TEXT NOT NULL DEFAULT '',
                    wish_for_next TEXT NOT NULL DEFAULT '',
                    general_notes TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE(user_id, book_id),
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                )
            ");
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_book_feedback_user ON book_feedback(user_id, updated_at)');
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_highlights_book_chapter ON highlights(book_id, chapter_index)');
        }

        // Migration v6: Versandhistorie für „An Kindle senden“
        if (self::$driver === 'mysql') {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS kindle_sends (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    user_id INT NOT NULL,
                    book_id INT NOT NULL,
                    device_name VARCHAR(80) NOT NULL DEFAULT '',
                    target_email VARCHAR(190) NOT NULL,
                    sent_format VARCHAR(20) NOT NULL,
                    file_size BIGINT NOT NULL DEFAULT 0,
                    status VARCHAR(12) NOT NULL DEFAULT 'sent',
                    error_message VARCHAR(500) NOT NULL DEFAULT '',
                    created_at DATETIME NOT NULL,
                    INDEX idx_kindle_sends_user_book (user_id, book_id, created_at),
                    INDEX idx_kindle_sends_user_rate (user_id, created_at),
                    CONSTRAINT fk_ks_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    CONSTRAINT fk_ks_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
        } else {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS kindle_sends (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    book_id INTEGER NOT NULL,
                    device_name TEXT NOT NULL DEFAULT '',
                    target_email TEXT NOT NULL,
                    sent_format TEXT NOT NULL,
                    file_size INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'sent',
                    error_message TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                )
            ");
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_kindle_sends_user_book ON kindle_sends(user_id, book_id, created_at)');
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_kindle_sends_user_rate ON kindle_sends(user_id, created_at)');
        }

        // Migration v7: Upload-Anfragen, Lesekreise (Gruppen) & Kindle-Katalog-Felder
        $hasUploadReq = self::hasColumn($pdo, 'users', 'upload_requested_at');
        if (!$hasUploadReq) {
            if (self::$driver === 'mysql') {
                $pdo->exec('ALTER TABLE users ADD COLUMN upload_requested_at DATETIME NULL AFTER can_upload');
                $pdo->exec("ALTER TABLE users ADD COLUMN upload_request_note VARCHAR(300) NOT NULL DEFAULT '' AFTER upload_requested_at");
            } else {
                $pdo->exec('ALTER TABLE users ADD COLUMN upload_requested_at TEXT');
                $pdo->exec("ALTER TABLE users ADD COLUMN upload_request_note TEXT NOT NULL DEFAULT ''");
            }
        }

        $hasExternalAsin = self::hasColumn($pdo, 'books', 'external_asin');
        if (!$hasExternalAsin) {
            if (self::$driver === 'mysql') {
                $pdo->exec("ALTER TABLE books ADD COLUMN external_asin VARCHAR(32) NOT NULL DEFAULT '' AFTER tags_json");
                $pdo->exec("ALTER TABLE books ADD COLUMN external_url VARCHAR(500) NOT NULL DEFAULT '' AFTER external_asin");
            } else {
                $pdo->exec("ALTER TABLE books ADD COLUMN external_asin TEXT NOT NULL DEFAULT ''");
                $pdo->exec("ALTER TABLE books ADD COLUMN external_url TEXT NOT NULL DEFAULT ''");
            }
        }

        if (self::$driver === 'mysql') {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS reading_groups (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    name VARCHAR(120) NOT NULL UNIQUE,
                    description VARCHAR(255) NOT NULL DEFAULT '',
                    created_by INT NOT NULL,
                    created_at DATETIME NOT NULL,
                    CONSTRAINT fk_rg_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS reading_group_members (
                    group_id INT NOT NULL,
                    user_id INT NOT NULL,
                    created_at DATETIME NOT NULL,
                    PRIMARY KEY (group_id, user_id),
                    INDEX idx_rgm_user (user_id),
                    CONSTRAINT fk_rgm_group FOREIGN KEY (group_id) REFERENCES reading_groups(id) ON DELETE CASCADE,
                    CONSTRAINT fk_rgm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS book_group_shares (
                    book_id INT NOT NULL,
                    group_id INT NOT NULL,
                    created_at DATETIME NOT NULL,
                    PRIMARY KEY (book_id, group_id),
                    INDEX idx_bgs_group (group_id),
                    CONSTRAINT fk_bgs_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
                    CONSTRAINT fk_bgs_group FOREIGN KEY (group_id) REFERENCES reading_groups(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
        } else {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS reading_groups (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    description TEXT NOT NULL DEFAULT '',
                    created_by INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
                )
            ");
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS reading_group_members (
                    group_id INTEGER NOT NULL,
                    user_id INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (group_id, user_id),
                    FOREIGN KEY (group_id) REFERENCES reading_groups(id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                )
            ");
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS book_group_shares (
                    book_id INTEGER NOT NULL,
                    group_id INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (book_id, group_id),
                    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
                    FOREIGN KEY (group_id) REFERENCES reading_groups(id) ON DELETE CASCADE
                )
            ");
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_rgm_user ON reading_group_members(user_id)');
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_bgs_group ON book_group_shares(group_id)');
        }

        // Abwärtskompatible Initialisierung von registration_mode & default_upload_visibility
        if (self::getSetting('registration_mode', '') === '') {
            $legacy = self::getSetting('allow_access_requests', '0') === '1';
            self::setSetting('registration_mode', $legacy ? 'approval' : 'closed');
        }
        if (self::getSetting('default_upload_visibility', '') === '') {
            self::setSetting('default_upload_visibility', 'private');
        }

        self::setSetting('schema_version', '7');

        // Migration v8: Automatische System-Tags ('Amazon' für Kindle-Bücher, 'KI-generiert' für Patrick Jung)
        if ((int)self::getSetting('schema_version_applied', '0') < 8) {
            $rows = $pdo->query('SELECT id, format, author, external_asin, external_url, tags_json FROM books')->fetchAll();
            $upd = $pdo->prepare('UPDATE books SET tags_json = ? WHERE id = ?');
            foreach ($rows as $r) {
                $existing = json_decode((string)($r['tags_json'] ?? '[]'), true);
                if (!is_array($existing)) {
                    $existing = [];
                }
                $next = \Bookly\Services\TagService::applySystemTags($existing, $r);
                if ($next !== $existing) {
                    $upd->execute([json_encode($next, JSON_UNESCAPED_UNICODE), (int)$r['id']]);
                }
            }
            self::setSetting('schema_version_applied', '8');
            self::setSetting('schema_version', '8');
        }
    }

    private static function hasColumn(PDO $pdo, string $table, string $column): bool
    {
        if (self::$driver === 'mysql') {
            $stmt = $pdo->query("SHOW COLUMNS FROM `{$table}` LIKE " . $pdo->quote($column));
            return (bool)$stmt->fetch();
        }
        $stmt = $pdo->query("PRAGMA table_info({$table})");
        foreach ($stmt->fetchAll() as $col) {
            if (($col['name'] ?? '') === $column) {
                return true;
            }
        }
        return false;
    }

    public static function getSetting(string $key, string $default = ''): string
    {
        $col = self::$driver === 'mysql' ? '`key`' : '"key"';
        $stmt = self::pdo()->prepare("SELECT value FROM settings WHERE {$col} = ?");
        $stmt->execute([$key]);
        $val = $stmt->fetchColumn();
        return $val === false ? $default : (string)$val;
    }

    public static function setSetting(string $key, string $value): void
    {
        $now = Bootstrap::now();
        if (self::$driver === 'mysql') {
            $stmt = self::pdo()->prepare(
                'INSERT INTO settings (`key`, value, updated_at) VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)'
            );
            $stmt->execute([$key, $value, $now]);
        } else {
            $stmt = self::pdo()->prepare(
                'INSERT INTO settings ("key", value, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT("key") DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
            );
            $stmt->execute([$key, $value, $now]);
        }
    }
}
