<?php
declare(strict_types=1);

namespace Bookly\Services;

use Bookly\Bootstrap;
use Bookly\Database;
use RuntimeException;

/**
 * E-Mail-Versand (reines PHP): SMTP (STARTTLS / SSL / none) oder PHP mail().
 * Konfiguration: Admin-Einstellungen (DB, SMTP-Passwort AES-256-GCM-verschlüsselt),
 * überschrieben durch nicht-leere Werte aus config.php ('mail').
 */
final class MailService
{
    public const KINDLE_DOMAINS = ['kindle.com', 'free.kindle.com', 'kindle.cn'];

    private const KEYS = [
        'driver' => 'mail_driver',
        'from_email' => 'mail_from_email',
        'from_name' => 'mail_from_name',
        'smtp_host' => 'mail_smtp_host',
        'smtp_port' => 'mail_smtp_port',
        'smtp_encryption' => 'mail_smtp_encryption',
        'smtp_user' => 'mail_smtp_user',
        'max_attachment_mb' => 'mail_max_mb',
    ];

    // ------------------------------------------------------------ Konfiguration

    /** @return array<string, mixed> inkl. smtp_pass (Klartext) – nur serverintern verwenden! */
    public static function getConfig(): array
    {
        $cfg = [
            'driver' => 'disabled', 'from_email' => '', 'from_name' => 'Bookly', 'smtp_host' => '',
            'smtp_port' => 587, 'smtp_encryption' => 'tls', 'smtp_user' => '', 'smtp_pass' => '',
            'max_attachment_mb' => 25,
        ];
        foreach (self::KEYS as $k => $settingKey) {
            $v = Database::getSetting($settingKey, '');
            if ($v !== '') {
                $cfg[$k] = $v;
            }
        }
        $enc = Database::getSetting('mail_smtp_pass_enc', '');
        if ($enc !== '') {
            $cfg['smtp_pass'] = self::decrypt($enc) ?? '';
        }

        $override = false;
        $file = (array)(Bootstrap::$config['mail'] ?? []);
        foreach ($file as $k => $v) {
            if ($v !== null && $v !== '' && array_key_exists($k, $cfg)) {
                $cfg[$k] = $v;
                $override = true;
            }
        }
        $cfg['driver'] = in_array($cfg['driver'], ['smtp', 'phpmail', 'disabled'], true) ? $cfg['driver'] : 'disabled';
        $cfg['smtp_port'] = (int)$cfg['smtp_port'] ?: 587;
        $cfg['smtp_encryption'] = in_array($cfg['smtp_encryption'], ['tls', 'ssl', 'none'], true) ? $cfg['smtp_encryption'] : 'tls';
        $cfg['max_attachment_mb'] = max(1, min(50, (int)$cfg['max_attachment_mb'])) ?: 25;
        $cfg['config_override'] = $override;
        return $cfg;
    }

    /** Konfiguration ohne Geheimnisse (für Admin-UI). */
    public static function getPublicConfig(): array
    {
        $cfg = self::getConfig();
        $cfg['has_password'] = $cfg['smtp_pass'] !== '';
        unset($cfg['smtp_pass']);
        return $cfg;
    }

    public static function isEnabled(): bool
    {
        $c = self::getConfig();
        return $c['driver'] !== 'disabled' && filter_var($c['from_email'], FILTER_VALIDATE_EMAIL) !== false;
    }

