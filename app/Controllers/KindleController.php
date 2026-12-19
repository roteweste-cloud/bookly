<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Services\EpubBuilder;
use Bookly\Services\MailService;

final class KindleController
{
    private const MAX_DEVICES = 10;
    private const RATE_LIMIT_PER_HOUR = 10;

    public static function config(): never
    {
        $user = Auth::requireUser();
        $cfg = MailService::getConfig();
        Http::json([
            'mail_enabled' => MailService::isEnabled(),
            'from_email' => MailService::isEnabled() ? (string)$cfg['from_email'] : '',
            'max_attachment_mb' => (int)$cfg['max_attachment_mb'],
            'devices' => self::devicesOf($user),
            'is_admin' => $user['role'] === 'admin',
        ]);
    }

    public static function saveDevices(): never
    {
        $user = Auth::requireUser();
        $body = Http::jsonBody();
        $in = $body['devices'] ?? null;
        if (!is_array($in) || count($in) > self::MAX_DEVICES) {
            Http::error('Ungültige Geräteliste (maximal ' . self::MAX_DEVICES . ' Geräte).', 422);
        }

        $devices = [];
        $seen = [];
        foreach ($in as $d) {
            if (!is_array($d)) {
                continue;
            }
            $name = mb_substr(trim((string)($d['name'] ?? '')), 0, 60);
            $email = strtolower(trim((string)($d['email'] ?? '')));
            if ($name === '') {
                Http::error('Bitte jedem Kindle einen Namen geben.', 422);
            }
            if (!MailService::isKindleAddress($email)) {
                Http::error("„{$email}“ ist keine gültige Kindle-Adresse (z. B. name_1234@kindle.com).", 422);
            }
            if (isset($seen[$email])) {
                continue;
            }
            $seen[$email] = true;
            $id = preg_match('/^[a-f0-9]{8,32}$/', (string)($d['id'] ?? '')) ? (string)$d['id'] : bin2hex(random_bytes(6));
            $devices[] = ['id' => $id, 'name' => $name, 'email' => $email, 'is_default' => !empty($d['is_default'])];
        }
        $hasDefault = false;
        foreach ($devices as &$d) {
            if ($d['is_default'] && !$hasDefault) {
                $hasDefault = true;
            } else {
                $d['is_default'] = false;
            }
        }
        unset($d);
        if (!$hasDefault && $devices !== []) {
            $devices[0]['is_default'] = true;
        }

        $prefs = $user['preferences'];
        $prefs['kindle_devices'] = $devices;
        Database::pdo()->prepare('UPDATE users SET preferences_json = ? WHERE id = ?')
            ->execute([json_encode($prefs, JSON_UNESCAPED_UNICODE), $user['id']]);

        Http::json(['ok' => true, 'devices' => $devices]);
    }

    public static function sendBook(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);

        if (!MailService::isEnabled()) {
            Http::error('Der E-Mail-Versand ist noch nicht eingerichtet. Bitte den Administrator bitten, ihn unter „Verwaltung“ zu aktivieren – oder lade das Kindle-EPUB herunter.', 503);
        }

        $body = Http::jsonBody();
        $device = self::resolveDevice($user, $body);
        $mode = (string)($body['mode'] ?? 'auto');

        // Rate-Limit
        $since = gmdate('Y-m-d H:i:s', time() - 3600);
        $cnt = Database::pdo()->prepare("SELECT COUNT(*) FROM kindle_sends WHERE user_id = ? AND status = 'sent' AND created_at > ?");
        $cnt->execute([$user['id'], $since]);
        if ((int)$cnt->fetchColumn() >= self::RATE_LIMIT_PER_HOUR) {
            Http::error('Zu viele Sendungen in der letzten Stunde (max. ' . self::RATE_LIMIT_PER_HOUR . '). Bitte später erneut versuchen.', 429);
        }

        $cfg = MailService::getConfig();
        $maxBytes = (int)$cfg['max_attachment_mb'] * 1024 * 1024;
        $tmpPath = null;
        $subject = (string)$book['title'];
        $sentFormat = '';

