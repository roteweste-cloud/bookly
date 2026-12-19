<?php
declare(strict_types=1);

namespace Bookly\Services;

use RuntimeException;

/**
 * Schlanker ZIP-Leser mit ZipArchive-Nutzung und reinem PHP/zlib-Fallback.
 * Schützt gegen Zip-Slip (Path Traversal) und Zip-Bombs.
 */
final class ZipReader
{
    private const MAX_TOTAL_UNCOMPRESSED = 150 * 1024 * 1024; // 150 MB
    private const MAX_ENTRIES = 4000;

    /** @var array<string, array{offset:int, compSize:int, uncompSize:int, method:int, name:string}> */
    private array $entries = [];
    private string $filePath;
    private ?\ZipArchive $zipArchive = null;
    private int $totalUncompressed = 0;

    public function __construct(string $filePath)
    {
        if (!is_file($filePath)) {
            throw new RuntimeException('ZIP-Datei nicht lesbar.');
        }
        $probe = @fopen($filePath, 'rb');
        if ($probe === false) {
            throw new RuntimeException('ZIP-Datei nicht lesbar.');
        }
        fclose($probe);
        $this->filePath = $filePath;

        if (class_exists(\ZipArchive::class)) {
            $za = new \ZipArchive();
            if ($za->open($filePath) === true) {
                $this->zipArchive = $za;
                $count = min($za->numFiles, self::MAX_ENTRIES);
                for ($i = 0; $i < $count; $i++) {
                    $stat = $za->statIndex($i);
                    if (!$stat) {
                        continue;
                    }
                    $name = self::normalizePath((string)$stat['name']);
                    if ($name === '' || str_ends_with($name, '/')) {
                        continue;
                    }
                    $size = (int)($stat['size'] ?? 0);
                    $this->totalUncompressed += $size;
                    if ($this->totalUncompressed > self::MAX_TOTAL_UNCOMPRESSED) {
                        throw new RuntimeException('Archiv überschreitet die maximal zulässige entpackte Größe.');
                    }
                    $this->entries[$name] = [
                        'offset' => $i,
                        'compSize' => (int)($stat['comp_size'] ?? 0),
                        'uncompSize' => $size,
                        'method' => (int)($stat['comp_method'] ?? 0),
                        'name' => $name,
                    ];
                }
                return;
            }
        }

        // Reiner PHP/zlib-Fallback über Central Directory
        $this->parseCentralDirectory();
    }

    public function __destruct()
    {
        if ($this->zipArchive !== null) {
            @$this->zipArchive->close();
        }
    }

    /** @return string[] */
    public function listFiles(): array
    {
        return array_keys($this->entries);
    }

    public function has(string $path): bool
    {
        $norm = self::normalizePath($path);
        return isset($this->entries[$norm]);
    }

    public function get(string $path): ?string
    {
        $norm = self::normalizePath($path);
        if (!isset($this->entries[$norm])) {
            // Case-insensitive Fallback
            $lower = strtolower($norm);
            foreach ($this->entries as $k => $v) {
                if (strtolower($k) === $lower) {
                    $norm = $k;
                    break;
                }
            }
            if (!isset($this->entries[$norm])) {
                return null;
            }
        }

        $entry = $this->entries[$norm];
        if ($this->zipArchive !== null) {
            $data = $this->zipArchive->getFromIndex($entry['offset']);
            return $data === false ? null : $data;
        }

        $fp = fopen($this->filePath, 'rb');
        if ($fp === false) {
            return null;
        }
        try {
            fseek($fp, $entry['offset']);
            $header = fread($fp, 30);
            if ($header === false || strlen($header) < 30 || substr($header, 0, 4) !== "PK\x03\x04") {
                return null;
            }
            $u = unpack('vnameLen/vextraLen', substr($header, 26, 4));
            fseek($fp, $entry['offset'] + 30 + $u['nameLen'] + $u['extraLen']);
            $compressed = $entry['compSize'] > 0 ? fread($fp, $entry['compSize']) : '';
            if ($compressed === false) {
                return null;
            }
            if ($entry['method'] === 0) {
                return $compressed;
            }
            if ($entry['method'] === 8) {
                $inflated = @gzinflate($compressed);
                return $inflated === false ? null : $inflated;
            }
            return null;
        } finally {
            fclose($fp);
        }
    }