    public static function saveSettings(array $in): void
    {
        $driver = (string)($in['driver'] ?? 'disabled');
        if (!in_array($driver, ['smtp', 'phpmail', 'disabled'], true)) {
            throw new RuntimeException('Ungültige Versandart.');
        }
        $from = trim((string)($in['from_email'] ?? ''));
        if ($driver !== 'disabled' && !filter_var($from, FILTER_VALIDATE_EMAIL)) {
            throw new RuntimeException('Bitte eine gültige Absender-E-Mail-Adresse angeben.');
        }
        $enc = (string)($in['smtp_encryption'] ?? 'tls');
        if (!in_array($enc, ['tls', 'ssl', 'none'], true)) {
            throw new RuntimeException('Ungültige Verschlüsselung.');
        }
        $port = (int)($in['smtp_port'] ?? 587);
        if ($port < 1 || $port > 65535) {
            throw new RuntimeException('Ungültiger SMTP-Port.');
        }
        $host = trim((string)($in['smtp_host'] ?? ''));
        if ($driver === 'smtp' && $host === '') {
            throw new RuntimeException('Bitte einen SMTP-Host angeben.');
        }
        Database::setSetting('mail_driver', $driver);
        Database::setSetting('mail_from_email', $from);
        Database::setSetting('mail_from_name', mb_substr(trim((string)($in['from_name'] ?? 'Bookly')), 0, 80));
        Database::setSetting('mail_smtp_host', mb_substr($host, 0, 190));
        Database::setSetting('mail_smtp_port', (string)$port);
        Database::setSetting('mail_smtp_encryption', $enc);
        Database::setSetting('mail_smtp_user', mb_substr(trim((string)($in['smtp_user'] ?? '')), 0, 190));
        Database::setSetting('mail_max_mb', (string)max(1, min(50, (int)($in['max_attachment_mb'] ?? 25))));
        if (!empty($in['smtp_pass'])) {
            Database::setSetting('mail_smtp_pass_enc', self::encrypt((string)$in['smtp_pass']));
        } elseif (!empty($in['clear_password'])) {
            Database::setSetting('mail_smtp_pass_enc', '');
        }
    }

    // ------------------------------------------------------------ Verschlüsselung

    private static function secretKey(): string
    {
        $file = Bootstrap::storagePath('.secret.key');
        if (!is_file($file)) {
            file_put_contents($file, bin2hex(random_bytes(32)));
            @chmod($file, 0600);
        }
        return hash('sha256', (string)file_get_contents($file), true);
    }

    public static function encrypt(string $plain): string
    {
        $iv = random_bytes(12);
        $tag = '';
        $ct = openssl_encrypt($plain, 'aes-256-gcm', self::secretKey(), OPENSSL_RAW_DATA, $iv, $tag);
        if ($ct === false) {
            throw new RuntimeException('Passwort konnte nicht verschlüsselt werden.');
        }
        return base64_encode($iv . $tag . $ct);
    }

    public static function decrypt(string $blob): ?string
    {
        $raw = base64_decode($blob, true);
        if ($raw === false || strlen($raw) < 29) {
            return null;
        }
        $pt = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', self::secretKey(), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16));
        return $pt === false ? null : $pt;
    }

    // ------------------------------------------------------------ Validierung

