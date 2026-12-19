<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;

final class AdminController
{
    public static function overview(): never
    {
        Auth::requireAdmin();
        $pdo = Database::pdo();

        $users = $pdo->query(
            "SELECT u.id, u.username, u.email, u.display_name, u.role, u.status, u.can_upload,
                    u.upload_requested_at, u.upload_request_note,
                    u.created_at, u.last_login_at,
                    (SELECT COUNT(*) FROM books b WHERE b.owner_id = u.id) AS book_count
             FROM users u
             ORDER BY
                CASE
                    WHEN u.status = 'pending' THEN 0
                    WHEN u.status = 'active' AND u.can_upload = 0 AND u.upload_requested_at IS NOT NULL THEN 1
                    WHEN u.status = 'active' THEN 2
                    ELSE 3
                END,
                u.created_at DESC"
        )->fetchAll();

        $pendingApprovals = 0;
        foreach ($users as &$u) {
            $u['id'] = (int)$u['id'];
            $u['can_upload'] = (int)$u['can_upload'] === 1;
            $u['upload_requested_at'] = $u['upload_requested_at'] ?: null;
            $u['upload_request_note'] = (string)($u['upload_request_note'] ?? '');
            $u['book_count'] = (int)$u['book_count'];
            if ($u['status'] === 'pending' || ($u['status'] === 'active' && !$u['can_upload'] && $u['upload_requested_at'] !== null)) {
                $pendingApprovals++;
            }
        }
        unset($u);

        $invitations = $pdo->query(
            'SELECT i.id, i.note, i.can_upload, i.expires_at, i.used_at, i.created_at,
                    u1.display_name AS created_by_name, u2.username AS used_by_username
             FROM invitations i
             LEFT JOIN users u1 ON u1.id = i.created_by
             LEFT JOIN users u2 ON u2.id = i.used_by
             ORDER BY i.created_at DESC LIMIT 50'
        )->fetchAll();

        foreach ($invitations as &$inv) {
            $inv['id'] = (int)$inv['id'];
            $inv['can_upload'] = (int)$inv['can_upload'] === 1;
        }
        unset($inv);

        $totalBooks = (int)$pdo->query('SELECT COUNT(*) FROM books')->fetchColumn();

        // Lesekreise (Freigabe-Gruppen)
        $groups = $pdo->query(
            'SELECT g.id, g.name, g.description, g.created_at,
                    (SELECT COUNT(*) FROM book_group_shares bgs WHERE bgs.group_id = g.id) AS book_count
             FROM reading_groups g
             ORDER BY g.name ASC'
        )->fetchAll();
        $memberStmt = $pdo->query(
            'SELECT rgm.group_id, rgm.user_id, u.display_name, u.username
             FROM reading_group_members rgm
             JOIN users u ON u.id = rgm.user_id
             ORDER BY u.display_name ASC'
        );
        $membersByGroup = [];
        foreach ($memberStmt->fetchAll() as $m) {
            $gid = (int)$m['group_id'];
            $membersByGroup[$gid][] = [
                'id' => (int)$m['user_id'],
                'display_name' => (string)$m['display_name'],
                'username' => (string)$m['username'],
            ];
        }
        foreach ($groups as &$g) {
            $gid = (int)$g['id'];
            $g['id'] = $gid;
            $g['book_count'] = (int)$g['book_count'];
            $g['members'] = $membersByGroup[$gid] ?? [];
            $g['member_ids'] = array_map(static fn(array $x): int => $x['id'], $g['members']);
        }
        unset($g);

        $regMode = AuthController::getRegistrationMode();

        Http::json([
            'settings' => [
                'site_name' => Database::getSetting('site_name', 'Bookly – Privates Lesezimmer'),
                'registration_mode' => $regMode,
                'allow_access_requests' => $regMode === 'approval',
                'default_upload_visibility' => Database::getSetting('default_upload_visibility', 'private'),
                'db_driver' => Database::driver(),
                'storage_protected' => is_file(Bootstrap::storagePath('.htaccess')) || !str_starts_with(realpath(Bootstrap::storagePath()) ?: '', realpath(Bootstrap::$rootDir) ?: ''),
            ],
            'stats' => [
                'total_books' => $totalBooks,
                'total_users' => count($users),
                'pending_approvals' => $pendingApprovals,
            ],
            'users' => $users,
            'groups' => $groups,
            'invitations' => $invitations,
            'mail' => \Bookly\Services\MailService::getPublicConfig(),
        ]);
    }