    public static function normalizePath(string $path): string
    {
        $path = str_replace('\\', '/', $path);
        $path = ltrim($path, '/');
        $parts = [];
        foreach (explode('/', $path) as $seg) {
            if ($seg === '' || $seg === '.') {
                continue;
            }
            if ($seg === '..') {
                // Zip-Slip verhindern
                if ($parts === []) {
                    return '';
                }
                array_pop($parts);
                continue;
            }
            if (str_contains($seg, "\0")) {
                return '';
            }
            $parts[] = $seg;
        }
        return implode('/', $parts);
    }

    private function parseCentralDirectory(): void
    {
        $size = filesize($this->filePath);
        if ($size === false || $size < 22) {
            throw new RuntimeException('Ungültige ZIP-Datei.');
        }

        $fp = fopen($this->filePath, 'rb');
        if ($fp === false) {
            throw new RuntimeException('ZIP-Datei konnte nicht geöffnet werden.');
        }

        try {
            $searchLen = min($size, 65557);
            fseek($fp, $size - $searchLen);
            $tail = fread($fp, $searchLen);
            if ($tail === false) {
                throw new RuntimeException('ZIP-Ende konnte nicht gelesen werden.');
            }
            $eocdPos = strrpos($tail, "PK\x05\x06");
            if ($eocdPos === false) {
                throw new RuntimeException('Kein gültiges ZIP-Archiv (EOCD fehlt).');
            }

            $eocd = unpack(
                'vdisk/vcdDisk/ventriesDisk/ventriesTotal/VcdSize/VcdOffset/vcommentLen',
                substr($tail, $eocdPos + 4, 18)
            );
            $cdOffset = (int)$eocd['cdOffset'];
            $cdSize = (int)$eocd['cdSize'];

            fseek($fp, $cdOffset);
            $cd = fread($fp, $cdSize);
            if ($cd === false) {
                throw new RuntimeException('ZIP Central Directory nicht lesbar.');
            }

            $pos = 0;
            $len = strlen($cd);
            $count = 0;
            while ($pos + 46 <= $len && $count < self::MAX_ENTRIES) {
                if (substr($cd, $pos, 4) !== "PK\x01\x02") {
                    break;
                }
                $hdr = unpack(
                    'vverMade/vverNeed/vflag/vmethod/vmodTime/vmodDate/Vcrc/VcompSize/VuncompSize/vnameLen/vextraLen/vcommentLen/vdiskStart/vinternalAttr/VexternalAttr/VlocalOffset',
                    substr($cd, $pos + 4, 42)
                );
                $rawName = substr($cd, $pos + 46, (int)$hdr['nameLen']);
                $pos += 46 + (int)$hdr['nameLen'] + (int)$hdr['extraLen'] + (int)$hdr['commentLen'];
                $count++;

                if (str_ends_with($rawName, '/')) {
                    continue;
                }
                $name = self::normalizePath($rawName);
                if ($name === '') {
                    continue;
                }
                $uncompSize = (int)$hdr['uncompSize'];
                $this->totalUncompressed += $uncompSize;
                if ($this->totalUncompressed > self::MAX_TOTAL_UNCOMPRESSED) {
                    throw new RuntimeException('Archiv überschreitet die maximal zulässige entpackte Größe.');
                }

                $this->entries[$name] = [
                    'offset' => (int)$hdr['localOffset'],
                    'compSize' => (int)$hdr['compSize'],
                    'uncompSize' => $uncompSize,
                    'method' => (int)$hdr['method'],
                    'name' => $name,
                ];
            }
        } finally {
            fclose($fp);
        }
    }
}
