<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;

final class AuthController
{
    public static function getRegistrationMode(): string
    {
        $mode = Database::getSetting('registration_mode', '');
        if (in_array($mode, ['closed', 'approval', 'open'], true)) {
            return $mode;
        }
        return Database::getSetting('allow_access_requests', '0') === '1' ? 'approval' : 'closed';
    }

    public static function status(): never
    {
        $needsSetup = !Auth::hasAnyUsers();
        $user = $needsSetup ? null : Auth::currentUser();
        $regMode = self::getRegistrationMode();
        $pendingApprovals = 0;
        if ($user && $user['role'] === 'admin') {
            $pendingApprovals = (int)Database::pdo()->query(
                "SELECT COUNT(*) FROM users WHERE status = 'pending' OR (status = 'active' AND can_upload = 0 AND upload_requested_at IS NOT NULL)"
            )->fetchColumn();
        }
        Http::json([
            'needs_setup' => $needsSetup,
            'site_name' => Database::getSetting('site_name', 'Bookly – Privates Lesezimmer'),
            'registration_mode' => $regMode,
            'allow_access_requests' => $regMode === 'approval',
            'default_upload_visibility' => Database::getSetting('default_upload_visibility', 'private'),
            'pending_approvals_count' => $pendingApprovals,
            'csrf_token' => Auth::csrfToken(),
            'user' => $user,
        ]);
    }

    public static function setup(): never
    {
        if (Auth::hasAnyUsers()) {
            Http::error('Die Ersteinrichtung wurde bereits abgeschlossen.', 403);
        }

        $body = Http::jsonBody();
        $username = trim((string)($body['username'] ?? ''));
        $displayName = trim((string)($body['display_name'] ?? $username));
        $email = trim((string)($body['email'] ?? ''));
        $password = (string)($body['password'] ?? '');
        $siteName = trim((string)($body['site_name'] ?? 'Bookly – Privates Lesezimmer'));

        if (!preg_match('/^[a-zA-Z0-9._-]{3,40}$/', $username)) {
            Http::error('Benutzername muss 3–40 Zeichen lang sein (Buchstaben, Zahlen, ., _, -).', 422);
        }
        if (mb_strlen($password) < 8) {
            Http::error('Das Passwort muss mindestens 8 Zeichen lang sein.', 422);
        }
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Http::error('Bitte eine gültige E-Mail-Adresse eingeben.', 422);
        }

        $pdo = Database::pdo();
        $now = Bootstrap::now();
        $stmt = $pdo->prepare(
            'INSERT INTO users (username, email, display_name, password_hash, role, status, can_upload, preferences_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)'
        );
        $stmt->execute([
            $username,
            $email !== '' ? $email : null,
            $displayName !== '' ? $displayName : $username,
            password_hash($password, PASSWORD_DEFAULT),
            'admin',
            'active',
            '{}',
            $now,
        ]);

        $userId = (int)$pdo->lastInsertId();
        if ($siteName !== '') {
            Database::setSetting('site_name', mb_substr($siteName, 0, 80));
        }

