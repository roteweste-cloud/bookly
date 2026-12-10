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
            self::setSetting('schema_version', '2');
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
