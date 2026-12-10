<?php
declare(strict_types=1);

namespace Bookly;

final class Http
{
    public static function json(mixed $data, int $status = 200): never
    {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store, no-cache, must-revalidate');
        echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    public static function error(string $message, int $status = 400, array $extra = []): never
    {
        self::json(array_merge(['error' => $message], $extra), $status);
    }

    public static function jsonBody(): array
    {
        $raw = file_get_contents('php://input');
        if ($raw === false || trim($raw) === '') {
            return [];
        }
        $decoded = json_decode($raw, true);
        if (!is_array($decoded)) {
            self::error('Ungültiger JSON-Body.', 400);
        }
        return $decoded;
    }

    public static function method(): string
    {
        return strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    }

    public static function path(): string
    {
        $uri = $_SERVER['REQUEST_URI'] ?? '/';
        $path = parse_url($uri, PHP_URL_PATH) ?: '/';
        $base = Bootstrap::$basePath;
        if ($base !== '' && str_starts_with($path, $base)) {
            $path = substr($path, strlen($base)) ?: '/';
        }
        return '/' . ltrim($path, '/');
    }

    public static function clientIp(): string
    {
        return substr((string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0'), 0, 64);
    }

    /**
     * Streamt eine lokale Datei sicher mit optionaler HTTP-Range-Unterstützung (wichtig für PDFs).
     */
    public static function streamFile(
        string $filePath,
        string $mimeType,
        ?string $downloadName = null,
        bool $inline = true,
        int $cacheSeconds = 0
    ): never {
        if (!is_file($filePath) || !is_readable($filePath)) {
            self::error('Datei nicht gefunden.', 404);
        }

        $size = filesize($filePath);
        if ($size === false) {
            self::error('Datei konnte nicht gelesen werden.', 500);
        }

        $etag = '"' . md5($filePath . '|' . filemtime($filePath) . '|' . $size) . '"';
        if (($_SERVER['HTTP_IF_NONE_MATCH'] ?? '') === $etag && $cacheSeconds > 0) {
            http_response_code(304);
            exit;
        }

        header('Content-Type: ' . $mimeType);
        header('ETag: ' . $etag);
        header('Accept-Ranges: bytes');
        if ($cacheSeconds > 0) {
            header("Cache-Control: private, max-age={$cacheSeconds}");
        } else {
            header('Cache-Control: private, no-store');
        }

        if ($downloadName !== null) {
            $safeName = preg_replace('/[^\w\-. ÄÖÜäöüß()]/u', '_', $downloadName) ?: 'datei';
            $disp = $inline ? 'inline' : 'attachment';
            header("Content-Disposition: {$disp}; filename=\"{$safeName}\"; filename*=UTF-8''" . rawurlencode($safeName));
        }

        $start = 0;
        $end = $size - 1;
        $status = 200;

        if (!empty($_SERVER['HTTP_RANGE']) && preg_match('/bytes=(\d*)-(\d*)/i', $_SERVER['HTTP_RANGE'], $m)) {
            $rStart = $m[1] === '' ? null : (int)$m[1];
            $rEnd = $m[2] === '' ? null : (int)$m[2];
            if ($rStart === null && $rEnd !== null) {
                $start = max(0, $size - $rEnd);
                $end = $size - 1;
            } else {
                $start = $rStart ?? 0;
                $end = $rEnd !== null ? min($rEnd, $size - 1) : $size - 1;
            }
            if ($start > $end || $start >= $size) {
                http_response_code(416);
                header("Content-Range: bytes */{$size}");
                exit;
            }
            $status = 206;
            header("Content-Range: bytes {$start}-{$end}/{$size}");
        }

        $length = $end - $start + 1;
        http_response_code($status);
        header("Content-Length: {$length}");

        $fp = fopen($filePath, 'rb');
        if ($fp === false) {
            exit;
        }
        if ($start > 0) {
            fseek($fp, $start);
        }
        $remaining = $length;
        while ($remaining > 0 && !feof($fp)) {
            $chunk = fread($fp, min(65536, $remaining));
            if ($chunk === false) {
                break;
            }
            echo $chunk;
            $remaining -= strlen($chunk);
            if (connection_aborted()) {
                break;
            }
        }
        fclose($fp);
        exit;
    }
}
