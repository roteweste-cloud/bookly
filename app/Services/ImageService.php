<?php
declare(strict_types=1);

namespace Bookly\Services;

use Bookly\Bootstrap;
use RuntimeException;

/**
 * Sichere lokale Cover-Speicherung (Upload, Bild-URL mit SSRF-Schutz, Zwischenablage-Base64).
 */
final class ImageService
{
    private const MAX_COVER_BYTES = 8 * 1024 * 1024; // 8 MB

    /**
     * Validiert Bildbytes per Magic-Bytes und speichert sie lokal unter storage/covers/{uuid}.{ext}.
     * @return string Relativer Pfad innerhalb von storage/ (z. B. "covers/abc.jpg")
     */
    public static function saveCoverBytes(string $uuid, string $bytes): string
    {
        $len = strlen($bytes);
        if ($len === 0 || $len > self::MAX_COVER_BYTES) {
            throw new RuntimeException('Cover-Bild ist leer oder größer als 8 MB.');
        }

        $ext = self::detectImageExtension($bytes);
        if ($ext === null) {
            throw new RuntimeException('Ungültiges Bildformat. Erlaubt sind JPG, PNG, WebP und GIF.');
        }

        // Alte Cover dieses Buches entfernen
        foreach (['jpg', 'jpeg', 'png', 'webp', 'gif'] as $oldExt) {
            $old = Bootstrap::storagePath("covers/{$uuid}.{$oldExt}");
            if (is_file($old)) {
                @unlink($old);
            }
        }

        $rel = "covers/{$uuid}.{$ext}";
        $full = Bootstrap::storagePath($rel);
        if (file_put_contents($full, $bytes) === false) {
            throw new RuntimeException('Cover konnte nicht gespeichert werden.');
        }
        return $rel;
    }

    public static function saveCoverFromUrl(string $uuid, string $url): string
    {
        $url = trim($url);
        if (!preg_match('/^https?:\/\//i', $url)) {
            throw new RuntimeException('Nur http:// und https:// Bild-URLs sind zulässig.');
        }

        $host = parse_url($url, PHP_URL_HOST);
        if (!is_string($host) || $host === '') {
            throw new RuntimeException('Ungültige Bild-URL.');
        }

        // SSRF-Schutz: Private, lokale und reservierte IP-Bereiche blockieren
        $ips = @gethostbynamel($host) ?: [];
        if ($ips === []) {
            throw new RuntimeException('Host der Bild-URL konnte nicht aufgelöst werden.');
        }
        foreach ($ips as $ip) {
            if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
                throw new RuntimeException('Zugriff auf lokale oder private Netzwerkadressen ist nicht erlaubt.');
            }
        }

        $ctx = stream_context_create([
            'http' => [
                'method' => 'GET',
                'timeout' => 10,
                'follow_location' => 1,
                'max_redirects' => 3,
                'header' => "User-Agent: BooklyReader/1.0\r\nAccept: image/*\r\n",
            ],
            'ssl' => [
                'verify_peer' => true,
                'verify_peer_name' => true,
            ],
        ]);

        $bytes = @file_get_contents($url, false, $ctx, 0, self::MAX_COVER_BYTES + 1);
        if ($bytes === false || strlen($bytes) > self::MAX_COVER_BYTES) {
            throw new RuntimeException('Cover konnte nicht von der URL geladen werden.');
        }

        return self::saveCoverBytes($uuid, $bytes);
    }

    public static function saveCoverFromDataUrl(string $uuid, string $dataUrl): string
    {
        if (!preg_match('/^data:image\/(jpeg|jpg|png|webp|gif);base64,(.+)$/is', trim($dataUrl), $m)) {
            throw new RuntimeException('Ungültiges Bild aus der Zwischenablage.');
        }
        $bytes = base64_decode($m[2], true);
        if ($bytes === false) {
            throw new RuntimeException('Bilddaten konnten nicht dekodiert werden.');
        }
        return self::saveCoverBytes($uuid, $bytes);
    }

    public static function mimeForExtension(string $ext): string
    {
        return match (strtolower($ext)) {
            'jpg', 'jpeg' => 'image/jpeg',
            'png' => 'image/png',
            'webp' => 'image/webp',
            'gif' => 'image/gif',
            'svg' => 'image/svg+xml',
            default => 'application/octet-stream',
        };
    }

    public static function detectImageExtension(string $bytes): ?string
    {
        if (str_starts_with($bytes, "\xFF\xD8\xFF")) {
            return 'jpg';
        }
        if (str_starts_with($bytes, "\x89PNG\r\n\x1A\n")) {
            return 'png';
        }
        if (str_starts_with($bytes, 'RIFF') && substr($bytes, 8, 4) === 'WEBP') {
            return 'webp';
        }
        if (str_starts_with($bytes, 'GIF87a') || str_starts_with($bytes, 'GIF89a')) {
            return 'gif';
        }
        return null;
    }
}