        try {
            $format = (string)$book['format'];
            if ($format === 'pdf') {
                $path = Bootstrap::storagePath("books/{$book['uuid']}/original.pdf");
                $name = EpubBuilder::safeFilename($book, 'pdf');
                $mime = 'application/pdf';
                if ($mode === 'convert') {
                    $subject = 'Convert';
                    $sentFormat = 'pdf_convert';
                } else {
                    $sentFormat = 'pdf';
                }
            } elseif ($format === 'epub' && $mode !== 'rebuild') {
                $path = Bootstrap::storagePath("books/{$book['uuid']}/original.epub");
                $name = EpubBuilder::safeFilename($book, 'epub');
                $mime = 'application/epub+zip';
                $sentFormat = 'epub';
            } else {
                $built = EpubBuilder::buildToTempFile($book);
                $path = $tmpPath = $built['path'];
                $name = $built['filename'];
                $mime = 'application/epub+zip';
                $sentFormat = 'epub_rebuilt';
            }

            if (!is_file($path)) {
                Http::error('Die Buchdatei wurde nicht gefunden.', 404);
            }
            $size = (int)filesize($path);
            if ($size > $maxBytes) {
                Http::error(sprintf(
                    'Die Datei ist mit %.1f MB zu groß für den E-Mail-Versand (Limit %d MB). Lade das EPUB herunter und sende es über amazon.de/sendtokindle.',
                    $size / 1048576,
                    (int)$cfg['max_attachment_mb']
                ), 413);
            }

            try {
                MailService::send(
                    $device['email'],
                    $subject,
                    "„{$book['title']}“ wurde von Bookly an dein Kindle gesendet.",
                    ['path' => $path, 'name' => $name, 'mime' => $mime]
                );
                self::log($user['id'], $bookId, $device, $sentFormat, $size, 'sent', '');
            } catch (\Throwable $e) {
                self::log($user['id'], $bookId, $device, $sentFormat, $size, 'failed', $e->getMessage());
                Http::error($e->getMessage(), 502);
            }
        } finally {
            if ($tmpPath !== null) {
                @unlink($tmpPath);
            }
        }

        Http::json(['ok' => true, 'device' => $device['name'], 'format' => $sentFormat]);
    }

    public static function exportEpub(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        if ($book['format'] === 'pdf') {
            Http::error('PDF-Bücher können nicht in EPUB umgewandelt werden – nutze „Original laden“.', 422);
        }

        if ($book['format'] === 'epub' && empty($_GET['rebuild'])) {
            $path = Bootstrap::storagePath("books/{$book['uuid']}/original.epub");
            Http::streamFile($path, 'application/epub+zip', EpubBuilder::safeFilename($book, 'epub'), false, 0);
        }

        try {
            $built = EpubBuilder::buildToTempFile($book);
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }
        register_shutdown_function(static function () use ($built): void {
            @unlink($built['path']);
        });
        Http::streamFile($built['path'], 'application/epub+zip', $built['filename'], false, 0);
    }

    public static function history(int $bookId): never
    {
        $user = Auth::requireUser();
        BookController::findAuthorizedBook($bookId, $user);
        $stmt = Database::pdo()->prepare(
            'SELECT device_name, sent_format, status, created_at FROM kindle_sends
             WHERE user_id = ? AND book_id = ? ORDER BY created_at DESC, id DESC LIMIT 5'
        );
        $stmt->execute([$user['id'], $bookId]);
        Http::json(['history' => $stmt->fetchAll()]);
    }

    // ------------------------------------------------------------ intern

    /** @return array<int, array{id:string,name:string,email:string,is_default:bool}> */
    private static function devicesOf(array $user): array
    {
        $raw = $user['preferences']['kindle_devices'] ?? [];
        $out = [];
        foreach (is_array($raw) ? $raw : [] as $d) {
            if (is_array($d) && !empty($d['email'])) {
                $out[] = [
                    'id' => (string)($d['id'] ?? ''),
                    'name' => (string)($d['name'] ?? 'Kindle'),
                    'email' => (string)$d['email'],
                    'is_default' => !empty($d['is_default']),
                ];
            }
        }
        return $out;
    }

    private static function resolveDevice(array $user, array $body): array
    {
        $devices = self::devicesOf($user);
        $id = (string)($body['device_id'] ?? '');
        if ($id !== '') {
            foreach ($devices as $d) {
                if ($d['id'] === $id) {
                    return $d;
                }
            }
            Http::error('Das gewählte Kindle-Gerät wurde nicht gefunden.', 422);
        }
        $email = strtolower(trim((string)($body['email'] ?? '')));
        if ($email !== '') {
            if (!MailService::isKindleAddress($email)) {
                Http::error('Bitte eine gültige Kindle-Adresse (…@kindle.com) angeben.', 422);
            }
            return ['id' => '', 'name' => 'Kindle', 'email' => $email, 'is_default' => false];
        }
        foreach ($devices as $d) {
            if ($d['is_default']) {
                return $d;
            }
        }
        if ($devices !== []) {
            return $devices[0];
        }
        Http::error('Bitte zuerst ein Kindle-Gerät mit seiner @kindle.com-Adresse hinterlegen.', 422);
    }

    private static function log(int $userId, int $bookId, array $device, string $format, int $size, string $status, string $error): void
    {
        Database::pdo()->prepare(
            'INSERT INTO kindle_sends (user_id, book_id, device_name, target_email, sent_format, file_size, status, error_message, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )->execute([$userId, $bookId, mb_substr($device['name'], 0, 80), $device['email'], $format, $size, $status, mb_substr($error, 0, 500), Bootstrap::now()]);
    }
}