    public static function updateMailSettings(): never
    {
        Auth::requireAdmin();
        try {
            \Bookly\Services\MailService::saveSettings(Http::jsonBody());
        } catch (\RuntimeException $e) {
            Http::error($e->getMessage(), 422);
        }
        Http::json(['ok' => true, 'mail' => \Bookly\Services\MailService::getPublicConfig()]);
    }

    public static function testMail(): never
    {
        $admin = Auth::requireAdmin();
        $body = Http::jsonBody();
        $to = trim((string)($body['to'] ?? ''));
        if ($to === '' && !empty($admin['email'])) {
            $to = (string)$admin['email'];
        }
        if (!filter_var($to, FILTER_VALIDATE_EMAIL)) {
            Http::error('Bitte eine gültige Empfänger-Adresse für die Test-E-Mail angeben.', 422);
        }
        try {
            \Bookly\Services\MailService::send($to, 'Bookly – Test-E-Mail', "Der E-Mail-Versand von Bookly funktioniert.\nAbsender: " . \Bookly\Services\MailService::getConfig()['from_email']);
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 502);
        }
        Http::json(['ok' => true, 'to' => $to]);
    }

    public static function updateSettings(): never
    {
        Auth::requireAdmin();
        $body = Http::jsonBody();

        if (isset($body['site_name'])) {
            $name = trim((string)$body['site_name']);
            if ($name !== '') {
                Database::setSetting('site_name', mb_substr($name, 0, 80));
            }
        }
        if (isset($body['registration_mode']) && in_array($body['registration_mode'], ['closed', 'approval', 'open'], true)) {
            Database::setSetting('registration_mode', (string)$body['registration_mode']);
            Database::setSetting('allow_access_requests', $body['registration_mode'] === 'approval' ? '1' : '0');
        } elseif (array_key_exists('allow_access_requests', $body)) {
            $allow = !empty($body['allow_access_requests']);
            Database::setSetting('allow_access_requests', $allow ? '1' : '0');
            Database::setSetting('registration_mode', $allow ? 'approval' : 'closed');
        }
        if (isset($body['default_upload_visibility']) && in_array($body['default_upload_visibility'], ['private', 'all'], true)) {
            Database::setSetting('default_upload_visibility', (string)$body['default_upload_visibility']);
        }

        $regMode = AuthController::getRegistrationMode();
        Http::json([
            'ok' => true,
            'site_name' => Database::getSetting('site_name', 'Bookly – Privates Lesezimmer'),
            'registration_mode' => $regMode,
            'allow_access_requests' => $regMode === 'approval',
            'default_upload_visibility' => Database::getSetting('default_upload_visibility', 'private'),
        ]);
    }

    public static function createUser(): never
    {
        Auth::requireAdmin();
        $body = Http::jsonBody();

        $username = trim((string)($body['username'] ?? ''));
        $displayName = trim((string)($body['display_name'] ?? $username));
        $email = trim((string)($body['email'] ?? ''));
        $password = (string)($body['password'] ?? '');
        $role = ($body['role'] ?? 'reader') === 'admin' ? 'admin' : 'reader';
        $canUpload = array_key_exists('can_upload', $body) ? (!empty($body['can_upload']) ? 1 : 0) : 1;

        if (!preg_match('/^[a-zA-Z0-9._-]{3,40}$/', $username)) {
            Http::error('Benutzername muss 3–40 Zeichen lang sein (Buchstaben, Zahlen, ., _, -).', 422);
        }
        if (mb_strlen($password) < 8) {
            Http::error('Das Passwort muss mindestens 8 Zeichen lang sein.', 422);
        }
        if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Http::error('Ungültige E-Mail-Adresse.', 422);
        }

        $pdo = Database::pdo();
        $exists = $pdo->prepare('SELECT 1 FROM users WHERE username = ? OR (email IS NOT NULL AND email = ?)');
        $exists->execute([$username, $email !== '' ? $email : null]);
        if ($exists->fetchColumn()) {
            Http::error('Benutzername oder E-Mail ist bereits vergeben.', 409);
        }

        $pdo->prepare(
            'INSERT INTO users (username, email, display_name, password_hash, role, status, can_upload, preferences_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([
            $username,
            $email !== '' ? $email : null,
            $displayName !== '' ? $displayName : $username,
            password_hash($password, PASSWORD_DEFAULT),
            $role,
            'active',
            $canUpload,
            '{}',
            Bootstrap::now(),
        ]);

        Http::json(['ok' => true, 'id' => (int)$pdo->lastInsertId()], 201);
    }

    public static function updateUser(int $id): never
    {
        $admin = Auth::requireAdmin();
        $body = Http::jsonBody();
        $pdo = Database::pdo();

        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$id]);
        $target = $stmt->fetch();
        if (!$target) {
            Http::error('Benutzer nicht gefunden.', 404);
        }

        $updates = [];
        $params = [];

        if (isset($body['status']) && in_array($body['status'], ['active', 'pending', 'disabled'], true)) {
            if ($id === $admin['id'] && $body['status'] !== 'active') {
                Http::error('Du kannst dein eigenes Admin-Konto nicht deaktivieren.', 422);
            }
            $updates[] = 'status = ?';
            $params[] = $body['status'];
        }
        if (isset($body['role']) && in_array($body['role'], ['admin', 'reader'], true)) {
            if ($id === $admin['id'] && $body['role'] !== 'admin') {
                Http::error('Du kannst dir nicht selbst die Admin-Rechte entziehen.', 422);
            }
            $updates[] = 'role = ?';
            $params[] = $body['role'];
        }
        if (array_key_exists('can_upload', $body)) {
            $allowUp = !empty($body['can_upload']) ? 1 : 0;
            $updates[] = 'can_upload = ?';
            $params[] = $allowUp;
            if ($allowUp === 1) {
                $updates[] = 'upload_requested_at = NULL';
                $updates[] = "upload_request_note = ''";
            }
        }
        if (!empty($body['dismiss_upload_request'])) {
            $updates[] = 'upload_requested_at = NULL';
            $updates[] = "upload_request_note = ''";
        }
        if (isset($body['display_name']) && trim((string)$body['display_name']) !== '') {
            $updates[] = 'display_name = ?';
            $params[] = mb_substr(trim((string)$body['display_name']), 0, 120);
        }
        if (!empty($body['new_password'])) {
            $pw = (string)$body['new_password'];
            if (mb_strlen($pw) < 8) {
                Http::error('Das neue Passwort muss mindestens 8 Zeichen lang sein.', 422);
            }
            $updates[] = 'password_hash = ?';
            $params[] = password_hash($pw, PASSWORD_DEFAULT);
        }

        if ($updates !== []) {
            $params[] = $id;
            $pdo->prepare('UPDATE users SET ' . implode(', ', $updates) . ' WHERE id = ?')->execute($params);
        }

        Http::json(['ok' => true]);
    }

    public static function deleteUser(int $id): never
    {
        $admin = Auth::requireAdmin();
        if ($id === $admin['id']) {
            Http::error('Du kannst dein eigenes Konto nicht löschen.', 422);
        }
        Database::pdo()->prepare('DELETE FROM users WHERE id = ?')->execute([$id]);
        Http::json(['ok' => true]);
    }

    public static function createInvitation(): never
    {
        $admin = Auth::requireAdmin();
        $body = Http::jsonBody();

        $note = mb_substr(trim((string)($body['note'] ?? '')), 0, 200);
        $canUpload = array_key_exists('can_upload', $body) ? (!empty($body['can_upload']) ? 1 : 0) : 1;
        $days = max(1, min(90, (int)($body['expires_days'] ?? 7)));

        $rawToken = bin2hex(random_bytes(24));
        $tokenHash = hash('sha256', $rawToken);
        $expiresAt = gmdate('Y-m-d H:i:s', time() + ($days * 86400));

        $pdo = Database::pdo();
        $pdo->prepare(
            'INSERT INTO invitations (token_hash, note, can_upload, created_by, expires_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?)'
        )->execute([$tokenHash, $note, $canUpload, $admin['id'], $expiresAt, Bootstrap::now()]);

        Http::json([
            'ok' => true,
            'id' => (int)$pdo->lastInsertId(),
            'token' => $rawToken,
            'expires_at' => $expiresAt,
        ], 201);
    }

    public static function deleteInvitation(int $id): never
    {
        Auth::requireAdmin();
        Database::pdo()->prepare('DELETE FROM invitations WHERE id = ?')->execute([$id]);
        Http::json(['ok' => true]);
    }

    /**
     * Liste aller aktiven Nutzer & Lesekreise für den Teilen-/Upload-Dialog.
     * Datenschutz: Nur für Admins und Nutzer mit Upload-Recht abrufbar.
     */
    public static function listShareTargets(): never
    {
        $me = Auth::requireUser();
        if ($me['role'] !== 'admin' && !$me['can_upload']) {
            Http::error('Keine Berechtigung zum Abrufen der Freigabe-Ziele.', 403);
        }
        $pdo = Database::pdo();
        $stmt = $pdo->prepare(
            "SELECT id, username, display_name FROM users WHERE status = 'active' AND id != ? ORDER BY display_name ASC"
        );
        $stmt->execute([$me['id']]);
        $rows = $stmt->fetchAll();
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
        }
        unset($r);

        $gRows = $pdo->query(
            'SELECT g.id, g.name, g.description,
                    (SELECT COUNT(*) FROM reading_group_members rgm WHERE rgm.group_id = g.id) AS member_count
             FROM reading_groups g
             ORDER BY g.name ASC'
        )->fetchAll();
        foreach ($gRows as &$g) {
            $g['id'] = (int)$g['id'];
            $g['member_count'] = (int)$g['member_count'];
        }
        unset($g);

        Http::json(['users' => $rows, 'groups' => $gRows]);
    }

    public static function createGroup(): never
    {
        $admin = Auth::requireAdmin();
        $body = Http::jsonBody();
        $name = mb_substr(trim((string)($body['name'] ?? '')), 0, 120);
        $desc = mb_substr(trim((string)($body['description'] ?? '')), 0, 255);
        $memberIds = is_array($body['member_ids'] ?? null) ? array_unique(array_map('intval', $body['member_ids'])) : [];

        if ($name === '') {
            Http::error('Bitte einen Namen für den Lesekreis eingeben.', 422);
        }

        $pdo = Database::pdo();
        $exists = $pdo->prepare('SELECT 1 FROM reading_groups WHERE name = ?');
        $exists->execute([$name]);
        if ($exists->fetchColumn()) {
            Http::error('Ein Lesekreis mit diesem Namen existiert bereits.', 409);
        }

        $now = Bootstrap::now();
        $pdo->beginTransaction();
        try {
            $pdo->prepare('INSERT INTO reading_groups (name, description, created_by, created_at) VALUES (?, ?, ?, ?)')
                ->execute([$name, $desc, $admin['id'], $now]);
            $gid = (int)$pdo->lastInsertId();
            if ($memberIds !== []) {
                $ins = $pdo->prepare('INSERT INTO reading_group_members (group_id, user_id, created_at) VALUES (?, ?, ?)');
                foreach ($memberIds as $uid) {
                    if ($uid > 0) {
                        $ins->execute([$gid, $uid, $now]);
                    }
                }
            }
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Http::json(['ok' => true, 'id' => $gid], 201);
    }

    public static function updateGroup(int $id): never
    {
        Auth::requireAdmin();
        $body = Http::jsonBody();
        $pdo = Database::pdo();

        $stmt = $pdo->prepare('SELECT * FROM reading_groups WHERE id = ?');
        $stmt->execute([$id]);
        if (!$stmt->fetch()) {
            Http::error('Lesekreis nicht gefunden.', 404);
        }

        $name = mb_substr(trim((string)($body['name'] ?? '')), 0, 120);
        $desc = mb_substr(trim((string)($body['description'] ?? '')), 0, 255);
        if ($name === '') {
            Http::error('Bitte einen Namen für den Lesekreis eingeben.', 422);
        }

        $dup = $pdo->prepare('SELECT 1 FROM reading_groups WHERE name = ? AND id != ?');
        $dup->execute([$name, $id]);
        if ($dup->fetchColumn()) {
            Http::error('Ein anderer Lesekreis trägt bereits diesen Namen.', 409);
        }

        $pdo->beginTransaction();
        try {
            $pdo->prepare('UPDATE reading_groups SET name = ?, description = ? WHERE id = ?')
                ->execute([$name, $desc, $id]);
            if (array_key_exists('member_ids', $body) && is_array($body['member_ids'])) {
                $pdo->prepare('DELETE FROM reading_group_members WHERE group_id = ?')->execute([$id]);
                $ins = $pdo->prepare('INSERT INTO reading_group_members (group_id, user_id, created_at) VALUES (?, ?, ?)');
                $now = Bootstrap::now();
                foreach (array_unique(array_map('intval', $body['member_ids'])) as $uid) {
                    if ($uid > 0) {
                        $ins->execute([$id, $uid, $now]);
                    }
                }
            }
            $pdo->commit();
        } catch (\Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }

        Http::json(['ok' => true]);
    }

    public static function deleteGroup(int $id): never
    {
        Auth::requireAdmin();
        Database::pdo()->prepare('DELETE FROM reading_groups WHERE id = ?')->execute([$id]);
        Http::json(['ok' => true]);
    }
}
