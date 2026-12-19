<?php
declare(strict_types=1);

namespace Bookly;

final class Auth
{
    private const REMEMBER_COOKIE = 'BOOKLY_REM';
    private const REMEMBER_DAYS = 30;
    private static ?array $cachedUser = null;
    private static bool $loaded = false;

    public static function csrfToken(): string
    {
        if (empty($_SESSION['csrf_token'])) {
            $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
        }
        return (string)$_SESSION['csrf_token'];
    }

    public static function verifyCsrf(): void
    {
        $method = Http::method();
        if (in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) {
            return;
        }
        $header = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['_csrf'] ?? '');
        $expected = $_SESSION['csrf_token'] ?? '';
        if (!is_string($header) || $expected === '' || !hash_equals($expected, $header)) {
            Http::error('Ungültiges oder abgelaufenes Sicherheitstoken (CSRF). Bitte Seite neu laden.', 403);
        }
    }

    public static function hasAnyUsers(): bool
    {
        $count = (int)Database::pdo()->query('SELECT COUNT(*) FROM users')->fetchColumn();
        return $count > 0;
    }

    public static function currentUser(): ?array
    {
        if (self::$loaded) {
            return self::$cachedUser;
        }
        self::$loaded = true;

        $userId = $_SESSION['user_id'] ?? null;
        if ($userId === null) {
            $userId = self::attemptRememberLogin();
        }
        if ($userId === null) {
            return null;
        }

        $stmt = Database::pdo()->prepare(
            'SELECT id, username, email, display_name, role, status, can_upload,
                    upload_requested_at, upload_request_note, preferences_json, created_at, last_login_at
             FROM users WHERE id = ?'
        );
        $stmt->execute([(int)$userId]);
        $user = $stmt->fetch();

        if (!$user || $user['status'] !== 'active') {
            self::logout();
            return null;
        }

        $user['id'] = (int)$user['id'];
        $user['can_upload'] = (int)$user['can_upload'] === 1;
        $user['upload_requested_at'] = $user['upload_requested_at'] ?: null;
        $user['upload_request_note'] = (string)($user['upload_request_note'] ?? '');
        $user['preferences'] = json_decode((string)$user['preferences_json'], true) ?: [];
        unset($user['preferences_json']);

        self::$cachedUser = $user;
        return $user;
    }

    public static function requireUser(): array
    {
        $user = self::currentUser();
        if ($user === null) {
            Http::error('Anmeldung erforderlich.', 401);
        }
        return $user;
    }

    public static function requireAdmin(): array
    {
        $user = self::requireUser();
        if ($user['role'] !== 'admin') {
            Http::error('Nur Administratoren haben Zugriff auf diesen Bereich.', 403);
        }
        return $user;
    }

    public static function loginUser(int $userId, bool $remember = false): void
    {
        if (session_status() === PHP_SESSION_ACTIVE) {
            session_regenerate_id(true);
        }
        $_SESSION['user_id'] = $userId;
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
        self::$loaded = false;
        self::$cachedUser = null;

        Database::pdo()->prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
            ->execute([Bootstrap::now(), $userId]);

        if ($remember) {
            self::issueRememberToken($userId);
        }
    }

    public static function logout(): void
    {
        if (!empty($_COOKIE[self::REMEMBER_COOKIE])) {
            $parts = explode(':', (string)$_COOKIE[self::REMEMBER_COOKIE], 2);
            if (count($parts) === 2) {
                Database::pdo()->prepare('DELETE FROM remember_tokens WHERE selector = ?')
                    ->execute([$parts[0]]);
            }
            self::clearRememberCookie();
        }

        $_SESSION = [];
        if (session_status() === PHP_SESSION_ACTIVE) {
            session_regenerate_id(true);
        }
        self::$loaded = true;
        self::$cachedUser = null;
    }

    public static function checkRateLimit(string $username = ''): void
    {
        $ip = Http::clientIp();
        $cutoff = gmdate('Y-m-d H:i:s', time() - 900); // 15 Minuten
        $stmt = Database::pdo()->prepare(
            'SELECT COUNT(*) FROM login_attempts WHERE ip_address = ? AND attempted_at >= ?'
        );
        $stmt->execute([$ip, $cutoff]);
        if ((int)$stmt->fetchColumn() >= 12) {
            Http::error('Zu viele Anmeldeversuche. Bitte warte einige Minuten.', 429);
        }
    }

    public static function recordFailedAttempt(string $username = ''): void
    {
        $pdo = Database::pdo();
        $pdo->prepare('INSERT INTO login_attempts (ip_address, username, attempted_at) VALUES (?, ?, ?)')
            ->execute([Http::clientIp(), substr($username, 0, 80), Bootstrap::now()]);

        // Alte Einträge aufräumen
        $cutoff = gmdate('Y-m-d H:i:s', time() - 86400);
        $pdo->prepare('DELETE FROM login_attempts WHERE attempted_at < ?')->execute([$cutoff]);
    }

    public static function clearFailedAttempts(): void
    {
        Database::pdo()->prepare('DELETE FROM login_attempts WHERE ip_address = ?')
            ->execute([Http::clientIp()]);
    }

    public static function canAccessBook(array $user, array $book): bool
    {
        if ($user['role'] === 'admin') {
            return true;
        }
        if ((int)$book['owner_id'] === (int)$user['id']) {
            return true;
        }
        if (($book['visibility'] ?? 'private') === 'all') {
            return true;
        }
        if (($book['visibility'] ?? 'private') === 'selected') {
            $pdo = Database::pdo();
            $stmt = $pdo->prepare(
                'SELECT 1 FROM book_shares WHERE book_id = ? AND user_id = ?
                 UNION ALL
                 SELECT 1 FROM book_group_shares bgs
                 JOIN reading_group_members rgm ON rgm.group_id = bgs.group_id
                 WHERE bgs.book_id = ? AND rgm.user_id = ?
                 LIMIT 1'
            );
            $stmt->execute([(int)$book['id'], (int)$user['id'], (int)$book['id'], (int)$user['id']]);
            return (bool)$stmt->fetchColumn();
        }
        return false;
    }

    /**
     * Erzeugt die SQL-WHERE-Bedingung für alle einem Nutzer zugänglichen Bücher (inkl. Lesekreise).
     */
    public static function accessibleBooksSql(string $alias, string $pAdmin, string $pUidOwner, string $pUidDirect, string $pUidGroup): string
    {
        return "(
            {$pAdmin} = 1
            OR {$alias}.owner_id = {$pUidOwner}
            OR {$alias}.visibility = 'all'
            OR ({$alias}.visibility = 'selected' AND (
                EXISTS (SELECT 1 FROM book_shares bs WHERE bs.book_id = {$alias}.id AND bs.user_id = {$pUidDirect})
                OR EXISTS (
                    SELECT 1 FROM book_group_shares bgs
                    JOIN reading_group_members rgm ON rgm.group_id = bgs.group_id
                    WHERE bgs.book_id = {$alias}.id AND rgm.user_id = {$pUidGroup}
                )
            ))
        )";
    }

    public static function canEditBook(array $user, array $book): bool
    {
        return $user['role'] === 'admin' || (int)$book['owner_id'] === (int)$user['id'];
    }

    private static function issueRememberToken(int $userId): void
    {
        $selector = bin2hex(random_bytes(16));
        $validator = bin2hex(random_bytes(32));
        $hash = hash('sha256', $validator);
        $expiresTs = time() + (self::REMEMBER_DAYS * 86400);
        $expiresAt = gmdate('Y-m-d H:i:s', $expiresTs);
        $ua = substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 250);

        Database::pdo()->prepare(
            'INSERT INTO remember_tokens (user_id, selector, token_hash, user_agent, expires_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?)'
        )->execute([$userId, $selector, $hash, $ua, $expiresAt, Bootstrap::now()]);

        $cookiePath = Bootstrap::$basePath === '' ? '/' : Bootstrap::$basePath . '/';
        setcookie(self::REMEMBER_COOKIE, $selector . ':' . $validator, [
            'expires' => $expiresTs,
            'path' => $cookiePath,
            'secure' => Bootstrap::isHttps(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    }

    private static function attemptRememberLogin(): ?int
    {
        $raw = $_COOKIE[self::REMEMBER_COOKIE] ?? '';
        if (!is_string($raw) || !str_contains($raw, ':')) {
            return null;
        }
        [$selector, $validator] = explode(':', $raw, 2);
        if ($selector === '' || $validator === '') {
            return null;
        }

        $stmt = Database::pdo()->prepare(
            'SELECT id, user_id, token_hash, expires_at FROM remember_tokens WHERE selector = ?'
        );
        $stmt->execute([$selector]);
        $row = $stmt->fetch();

        if (!$row || $row['expires_at'] < Bootstrap::now()) {
            self::clearRememberCookie();
            return null;
        }

        if (!hash_equals((string)$row['token_hash'], hash('sha256', $validator))) {
            Database::pdo()->prepare('DELETE FROM remember_tokens WHERE id = ?')->execute([(int)$row['id']]);
            self::clearRememberCookie();
            return null;
        }

        // Token rotieren
        Database::pdo()->prepare('DELETE FROM remember_tokens WHERE id = ?')->execute([(int)$row['id']]);
        $userId = (int)$row['user_id'];
        $_SESSION['user_id'] = $userId;
        self::issueRememberToken($userId);
        return $userId;
    }

    private static function clearRememberCookie(): void
    {
        $cookiePath = Bootstrap::$basePath === '' ? '/' : Bootstrap::$basePath . '/';
        setcookie(self::REMEMBER_COOKIE, '', [
            'expires' => time() - 3600,
            'path' => $cookiePath,
            'secure' => Bootstrap::isHttps(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    }
}
