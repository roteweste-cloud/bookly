<?php
declare(strict_types=1);

namespace Bookly\Services;

use Bookly\Bootstrap;
use Bookly\Http;
use RuntimeException;

/**
 * Kapselt Speicherung, Lesen, Löschen und Range-Streaming für Hörbuch-Dateien.
 * Standardmäßig lokal unter storage/books/<uuid>/audio/; vorbereitet für spätere Cloud-Treiber.
 */
final class AudiobookStorage
{
    public const DRIVER_LOCAL = 'local';

    public static function audioDirForBook(string $bookUuid): string
    {
        return Bootstrap::storagePath("books/{$bookUuid}/audio");
    }

    public static function saveAudioFile(string $bookUuid, int $chapterIndex, string $sourcePath, string $ext): string
    {
        $cleanExt = preg_replace('/[^a-z0-9]/', '', strtolower($ext)) ?: 'm4a';
        $dir = self::audioDirForBook($bookUuid);
        if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) {
            throw new RuntimeException('Hörbuch-Verzeichnis konnte nicht angelegt werden.');
        }

        $fileName = sprintf('ch_%04d.%s', max(0, $chapterIndex), $cleanExt);
        $relPath = "books/{$bookUuid}/audio/{$fileName}";
        $destPath = Bootstrap::storagePath($relPath);

        if (is_uploaded_file($sourcePath)) {
            if (!move_uploaded_file($sourcePath, $destPath)) {
                throw new RuntimeException('Audiodatei konnte nicht gespeichert werden.');
            }
        } else {
            if (!@copy($sourcePath, $destPath)) {
                throw new RuntimeException('Audiodatei konnte nicht kopiert werden.');
            }
        }

        return $relPath;
    }

    public static function saveSrtFile(string $bookUuid, int $chapterIndex, string $srtContent): string
    {
        $dir = self::audioDirForBook($bookUuid);
        if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) {
            throw new RuntimeException('Hörbuch-Verzeichnis konnte nicht angelegt werden.');
        }

        $fileName = sprintf('ch_%04d.srt', max(0, $chapterIndex));
        $relPath = "books/{$bookUuid}/audio/{$fileName}";
        $destPath = Bootstrap::storagePath($relPath);

        if (file_put_contents($destPath, $srtContent) === false) {
            throw new RuntimeException('SRT-Datei konnte nicht gespeichert werden.');
        }

        return $relPath;
    }

    public static function saveSyncJson(string $bookUuid, int $chapterIndex, array $payload): string
    {
        $dir = self::audioDirForBook($bookUuid);
        if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) {
            throw new RuntimeException('Hörbuch-Verzeichnis konnte nicht angelegt werden.');
        }

        $fileName = sprintf('ch_%04d.sync.json', max(0, $chapterIndex));
        $relPath = "books/{$bookUuid}/audio/{$fileName}";
        $destPath = Bootstrap::storagePath($relPath);
        $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json === false || file_put_contents($destPath, $json) === false) {
            throw new RuntimeException('Sync-Daten konnten nicht gespeichert werden.');
        }

        return $relPath;
    }

    public static function readSyncJson(string $relPath): ?array
    {
        if ($relPath === '') {
            return null;
        }
        $full = Bootstrap::storagePath($relPath);
        if (!is_file($full) || !is_readable($full)) {
            return null;
        }
        $decoded = json_decode((string)file_get_contents($full), true);
        return is_array($decoded) ? $decoded : null;
    }

    public static function readRawFile(string $relPath): ?string
    {
        if ($relPath === '') {
            return null;
        }
        $full = Bootstrap::storagePath($relPath);
        if (!is_file($full) || !is_readable($full)) {
            return null;
        }
        $raw = file_get_contents($full);
        return $raw === false ? null : $raw;
    }

    public static function renameTrackFilesForChapter(string $bookUuid, array $track, int $newChapterIndex): array
    {
        $out = [
            'audio_path' => (string)($track['audio_path'] ?? ''),
            'srt_path' => (string)($track['srt_path'] ?? ''),
            'sync_path' => (string)($track['sync_path'] ?? ''),
        ];

        $audioRel = $out['audio_path'];
        if ($audioRel !== '') {
            $ext = pathinfo($audioRel, PATHINFO_EXTENSION) ?: 'm4a';
            $newAudioRel = sprintf('books/%s/audio/ch_%04d.%s', $bookUuid, max(0, $newChapterIndex), $ext);
            if ($newAudioRel !== $audioRel) {
                $oldFull = Bootstrap::storagePath($audioRel);
                $newFull = Bootstrap::storagePath($newAudioRel);
                if (is_file($oldFull)) {
                    @rename($oldFull, $newFull);
                }
                $out['audio_path'] = $newAudioRel;
            }
        }

        $srtRel = $out['srt_path'];
        if ($srtRel !== '') {
            $newSrtRel = sprintf('books/%s/audio/ch_%04d.srt', $bookUuid, max(0, $newChapterIndex));
            if ($newSrtRel !== $srtRel) {
                $oldFull = Bootstrap::storagePath($srtRel);
                $newFull = Bootstrap::storagePath($newSrtRel);
                if (is_file($oldFull)) {
                    @rename($oldFull, $newFull);
                }
                $out['srt_path'] = $newSrtRel;
            }
        }

        $syncRel = $out['sync_path'];
        if ($syncRel !== '') {
            $oldFull = Bootstrap::storagePath($syncRel);
            if (is_file($oldFull)) {
                @unlink($oldFull);
            }
            $out['sync_path'] = '';
        }

        return $out;
    }

    public static function streamAudio(string $relPath, string $mimeType, string $driver = self::DRIVER_LOCAL): never
    {
        if ($driver !== self::DRIVER_LOCAL) {
            Http::error('Nicht unterstützter Audio-Speichertreiber.', 501);
        }
        $fullPath = Bootstrap::storagePath($relPath);
        if (!is_file($fullPath) || !is_readable($fullPath)) {
            Http::error('Audiodatei nicht gefunden.', 404);
        }
        Http::streamFile($fullPath, $mimeType ?: 'audio/mp4', null, true, 86400);
    }

    public static function deleteTrackFiles(array $track): void
    {
        foreach (['audio_path', 'srt_path', 'sync_path'] as $col) {
            $rel = (string)($track[$col] ?? '');
            if ($rel !== '') {
                $full = Bootstrap::storagePath($rel);
                if (is_file($full)) {
                    @unlink($full);
                }
            }
        }
    }

    public static function deleteAllForBook(string $bookUuid): void
    {
        $dir = self::audioDirForBook($bookUuid);
        if (!is_dir($dir)) {
            return;
        }
        foreach (scandir($dir) ?: [] as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            $p = $dir . '/' . $item;
            if (is_file($p)) {
                @unlink($p);
            }
        }
        @rmdir($dir);
    }
}