        Auth::loginUser($userId, true);
        Http::json([
            'ok' => true,
            'user' => Auth::currentUser(),
            'csrf_token' => Auth::csrfToken(),
            'site_name' => Database::getSetting('site_name', 'Bookly – Privates Lesezimmer'),
        ], 201);
    }

    public static function login(): never
    {
        Auth::checkRateLimit();
        $body = Http::jsonBody();
        $identifier = trim((string)($body['username'] ?? ''));
        $password = (string)($body['password'] ?? '');
        $remember = !empty($body['remember']);

        if ($identifier === '' || $password === '') {
            Http::error('Bitte Benutzername und Passwort eingeben.', 422);
        }

        $stmt = Database::pdo()->prepare(
            'SELECT id, username, password_hash, status FROM users WHERE username = ? OR email = ? LIMIT 1'
        );
        $stmt->execute([$identifier, $identifier]);
        $row = $stmt->fetch();

        if (!$row || !password_verify($password, (string)$row['password_hash'])) {
            Auth::recordFailedAttempt($identifier);
            Http::error('Benutzername oder Passwort ist nicht korrekt.', 401);
        }

        if ($row['status'] === 'pending') {
            Http::error('Dein Konto wartet noch auf die Freischaltung durch den Administrator.', 403);
        }
        if ($row['status'] !== 'active') {
            Http::error('Dieses Konto ist derzeit deaktiviert.', 403);
        }

        Auth::clearFailedAttempts();
        Auth::loginUser((int)$row['id'], $remember);

        Http::json([
            'ok' => true,
            'user' => Auth::currentUser(),
            'csrf_token' => Auth::csrfToken(),
        ]);
    }

    public static function logout(): never
    {
        Auth::logout();
        Http::json(['ok' => true, 'csrf_token' => Auth::csrfToken()]);
    }

    public static function checkInvite(string $token): never
    {
        $inv = self::findValidInvite($token);
        if ($inv === null) {
            Http::error('Dieser Einladungslink ist ungültig oder abgelaufen.', 404);
        }
        Http::json([
            'valid' => true,
            'note' => (string)$inv['note'],
            'can_upload' => (int)$inv['can_upload'] === 1,
            'expires_at' => (string)$inv['expires_at'],
        ]);
    }

    public static function acceptInvite(): never
    {
        Auth::checkRateLimit();
        $body = Http::jsonBody();
        $token = trim((string)($body['token'] ?? ''));
        $username = trim((string)($body['username'] ?? ''));
        $displayName = trim((string)($body['display_name'] ?? $username));
        $email = trim((string)($body['email'] ?? ''));
        $password = (string)($body['password'] ?? '');

        $inv = self::findValidInvite($token);
        if ($inv === null) {
            Http::error('Dieser Einladungslink ist ungültig oder bereits verwendet.', 404);
        }
        if (!preg_match('/^[a-zA-Z0-9._-]{3,40}$/', $username)) {
            Http::error('Benutzername muss 3–40 Zeichen lang sein (Buchstaben, Zahlen, ., _, -).', 422);
        }
        if (mb_strlen($password) < 8) {
            Http::error('Das Passwort muss mindestens 8 Zeichen lang sein.', 422);
        }
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Http::error('Bitte eine gültige E-Mail-Adresse eingeben.', 422);
        }

        $pdo = Database::pdo();
        $exists = $pdo->prepare('SELECT 1 FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)');
        $exists->execute([$username, $email !== '' ? $email : null]);
        if ($exists->fetchColumn()) {
            Http::error('Benutzername oder E-Mail ist bereits vergeben.', 409);
        }

        $now = Bootstrap::now();
        $pdo->beginTransaction();
        try {
            $pdo->prepare(
                'INSERT INTO users (username, email, display_name, password_hash, role, status, can_upload, preferences_json, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([
                $username,
                $email !== '' ? $email : null,
                $displayName !== '' ? $displayName : $username,
                password_hash($password, PASSWORD_DEFAULT),
                'reader',
                'active',
                (int)$inv['can_upload'],
                '{}',
                $now,
            ]);
            $userId = (int)$pdo->lastInsertId();

            $pdo->prepare('UPDATE invitations SET used_by = ?, used_at = ? WHERE id = ?')
                ->execute([$userId, $now, (int)$inv['id']]);
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Auth::loginUser($userId, true);
        Http::json([
            'ok' => true,
            'user' => Auth::currentUser(),
            'csrf_token' => Auth::csrfToken(),
        ], 201);
    }

    public static function register(): never
    {
        if (self::getRegistrationMode() !== 'open') {
            Http::error('Die offene Registrierung ist derzeit nicht aktiviert.', 403);
        }
        Auth::checkRateLimit();

        $body = Http::jsonBody();
        $username = trim((string)($body['username'] ?? ''));
        $displayName = trim((string)($body['display_name'] ?? $username));
        $email = trim((string)($body['email'] ?? ''));
        $password = (string)($body['password'] ?? '');

        if (!preg_match('/^[a-zA-Z0-9._-]{3,40}$/', $username)) {
            Http::error('Benutzername muss 3–40 Zeichen lang sein (Buchstaben, Zahlen, ., _, -).', 422);
        }
        if (mb_strlen($password) < 8) {
            Http::error('Das Passwort muss mindestens 8 Zeichen lang sein.', 422);
        }
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Http::error('Bitte eine gültige E-Mail-Adresse eingeben.', 422);
        }

        $pdo = Database::pdo();
        $exists = $pdo->prepare('SELECT 1 FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)');
        $exists->execute([$username, $email !== '' ? $email : null]);
        if ($exists->fetchColumn()) {
            Http::error('Benutzername oder E-Mail ist bereits vergeben.', 409);
        }

        // Neue Selbstregistrierungen starten sofort aktiv als Leser, aber ohne Upload-Recht (Admin-Freigabe)
        $pdo->prepare(
            'INSERT INTO users (username, email, display_name, password_hash, role, status, can_upload, preferences_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)'
        )->execute([
            $username,
            $email !== '' ? $email : null,
            $displayName !== '' ? $displayName : $username,
            password_hash($password, PASSWORD_DEFAULT),
            'reader',
            'active',
            '{}',
            Bootstrap::now(),
        ]);

        $userId = (int)$pdo->lastInsertId();
        Auth::loginUser($userId, true);

        Http::json([
            'ok' => true,
            'user' => Auth::currentUser(),
            'csrf_token' => Auth::csrfToken(),
        ], 201);
    }

    public static function requestAccess(): never
    {
        if (self::getRegistrationMode() !== 'approval') {
            Http::error('Zugangsanfragen sind derzeit nicht aktiviert.', 403);
        }
        Auth::checkRateLimit();

        $body = Http::jsonBody();
        $username = trim((string)($body['username'] ?? ''));
        $displayName = trim((string)($body['display_name'] ?? $username));
        $email = trim((string)($body['email'] ?? ''));
        $password = (string)($body['password'] ?? '');

        if (!preg_match('/^[a-zA-Z0-9._-]{3,40}$/', $username)) {
            Http::error('Benutzername muss 3–40 Zeichen lang sein (Buchstaben, Zahlen, ., _, -).', 422);
        }
        if (mb_strlen($password) < 8) {
            Http::error('Das Passwort muss mindestens 8 Zeichen lang sein.', 422);
        }
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Http::error('Bitte eine gültige E-Mail-Adresse eingeben.', 422);
        }

        $pdo = Database::pdo();
        $exists = $pdo->prepare('SELECT 1 FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)');
        $exists->execute([$username, $email !== '' ? $email : null]);
        if ($exists->fetchColumn()) {
            Http::error('Benutzername oder E-Mail ist bereits vergeben.', 409);
        }

        // Auch Zugangsanfragen starten ohne automatisches Upload-Recht
        $pdo->prepare(
            'INSERT INTO users (username, email, display_name, password_hash, role, status, can_upload, preferences_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)'
        )->execute([
            $username,
            $email !== '' ? $email : null,
            $displayName !== '' ? $displayName : $username,
            password_hash($password, PASSWORD_DEFAULT),
            'reader',
            'pending',
            '{}',
            Bootstrap::now(),
        ]);

        Http::json([
            'ok' => true,
            'message' => 'Deine Anfrage wurde gespeichert. Sobald der Administrator dein Konto freischaltet, kannst du dich anmelden.',
        ], 201);
    }

    public static function requestUploadPermission(): never
    {
        $user = Auth::requireUser();
        if ($user['role'] === 'admin' || $user['can_upload']) {
            Http::error('Du hast bereits die Berechtigung zum Hochladen von Büchern.', 422);
        }
        $body = Http::jsonBody();
        $note = mb_substr(trim((string)($body['note'] ?? '')), 0, 300);
        $now = Bootstrap::now();

        Database::pdo()->prepare(
            'UPDATE users SET upload_requested_at = ?, upload_request_note = ? WHERE id = ?'
        )->execute([$now, $note, $user['id']]);

        Http::json([
            'ok' => true,
            'upload_requested_at' => $now,
            'upload_request_note' => $note,
            'message' => 'Deine Anfrage für Upload-Rechte wurde an den Administrator gesendet.',
        ]);
    }

    public static function updatePreferences(): never
    {
        $user = Auth::requireUser();
        $body = Http::jsonBody();
        $prefs = $body['preferences'] ?? $body;
        if (!is_array($prefs)) {
            Http::error('Ungültige Einstellungen.', 422);
        }

        $allowedKeys = [
            'reader_theme', 'ui_theme', 'font_family', 'font_size', 'line_height',
            'margin_size', 'text_align', 'first_line_indent', 'paper_grain',
            'reading_mode', 'spread_mode', 'ink_color', 'page_turn_anim',
            'auto_zen', 'drop_caps', 'cover_aura', 'focus_mode',
            'letter_spacing', 'font_weight', 'measure_ch',
            'dimmer_level', 'warmth_level', 'haptic_turn', 'turn_sound',
            'volume_keys_turn', 'ambient_sound', 'ambient_volume',
            'footer_metric', 'personal_wpm', 'daily_goal_min',
            'auto_open_last', 'book_edge_indicator', 'reading_presets',
            'show_shared_highlights', 'spark_mode', 'paper_grain_level',
            'ui_mode', 'reader_theme_day', 'reader_theme_night',
            'ink_color_day', 'ink_color_night', 'auto_brightness',
        ];
        // Feste Wertelisten; das Nacht-Profil kennt nur dunkle Designs
        $inks = ['ink', 'sepia', 'graphite', 'midnight', 'forest'];
        $enums = [
            'ui_mode' => ['system', 'light', 'dark'],
            'reader_theme_day' => ['paper', 'warm', 'night', 'oled'],
            'reader_theme_night' => ['night', 'oled'],
            'ink_color_day' => $inks,
            'ink_color_night' => $inks,
        ];
        $merged = $user['preferences'];
        foreach ($allowedKeys as $k) {
            if (!array_key_exists($k, $prefs)) {
                continue;
            }
            if (isset($enums[$k]) && !in_array($prefs[$k], $enums[$k], true)) {
                continue;
            }
            $merged[$k] = $k === 'auto_brightness' ? (bool)$prefs[$k] : $prefs[$k];
        }

        Database::pdo()->prepare('UPDATE users SET preferences_json = ? WHERE id = ?')
            ->execute([json_encode($merged, JSON_UNESCAPED_UNICODE), $user['id']]);

        Http::json(['ok' => true, 'preferences' => $merged]);
    }

    public static function changePassword(): never
    {
        $user = Auth::requireUser();
        $body = Http::jsonBody();
        $current = (string)($body['current_password'] ?? '');
        $next = (string)($body['new_password'] ?? '');

        if (mb_strlen($next) < 8) {
            Http::error('Das neue Passwort muss mindestens 8 Zeichen lang sein.', 422);
        }

        $stmt = Database::pdo()->prepare('SELECT password_hash FROM users WHERE id = ?');
        $stmt->execute([$user['id']]);
        $hash = (string)$stmt->fetchColumn();
        if (!password_verify($current, $hash)) {
            Http::error('Das aktuelle Passwort ist nicht korrekt.', 403);
        }

        Database::pdo()->prepare('UPDATE users SET password_hash = ? WHERE id = ?')
            ->execute([password_hash($next, PASSWORD_DEFAULT), $user['id']]);

        Http::json(['ok' => true]);
    }

    private static function findValidInvite(string $token): ?array
    {
        if (strlen($token) < 16) {
            return null;
        }
        $hash = hash('sha256', $token);
        $stmt = Database::pdo()->prepare(
            'SELECT * FROM invitations WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?'
        );
        $stmt->execute([$hash, Bootstrap::now()]);
        $row = $stmt->fetch();
        return $row ?: null;
    }
}
