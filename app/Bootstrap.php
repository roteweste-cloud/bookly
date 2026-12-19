<?php
declare(strict_types=1);

namespace Bookly;

final class Bootstrap
{
    public static string $rootDir;
    public static array $config = [];
    public static string $basePath = '';

    public static function init(string $rootDir, bool $isHttp = true): void
    {
        self::$rootDir = rtrim($rootDir, '/\\');

        // PSR-4-artiger Autoloader für Bookly\*
        spl_autoload_register(static function (string $class): void {
            $prefix = 'Bookly\\';
            if (!str_starts_with($class, $prefix)) {
                return;
            }
            $relative = substr($class, strlen($prefix));
            $file = self::$rootDir . '/app/' . str_replace('\\', '/', $relative) . '.php';
            if (is_file($file)) {
                require_once $file;
            }
        });

        // Standard-Konfiguration laden + optional config.php mergen
        $defaults = [
            'db_driver' => 'sqlite',
            'sqlite_path' => null,
            'mysql' => [
                'host' => '127.0.0.1',
                'port' => 3306,
                'database' => 'bookly',
                'username' => 'bookly_user',
                'password' => '',
                'charset' => 'utf8mb4',
            ],
            'storage_path' => self::$rootDir . '/storage',
            'taste_profile_dir' => null,
            'max_upload_bytes' => 64 * 1024 * 1024,
            'debug' => false,
            'mail' => [
                'driver' => null,
                'from_email' => null,
                'from_name' => null,
                'smtp_host' => null,
                'smtp_port' => null,
                'smtp_encryption' => null,
                'smtp_user' => null,
                'smtp_pass' => null,
                'max_attachment_mb' => null,
            ],
        ];

        $configFile = self::$rootDir . '/config.php';
        if (is_file($configFile)) {
            $userConfig = require $configFile;
            if (is_array($userConfig)) {
                $defaults = array_replace_recursive($defaults, $userConfig);
            }
        }
        self::$config = $defaults;

        date_default_timezone_set('UTC');
        mb_internal_encoding('UTF-8');

        // Speicherverzeichnisse sicherstellen
        $storage = self::storagePath();
        foreach ([$storage, "$storage/books", "$storage/covers", "$storage/tmp", self::tasteProfileDir()] as $dir) {
            if (!is_dir($dir)) {
                @mkdir($dir, 0750, true);
            }
        }

        if ($isHttp) {
            $scriptDir = str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/index.php'));
            self::$basePath = ($scriptDir === '/' || $scriptDir === '.') ? '' : rtrim($scriptDir, '/');

            self::sendSecurityHeaders();
            self::startSession();
        }
    }

    public static function storagePath(string $sub = ''): string
    {
        $base = rtrim((string)(self::$config['storage_path'] ?? (self::$rootDir . '/storage')), '/\\');
        return $sub === '' ? $base : $base . '/' . ltrim($sub, '/\\');
    }

    public static function tasteProfileDir(): string
    {
        $custom = trim((string)(self::$config['taste_profile_dir'] ?? ''));
        if ($custom !== '') {
            return rtrim($custom, '/\\');
        }
        return self::storagePath('taste-profiles');
    }

    public static function now(): string
    {
        return gmdate('Y-m-d H:i:s');
    }

    public static function uuid(): string
    {
        $data = random_bytes(16);
        $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
        $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
    }

    public static function isHttps(): bool
    {
        if (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') {
            return true;
        }
        if (($_SERVER['SERVER_PORT'] ?? null) == 443) {
            return true;
        }
        if (strtolower($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https') {
            return true;
        }
        return false;
    }

    private static function sendSecurityHeaders(): void
    {
        if (headers_sent()) {
            return;
        }
        header('X-Robots-Tag: noindex, nofollow, noarchive');
        header('X-Content-Type-Options: nosniff');
        header('X-Frame-Options: SAMEORIGIN');
        header('Referrer-Policy: strict-origin-when-cross-origin');
    }

    private static function startSession(): void
    {
        if (session_status() === PHP_SESSION_ACTIVE) {
            return;
        }
        $cookiePath = self::$basePath === '' ? '/' : self::$basePath . '/';
        session_name('BOOKLY_SESS');
        session_set_cookie_params([
            'lifetime' => 0,
            'path' => $cookiePath,
            'domain' => '',
            'secure' => self::isHttps(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        ini_set('session.use_strict_mode', '1');
        ini_set('session.use_only_cookies', '1');
        session_start();
    }
}
