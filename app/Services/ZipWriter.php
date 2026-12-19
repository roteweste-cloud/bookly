<?php
declare(strict_types=1);

namespace Bookly\Services;

use RuntimeException;

/**
 * Schlanker ZIP-Schreiber in reinem PHP (ohne ext-zip). Unterstützt STORE und DEFLATE (zlib).
 * Für EPUB: erster Eintrag `mimetype` wird unkomprimiert (compress = false) geschrieben.
 */
final class ZipWriter
{
    private string $data = '';
    private string $central = '';
    private int $count = 0;

    public function addFile(string $path, string $content, bool $compress = true): void
    {
        $path = ltrim(str_replace('\\', '/', $path), '/');
        $crc = crc32($content);
        $size = strlen($content);
        $method = 0;
        $payload = $content;

        if ($compress && $size > 0 && function_exists('gzdeflate')) {
            $deflated = gzdeflate($content, 6);
            if ($deflated !== false && strlen($deflated) < $size) {
                $method = 8;
                $payload = $deflated;
            }
        }

        $compSize = strlen($payload);
        $nameLen = strlen($path);
        $offset = strlen($this->data);
        [$dosTime, $dosDate] = self::dosDateTime(time());
        $flags = 0x0800; // UTF-8-Dateinamen

        $this->data .= "PK\x03\x04"
            . pack('vvvvvVVVvv', 20, $flags, $method, $dosTime, $dosDate, $crc, $compSize, $size, $nameLen, 0)
            . $path . $payload;

        $this->central .= "PK\x01\x02"
            . pack('vvvvvvVVVvvvvvVV', 20, 20, $flags, $method, $dosTime, $dosDate, $crc, $compSize, $size, $nameLen, 0, 0, 0, 0, 0, $offset)
            . $path;
        $this->count++;
    }

    public function toString(): string
    {
        $cdOffset = strlen($this->data);
        $cdSize = strlen($this->central);
        return $this->data . $this->central
            . "PK\x05\x06" . pack('vvvvVVv', 0, 0, $this->count, $this->count, $cdSize, $cdOffset, 0);
    }

    public function saveToFile(string $destPath): int
    {
        $bytes = $this->toString();
        if (file_put_contents($destPath, $bytes) === false) {
            throw new RuntimeException('ZIP-Datei konnte nicht geschrieben werden.');
        }
        return strlen($bytes);
    }

    /** @return array{0:int,1:int} */
    private static function dosDateTime(int $ts): array
    {
        $d = getdate($ts);
        $year = max(1980, $d['year']);
        $time = ($d['hours'] << 11) | ($d['minutes'] << 5) | intdiv($d['seconds'], 2);
        $date = (($year - 1980) << 9) | ($d['mon'] << 5) | $d['mday'];
        return [$time, $date];
    }
}