    public static function isKindleAddress(string $email): bool
    {
        $email = strtolower(trim($email));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            return false;
        }
        $domain = substr(strrchr($email, '@') ?: '', 1);
        return in_array($domain, self::KINDLE_DOMAINS, true);
    }

    // ------------------------------------------------------------ Versand

    /**
     * Sendet eine Mail mit optionalem Anhang. $attachment = ['path'=>..., 'name'=>..., 'mime'=>...]
     * @param array<string,mixed>|null $cfg Überschreibt getConfig() (z. B. für Tests im Admin-Panel)
     */
    public static function send(string $to, string $subject, string $text, ?array $attachment = null, ?array $cfg = null): void
    {
        $cfg ??= self::getConfig();
        if ($cfg['driver'] === 'disabled') {
            throw new RuntimeException('Der E-Mail-Versand ist nicht aktiviert.');
        }
        if (!filter_var($to, FILTER_VALIDATE_EMAIL)) {
            throw new RuntimeException('Ungültige Empfänger-Adresse.');
        }
        if (!filter_var($cfg['from_email'], FILTER_VALIDATE_EMAIL)) {
            throw new RuntimeException('Ungültige Absender-Adresse in den Mail-Einstellungen.');
        }
        [$headers, $body] = self::buildMime($cfg, $to, $subject, $text, $attachment);

        if ($cfg['driver'] === 'phpmail') {
            self::sendViaPhpMail($cfg, $to, $subject, $headers, $body);
            return;
        }
        self::sendViaSmtp($cfg, $to, $headers . "\r\nSubject: " . self::encodeHeader($subject) . "\r\nTo: <{$to}>", $body);
    }

    /** @return array{0:string,1:string} [Header-Block (ohne Subject/To), Body] */
    public static function buildMime(array $cfg, string $to, string $subject, string $text, ?array $attachment): array
    {
        $domain = substr(strrchr((string)$cfg['from_email'], '@') ?: '@localhost', 1);
        $boundary = '=_bookly_' . bin2hex(random_bytes(12));
        $fromName = trim((string)($cfg['from_name'] ?? ''));
        $from = ($fromName !== '' ? self::encodeHeader($fromName) . ' ' : '') . '<' . $cfg['from_email'] . '>';

        $h = 'From: ' . $from . "\r\n"
            . 'Date: ' . gmdate('D, d M Y H:i:s') . " +0000\r\n"
            . 'Message-ID: <' . bin2hex(random_bytes(12)) . '@' . $domain . ">\r\n"
            . "MIME-Version: 1.0\r\n"
            . 'Content-Type: multipart/mixed; boundary="' . $boundary . '"';

        $b = '--' . $boundary . "\r\n"
            . "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"
            . rtrim(chunk_split(base64_encode($text), 76, "\r\n"), "\r\n") . "\r\n";

        if ($attachment !== null) {
            $data = file_get_contents((string)$attachment['path']);
            if ($data === false) {
                throw new RuntimeException('Anhang konnte nicht gelesen werden.');
            }
            $name = (string)$attachment['name'];
            $asciiName = trim(preg_replace('/[^A-Za-z0-9._ -]+/', '_', $name) ?: 'buch');
            $b .= "\r\n--" . $boundary . "\r\n"
                . 'Content-Type: ' . ($attachment['mime'] ?? 'application/octet-stream') . '; name="' . $asciiName . "\"\r\n"
                . "Content-Transfer-Encoding: base64\r\n"
                . 'Content-Disposition: attachment; filename="' . $asciiName . "\"; filename*=UTF-8''" . rawurlencode($name) . "\r\n\r\n"
                . rtrim(chunk_split(base64_encode($data), 76, "\r\n"), "\r\n") . "\r\n";
        }
        $b .= "\r\n--" . $boundary . "--\r\n";
        return [$h, $b];
    }

    public static function encodeHeader(string $s): string
    {
        return preg_match('/^[\x20-\x7E]*$/', $s) ? $s : '=?UTF-8?B?' . base64_encode($s) . '?=';
    }

    private static function sendViaPhpMail(array $cfg, string $to, string $subject, string $headers, string $body): void
    {
        $ok = @mail($to, self::encodeHeader($subject), $body, $headers, '-f' . $cfg['from_email']);
        if (!$ok) {
            throw new RuntimeException('PHP mail() konnte die Nachricht nicht versenden. Bitte SMTP konfigurieren.');
        }
    }

    private static function sendViaSmtp(array $cfg, string $to, string $headers, string $body): void
    {
        $host = (string)$cfg['smtp_host'];
        $port = (int)$cfg['smtp_port'];
        $enc = (string)$cfg['smtp_encryption'];
        if ($host === '') {
            throw new RuntimeException('Kein SMTP-Host konfiguriert.');
        }
        $remote = ($enc === 'ssl' ? 'ssl://' : 'tcp://') . $host . ':' . $port;
        $ctx = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true, 'SNI_enabled' => true]]);
        $fp = @stream_socket_client($remote, $errno, $errstr, 20, STREAM_CLIENT_CONNECT, $ctx);
        if (!$fp) {
            throw new RuntimeException("SMTP-Server {$host}:{$port} nicht erreichbar ({$errstr}).");
        }
        stream_set_timeout($fp, 30);

        try {
            self::expect($fp, [220]);
            $rawDomain = substr(strrchr((string)$cfg['from_email'], '@') ?: '', 1);
            $ehloHost = preg_match('/^[a-z0-9.-]+\.[a-z]{2,}$/i', $rawDomain) ? $rawDomain : 'localhost';
            self::cmd($fp, "EHLO {$ehloHost}", [250]);
            if ($enc === 'tls') {
                self::cmd($fp, 'STARTTLS', [220]);
                $method = STREAM_CRYPTO_METHOD_TLS_CLIENT;
                if (defined('STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT')) {
                    $method = STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | (defined('STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT') ? STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT : 0);
                }
                if (!@stream_socket_enable_crypto($fp, true, $method)) {
                    throw new RuntimeException('TLS-Verbindung zum SMTP-Server (STARTTLS) fehlgeschlagen.');
                }
                self::cmd($fp, "EHLO {$ehloHost}", [250]);
            }
            if ((string)$cfg['smtp_user'] !== '') {
                $r = self::cmd($fp, 'AUTH LOGIN', [334, 235, 504, 502], true);
                if (str_starts_with($r, '334')) {
                    self::cmd($fp, base64_encode((string)$cfg['smtp_user']), [334]);
                    try {
                        self::cmd($fp, base64_encode((string)$cfg['smtp_pass']), [235]);
                    } catch (RuntimeException) {
                        throw new RuntimeException('SMTP-Anmeldung fehlgeschlagen (Benutzername oder Passwort falsch).');
                    }
                } else {
                    $plain = base64_encode("\0" . $cfg['smtp_user'] . "\0" . $cfg['smtp_pass']);
                    try {
                        self::cmd($fp, 'AUTH PLAIN ' . $plain, [235]);
                    } catch (RuntimeException) {
                        throw new RuntimeException('SMTP-Anmeldung fehlgeschlagen (Benutzername oder Passwort falsch).');
                    }
                }
            }
            self::cmd($fp, 'MAIL FROM:<' . $cfg['from_email'] . '>', [250]);
            self::cmd($fp, "RCPT TO:<{$to}>", [250, 251]);
            self::cmd($fp, 'DATA', [354]);

            $payload = str_replace(["\r\n", "\r"], "\n", $headers . "\r\n\r\n" . $body);
            $payload = str_replace("\n", "\r\n", $payload);
            $payload = preg_replace('/^\./m', '..', $payload) ?? $payload;
            fwrite($fp, $payload . "\r\n.\r\n");
            self::expect($fp, [250]);
            @fwrite($fp, "QUIT\r\n");
        } finally {
            @fclose($fp);
        }
    }

    /** @param resource $fp */
    private static function cmd($fp, string $line, array $ok, bool $lenient = false): string
    {
        fwrite($fp, $line . "\r\n");
        return self::expect($fp, $ok, $lenient);
    }

    /** @param resource $fp */
    private static function expect($fp, array $ok, bool $lenient = false): string
    {
        $resp = '';
        while (($l = fgets($fp, 1024)) !== false) {
            $resp .= $l;
            if (strlen($l) < 4 || $l[3] === ' ') {
                break;
            }
        }
        $code = (int)substr($resp, 0, 3);
        if ($resp === '') {
            throw new RuntimeException('Keine Antwort vom SMTP-Server (Zeitüberschreitung).');
        }
        if (!in_array($code, $ok, true)) {
            $msg = trim(preg_replace('/\s+/', ' ', $resp) ?? $resp);
            throw new RuntimeException('SMTP-Fehler: ' . mb_substr($msg, 0, 200));
        }
        return $resp;
    }
}
