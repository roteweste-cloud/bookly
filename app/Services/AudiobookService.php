<?php
declare(strict_types=1);

namespace Bookly\Services;

use Bookly\Bootstrap;
use Bookly\Database;
use RuntimeException;

/**
 * Zentrale Geschäftslogik für Hörbuch-Tracks: Validierung, Pure-PHP-Dauer-Analyse,
 * intelligentes Kapitel-Matching, SRT-Alignment, Bulk-Import & Summary-Aktualisierung.
 */
final class AudiobookService
{
    private const ALLOWED_AUDIO_EXT = ['m4a', 'mp3', 'ogg', 'opus', 'wav', 'aac', 'webm'];

    public static function mimeForAudioExtension(string $ext): string
    {
        return match (strtolower($ext)) {
            'm4a', 'mp4', 'm4b' => 'audio/mp4',
            'mp3' => 'audio/mpeg',
            'ogg' => 'audio/ogg',
            'opus' => 'audio/opus',
            'wav' => 'audio/wav',
            'aac' => 'audio/aac',
            'webm' => 'audio/webm',
            default => 'application/octet-stream',
        };
    }

    public static function isAllowedAudioExtension(string $ext): bool
    {
        return in_array(strtolower($ext), self::ALLOWED_AUDIO_EXT, true);
    }

    public static function validateAudioFile(string $filePath, string $originalFilename): array
    {
        $ext = strtolower(pathinfo($originalFilename, PATHINFO_EXTENSION));
        if (!self::isAllowedAudioExtension($ext)) {
            throw new RuntimeException('Nicht unterstütztes Audioformat. Erlaubt sind .m4a, .mp3, .ogg, .opus, .wav, .aac und .webm.');
        }

        if (!is_file($filePath) || !is_readable($filePath)) {
            throw new RuntimeException('Audiodatei konnte nicht gelesen werden.');
        }

        $size = (int)(filesize($filePath) ?: 0);
        if ($size <= 128) {
            throw new RuntimeException('Die hochgeladene Audiodatei ist leer oder zu klein.');
        }

        $fp = fopen($filePath, 'rb');
        if ($fp === false) {
            throw new RuntimeException('Audiodatei konnte nicht geöffnet werden.');
        }
        $head = (string)fread($fp, 32);
        fclose($fp);

        $validMagic = match ($ext) {
            'm4a' => strlen($head) >= 8 && substr($head, 4, 4) === 'ftyp',
            'mp3' => str_starts_with($head, 'ID3')
                || (strlen($head) >= 2 && ord($head[0]) === 0xFF && (ord($head[1]) & 0xE0) === 0xE0),
            'ogg', 'opus' => str_starts_with($head, 'OggS'),
            'wav' => str_starts_with($head, 'RIFF') && substr($head, 8, 4) === 'WAVE',
            'aac' => strlen($head) >= 2 && ord($head[0]) === 0xFF && (ord($head[1]) & 0xF0) === 0xF0,
            'webm' => str_starts_with($head, "\x1A\x45\xDF\xA3"),
            default => false,
        };

        if (!$validMagic) {
            throw new RuntimeException("Die Datei „{$originalFilename}“ hat keinen gültigen {$ext}-Audio-Header.");
        }

        return [
            'ext' => $ext,
            'mime' => self::mimeForAudioExtension($ext),
            'size' => $size,
        ];
    }

    /**
     * Ermittelt die Audiodauer in Sekunden in reinem PHP (ohne ffprobe/ffmpeg).
     */
    public static function probeDurationSec(string $filePath, string $ext): float
    {
        $ext = strtolower($ext);
        try {
            return match ($ext) {
                'm4a', 'mp4', 'm4b' => self::probeMp4Duration($filePath),
                'wav' => self::probeWavDuration($filePath),
                'mp3' => self::probeMp3Duration($filePath),
                'ogg', 'opus' => self::probeOggDuration($filePath),
                default => 0.0,
            };
        } catch (\Throwable) {
            return 0.0;
        }
    }

    private static function probeMp4Duration(string $filePath): float
    {
        $fp = fopen($filePath, 'rb');
        if ($fp === false) {
            return 0.0;
        }
        $fileSize = (int)(filesize($filePath) ?: 0);
        try {
            $pos = 0;
            while ($pos + 8 <= $fileSize) {
                fseek($fp, $pos);
                $hdr = fread($fp, 8);
                if ($hdr === false || strlen($hdr) < 8) {
                    break;
                }
                $u = unpack('Nsize/a4type', $hdr);
                $size = (int)$u['size'];
                $type = (string)$u['type'];
                $hdrLen = 8;

                if ($size === 1) {
                    $extBytes = fread($fp, 8);
                    if ($extBytes === false || strlen($extBytes) < 8) {
                        break;
                    }
                    $size = (int)unpack('Jsize', $extBytes)['size'];
                    $hdrLen = 16;
                } elseif ($size === 0) {
                    $size = $fileSize - $pos;
                }

                if ($size < $hdrLen || $pos + $size > $fileSize) {
                    break;
                }

                if ($type === 'moov') {
                    // Innerhalb von moov nach mvhd suchen
                    $innerPos = $pos + $hdrLen;
                    $moovEnd = $pos + $size;
                    while ($innerPos + 8 <= $moovEnd) {
                        fseek($fp, $innerPos);
                        $ih = fread($fp, 8);
                        if ($ih === false || strlen($ih) < 8) {
                            break;
                        }
                        $iu = unpack('Nsize/a4type', $ih);
                        $iSize = (int)$iu['size'];
                        $iType = (string)$iu['type'];
                        $iHdrLen = 8;
                        if ($iSize === 1) {
                            $eb = fread($fp, 8);
                            if ($eb === false || strlen($eb) < 8) {
                                break;
                            }
                            $iSize = (int)unpack('Jsize', $eb)['size'];
                            $iHdrLen = 16;
                        } elseif ($iSize === 0) {
                            $iSize = $moovEnd - $innerPos;
                        }
                        if ($iSize < $iHdrLen) {
                            break;
                        }
                        if ($iType === 'mvhd') {
                            $body = fread($fp, min(36, $iSize - $iHdrLen));
                            if ($body === false || strlen($body) < 20) {
                                return 0.0;
                            }
                            $version = ord($body[0]);
                            if ($version === 0 && strlen($body) >= 20) {
                                $vals = unpack('Nts/Ndur', substr($body, 12, 8));
                                $ts = (int)$vals['ts'];
                                $dur = (int)$vals['dur'];
                                return $ts > 0 ? round($dur / $ts, 2) : 0.0;
                            }
                            if ($version === 1 && strlen($body) >= 32) {
                                $vals = unpack('Nts/Jdur', substr($body, 20, 12));
                                $ts = (int)$vals['ts'];
                                $dur = (int)$vals['dur'];
                                return $ts > 0 ? round($dur / $ts, 2) : 0.0;
                            }
                            return 0.0;
                        }
                        $innerPos += $iSize;
                    }
                    return 0.0;
                }

                $pos += $size;
            }
        } finally {
            fclose($fp);
        }
        return 0.0;
    }

    private static function probeWavDuration(string $filePath): float
    {
        $fp = fopen($filePath, 'rb');
        if ($fp === false) {
            return 0.0;
        }
        $fileSize = (int)(filesize($filePath) ?: 0);
        try {
            $riff = fread($fp, 12);
            if ($riff === false || strlen($riff) < 12 || !str_starts_with($riff, 'RIFF') || substr($riff, 8, 4) !== 'WAVE') {
                return 0.0;
            }
            $byteRate = 0;
            $dataSize = 0;
            $pos = 12;
            while ($pos + 8 <= $fileSize) {
                fseek($fp, $pos);
                $ch = fread($fp, 8);
                if ($ch === false || strlen($ch) < 8) {
                    break;
                }
                $id = substr($ch, 0, 4);
                $sz = (int)unpack('Vsz', substr($ch, 4, 4))['sz'];
                if ($id === 'fmt ' && $sz >= 16) {
                    $fmt = fread($fp, 16);
                    if ($fmt !== false && strlen($fmt) >= 16) {
                        $byteRate = (int)unpack('Vbr', substr($fmt, 8, 4))['br'];
                    }
                } elseif ($id === 'data') {
                    $dataSize = $sz;
                    break;
                }
                $pos += 8 + $sz + ($sz % 2);
            }
            return ($byteRate > 0 && $dataSize > 0) ? round($dataSize / $byteRate, 2) : 0.0;
        } finally {
            fclose($fp);
        }
    }

    private static function probeMp3Duration(string $filePath): float
    {
        $fp = fopen($filePath, 'rb');
        if ($fp === false) {
            return 0.0;
        }
        $fileSize = (int)(filesize($filePath) ?: 0);
        try {
            $offset = 0;
            $head = fread($fp, 10);
            if ($head !== false && strlen($head) === 10 && str_starts_with($head, 'ID3')) {
                $tagSize = ((ord($head[6]) & 0x7F) << 21)
                    | ((ord($head[7]) & 0x7F) << 14)
                    | ((ord($head[8]) & 0x7F) << 7)
                    | (ord($head[9]) & 0x7F);
                $offset = 10 + $tagSize;
            }
            fseek($fp, $offset);
            $buf = fread($fp, 8192);
            if ($buf === false || strlen($buf) < 4) {
                return 0.0;
            }

            // Ersten gültigen MPEG-Audio-Frame finden
            $len = strlen($buf);
            $bitratesV1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
            $bitratesV2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
            $sampleRates = [
                3 => [44100, 48000, 32000], // MPEG 1
                2 => [22050, 24000, 16000], // MPEG 2
                0 => [11025, 12000, 8000],  // MPEG 2.5
            ];

            for ($i = 0; $i < $len - 4; $i++) {
                if (ord($buf[$i]) !== 0xFF || (ord($buf[$i + 1]) & 0xE0) !== 0xE0) {
                    continue;
                }
                $b1 = ord($buf[$i + 1]);
                $b2 = ord($buf[$i + 2]);
                $b3 = ord($buf[$i + 3]);
                $ver = ($b1 >> 3) & 0x03;
                $layer = ($b1 >> 1) & 0x03;
                $brIdx = ($b2 >> 4) & 0x0F;
                $srIdx = ($b2 >> 2) & 0x03;
                if ($ver === 1 || $layer !== 1 || $brIdx === 0 || $brIdx === 15 || $srIdx === 3) {
                    continue;
                }
                $sr = $sampleRates[$ver][$srIdx] ?? 0;
                if ($sr <= 0) {
                    continue;
                }
                $samplesPerFrame = $ver === 3 ? 1152 : 576;
                $channelMode = ($b3 >> 6) & 0x03;
                $sideInfo = $ver === 3 ? ($channelMode === 3 ? 17 : 32) : ($channelMode === 3 ? 9 : 17);

                // Xing / Info VBR-Header prüfen
                $xingPos = $i + 4 + $sideInfo;
                if ($xingPos + 12 <= $len) {
                    $tag = substr($buf, $xingPos, 4);
                    if ($tag === 'Xing' || $tag === 'Info') {
                        $flags = (int)unpack('Nf', substr($buf, $xingPos + 4, 4))['f'];
                        if (($flags & 0x01) !== 0) {
                            $frames = (int)unpack('Nfr', substr($buf, $xingPos + 8, 4))['fr'];
                            if ($frames > 0) {
                                return round(($frames * $samplesPerFrame) / $sr, 2);
                            }
                        }
                    }
                }

                // CBR-Schätzung über Frame-Bitrate
                $kbps = $ver === 3 ? ($bitratesV1L3[$brIdx] ?? 0) : ($bitratesV2L3[$brIdx] ?? 0);
                if ($kbps > 0) {
                    $audioBytes = max(0, $fileSize - $offset - $i);
                    return round(($audioBytes * 8) / ($kbps * 1000), 2);
                }
            }
        } finally {
            fclose($fp);
        }
        return 0.0;
    }

    private static function probeOggDuration(string $filePath): float
    {
        $fp = fopen($filePath, 'rb');
        if ($fp === false) {
            return 0.0;
        }
        $fileSize = (int)(filesize($filePath) ?: 0);
        try {
            $head = fread($fp, 64);
            if ($head === false || !str_starts_with($head, 'OggS')) {
                return 0.0;
            }
            $sampleRate = 0;
            if (str_contains($head, 'OpusHead')) {
                $sampleRate = 48000;
            } elseif (($vPos = strpos($head, "\x01vorbis")) !== false && strlen($head) >= $vPos + 16) {
                $sampleRate = (int)unpack('Vsr', substr($head, $vPos + 12, 4))['sr'];
            }
            if ($sampleRate <= 0) {
                return 0.0;
            }
            $tailLen = min(65536, $fileSize);
            fseek($fp, $fileSize - $tailLen);
            $tail = fread($fp, $tailLen);
            if ($tail === false) {
                return 0.0;
            }
            $lastOgg = strrpos($tail, 'OggS');
            if ($lastOgg === false || $lastOgg + 14 > strlen($tail)) {
                return 0.0;
            }
            $lo = (int)unpack('Vlo', substr($tail, $lastOgg + 6, 4))['lo'];
            $hi = (int)unpack('Vhi', substr($tail, $lastOgg + 10, 4))['hi'];
            $granule = ($hi << 32) | $lo;
            return $granule > 0 ? round($granule / $sampleRate, 2) : 0.0;
        } finally {
            fclose($fp);
        }
    }

    /**
     * Lädt die Kapitel-Liste aus dem Buch-Manifest.
     *
     * @return list<array{index: int, title: string, char_count: int, word_count: int}>
     */
    public static function loadBookChapters(array $book): array
    {
        $mPath = Bootstrap::storagePath("books/{$book['uuid']}/manifest.json");
        if (!is_file($mPath)) {
            return [];
        }
        $manifest = json_decode((string)file_get_contents($mPath), true);
        return is_array($manifest['chapters'] ?? null) ? $manifest['chapters'] : [];
    }

    /**
     * Ordnet Audiodateinamen intelligent den Textkapiteln eines Buches zu
     * (überspringt Cover/Titelseite, erkennt Kapitelnummern & Titelähnlichkeit).
     *
     * @param list<string> $filenames
     * @param list<array<string, mixed>> $chapters
     * @return array<string, int|null> filename => chapter_index
     */
    public static function matchFilenamesToChapters(array $filenames, array $chapters): array
    {
        if ($filenames === [] || $chapters === []) {
            return [];
        }

        $usedChapters = [];
        $mapping = [];

        $normTitle = static function (string $s): string {
            $s = pathinfo($s, PATHINFO_FILENAME);
            $s = preg_replace('/^\d+[\s._-]+/', '', $s) ?? $s;
            $s = mb_strtolower($s, 'UTF-8');
            $s = str_replace(['–', '—', '-', ':', ';', ',', '.', '!', '?', '„', '“', '"', "'", '(', ')'], ' ', $s);
            return trim(preg_replace('/\s+/u', ' ', $s) ?? '');
        };

        $extractChapterNum = static function (string $s): ?int {
            if (preg_match('/\b(?:kapitel|chapter|kap\.?|teil|part)\s*(\d+)\b/iu', $s, $m)) {
                return (int)$m[1];
            }
            return null;
        };

        $isFrontmatter = static function (array $ch): bool {
            $chars = (int)($ch['char_count'] ?? 0);
            $title = mb_strtolower((string)($ch['title'] ?? ''), 'UTF-8');
            if ($chars < 200) {
                return true;
            }
            if ($chars < 1800 && preg_match('/^(cover|titel|titelseite|impressum|copyright|widmung|inhalt|inhaltsverzeichnis|vorbemerkung|buchtitel)/u', $title)) {
                return true;
            }
            return false;
        };

        $chNorms = [];
        $chNums = [];
        foreach ($chapters as $ch) {
            $cIdx = (int)$ch['index'];
            $chNorms[$cIdx] = $normTitle((string)($ch['title'] ?? ''));
            $chNums[$cIdx] = $extractChapterNum((string)($ch['title'] ?? ''));
        }

        // Runde 1: Exakter/hoher Titel-Match oder expliziter Kapitelnummern-Match
        foreach ($filenames as $fname) {
            $fNorm = $normTitle($fname);
            $fNum = $extractChapterNum($fname);
            $fTokens = array_values(array_unique(preg_split('/\s+/u', $fNorm, -1, PREG_SPLIT_NO_EMPTY) ?: []));

            $bestIdx = null;
            $bestScore = 0.0;

            foreach ($chapters as $ch) {
                $cIdx = (int)$ch['index'];
                if (isset($usedChapters[$cIdx])) {
                    continue;
                }
                if ((int)($ch['char_count'] ?? 0) === 0) {
                    continue;
                }

                $cNorm = $chNorms[$cIdx];
                $score = 0.0;

                if ($fNorm !== '' && $cNorm !== '') {
                    if ($fNorm === $cNorm) {
                        $score = 1.0;
                    } elseif (str_contains($cNorm, $fNorm) || str_contains($fNorm, $cNorm)) {
                        $score = 0.88;
                    } else {
                        $cTokens = array_values(array_unique(preg_split('/\s+/u', $cNorm, -1, PREG_SPLIT_NO_EMPTY) ?: []));
                        if ($fTokens !== [] && $cTokens !== []) {
                            $common = count(array_intersect($fTokens, $cTokens));
                            $dice = (2.0 * $common) / (count($fTokens) + count($cTokens));
                            $score = $dice;
                        }
                    }
                }

                if ($fNum !== null && $chNums[$cIdx] !== null && $fNum === $chNums[$cIdx]) {
                    $score = max($score, 0.78);
                    if ($score >= 0.78) {
                        $score += 0.15;
                    }
                }

                if ($score > $bestScore) {
                    $bestScore = $score;
                    $bestIdx = $cIdx;
                }
            }

            if ($bestIdx !== null && $bestScore >= 0.55) {
                $mapping[$fname] = $bestIdx;
                $usedChapters[$bestIdx] = true;
            } else {
                $mapping[$fname] = null;
            }
        }

        // Runde 2: Sequenzieller Fallback für nicht zugeordnete Dateien (Frontmatter überspringen)
        $remainingChapters = [];
        foreach ($chapters as $ch) {
            $cIdx = (int)$ch['index'];
            if (!isset($usedChapters[$cIdx]) && !$isFrontmatter($ch)) {
                $remainingChapters[] = $cIdx;
            }
        }
        $remPtr = 0;
        foreach ($filenames as $fname) {
            if ($mapping[$fname] !== null) {
                continue;
            }
            if (isset($remainingChapters[$remPtr])) {
                $mapping[$fname] = $remainingChapters[$remPtr];
                $usedChapters[$remainingChapters[$remPtr]] = true;
                $remPtr++;
            }
        }

        return $mapping;
    }

    /**
     * Speichert oder aktualisiert einen Audio-Track für ein Buchkapitel (optional inkl. SRT).
     */
    public static function upsertTrack(
        array $book,
        int $chapterIndex,
        string $audioTmpPath,
        string $audioFilename,
        ?string $srtContent = null,
        ?float $clientDurationSec = null
    ): array {
        $bookId = (int)$book['id'];
        $uuid = (string)$book['uuid'];
        $chapters = self::loadBookChapters($book);
        if ($chapterIndex < 0 || ($chapters !== [] && $chapterIndex >= count($chapters))) {
            throw new RuntimeException('Ungültiger Kapitel-Index.');
        }

        $info = self::validateAudioFile($audioTmpPath, $audioFilename);
        $durationSec = self::probeDurationSec($audioTmpPath, $info['ext']);
        if ($durationSec <= 0.0 && $clientDurationSec !== null && $clientDurationSec > 0.0) {
            $durationSec = round($clientDurationSec, 2);
        }

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT * FROM audiobook_tracks WHERE book_id = ? AND chapter_index = ?');
        $stmt->execute([$bookId, $chapterIndex]);
        $existing = $stmt->fetch();

        // Falls bestehendes Audio eine andere Endung hatte, alte Audiodatei aufräumen
        if ($existing && !empty($existing['audio_path'])) {
            $oldExt = strtolower(pathinfo((string)$existing['audio_path'], PATHINFO_EXTENSION));
            if ($oldExt !== $info['ext']) {
                $oldFull = Bootstrap::storagePath((string)$existing['audio_path']);
                if (is_file($oldFull)) {
                    @unlink($oldFull);
                }
            }
        }

        $audioRelPath = AudiobookStorage::saveAudioFile($uuid, $chapterIndex, $audioTmpPath, $info['ext']);

        $srtRelPath = $existing ? (string)($existing['srt_path'] ?? '') : '';
        $syncRelPath = $existing ? (string)($existing['sync_path'] ?? '') : '';
        $syncMode = $existing ? (string)($existing['sync_mode'] ?? 'estimated') : 'estimated';
        $cueCount = $existing ? (int)($existing['cue_count'] ?? 0) : 0;
        $matchRatio = $existing ? (float)($existing['match_ratio'] ?? 0.0) : 0.0;

        if ($srtContent !== null && trim($srtContent) !== '') {
            $aligned = self::alignAndStoreSrt($book, $chapterIndex, $srtContent);
            $srtRelPath = $aligned['srt_path'];
            $syncRelPath = $aligned['sync_path'];
            $syncMode = $aligned['sync_mode'];
            $cueCount = $aligned['cue_count'];
            $matchRatio = $aligned['match_ratio'];
            if ($durationSec <= 0.0 && $aligned['last_cue_end_sec'] > 0.0) {
                $durationSec = $aligned['last_cue_end_sec'];
            }
        }

        $now = Bootstrap::now();
        $cleanName = mb_substr(basename($audioFilename), 0, 250);

        if ($existing) {
            $pdo->prepare(
                'UPDATE audiobook_tracks
                 SET audio_path = ?, audio_mime = ?, audio_filename = ?, file_size = ?, duration_sec = ?,
                     srt_path = ?, sync_path = ?, sync_mode = ?, cue_count = ?, match_ratio = ?, updated_at = ?
                 WHERE id = ?'
            )->execute([
                $audioRelPath,
                $info['mime'],
                $cleanName,
                $info['size'],
                $durationSec,
                $srtRelPath,
                $syncRelPath,
                $syncMode,
                $cueCount,
                $matchRatio,
                $now,
                (int)$existing['id'],
            ]);
            $trackId = (int)$existing['id'];
        } else {
            $pdo->prepare(
                'INSERT INTO audiobook_tracks (
                    book_id, chapter_index, sort_order, storage_driver,
                    audio_path, audio_mime, audio_filename, file_size, duration_sec,
                    srt_path, sync_path, sync_mode, cue_count, match_ratio,
                    created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )->execute([
                $bookId,
                $chapterIndex,
                $chapterIndex,
                AudiobookStorage::DRIVER_LOCAL,
                $audioRelPath,
                $info['mime'],
                $cleanName,
                $info['size'],
                $durationSec,
                $srtRelPath,
                $syncRelPath,
                $syncMode,
                $cueCount,
                $matchRatio,
                $now,
                $now,
            ]);
            $trackId = (int)$pdo->lastInsertId();
        }

        self::refreshBookSummary($bookId);

        $row = $pdo->prepare('SELECT * FROM audiobook_tracks WHERE id = ?');
        $row->execute([$trackId]);
        return $row->fetch() ?: [];
    }

    /**
     * Hängt eine .srt/.vtt-Datei an einen bestehenden Kapitel-Track an und berechnet das Alignment.
     */
    public static function attachSrt(array $book, int $chapterIndex, string $srtContent): array
    {
        $bookId = (int)$book['id'];
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT * FROM audiobook_tracks WHERE book_id = ? AND chapter_index = ?');
        $stmt->execute([$bookId, $chapterIndex]);
        $track = $stmt->fetch();
        if (!$track) {
            throw new RuntimeException('Für dieses Kapitel ist noch keine Audiodatei hinterlegt.');
        }

        $aligned = self::alignAndStoreSrt($book, $chapterIndex, $srtContent);
        $dur = (float)$track['duration_sec'];
        if ($dur <= 0.0 && $aligned['last_cue_end_sec'] > 0.0) {
            $dur = $aligned['last_cue_end_sec'];
        }

        $pdo->prepare(
            'UPDATE audiobook_tracks
             SET srt_path = ?, sync_path = ?, sync_mode = ?, cue_count = ?, match_ratio = ?, duration_sec = ?, updated_at = ?
             WHERE id = ?'
        )->execute([
            $aligned['srt_path'],
            $aligned['sync_path'],
            $aligned['sync_mode'],
            $aligned['cue_count'],
            $aligned['match_ratio'],
            $dur,
            Bootstrap::now(),
            (int)$track['id'],
        ]);

        self::refreshBookSummary($bookId);

        $row = $pdo->prepare('SELECT * FROM audiobook_tracks WHERE id = ?');
        $row->execute([(int)$track['id']]);
        return $row->fetch() ?: [];
    }

    /**
     * Ordnet einen vorhandenen Track einem anderen Buchkapitel zu (inkl. Neu-Alignment bei vorhandener SRT).
     */
    public static function reassignTrackChapter(array $book, int $trackId, int $newChapterIndex): array
    {
        $bookId = (int)$book['id'];
        $chapters = self::loadBookChapters($book);
        if ($newChapterIndex < 0 || ($chapters !== [] && $newChapterIndex >= count($chapters))) {
            throw new RuntimeException('Ungültiger Ziel-Kapitel-Index.');
        }

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT * FROM audiobook_tracks WHERE id = ? AND book_id = ?');
        $stmt->execute([$trackId, $bookId]);
        $track = $stmt->fetch();
        if (!$track) {
            throw new RuntimeException('Hörbuch-Kapitel nicht gefunden.');
        }

        if ((int)$track['chapter_index'] === $newChapterIndex) {
            return $track;
        }

        $conflict = $pdo->prepare('SELECT id FROM audiobook_tracks WHERE book_id = ? AND chapter_index = ? AND id != ?');
        $conflict->execute([$bookId, $newChapterIndex, $trackId]);
        if ($conflict->fetchColumn()) {
            throw new RuntimeException('Dem Zielkapitel ist bereits eine andere Audiodatei zugeordnet.');
        }

        $renamed = AudiobookStorage::renameTrackFilesForChapter((string)$book['uuid'], $track, $newChapterIndex);
        $syncPath = '';
        $syncMode = 'estimated';
        $cueCount = 0;
        $matchRatio = 0.0;

        if ($renamed['srt_path'] !== '') {
            $rawSrt = AudiobookStorage::readRawFile($renamed['srt_path']);
            if ($rawSrt !== null && trim($rawSrt) !== '') {
                $aligned = self::alignAndStoreSrt($book, $newChapterIndex, $rawSrt);
                $renamed['srt_path'] = $aligned['srt_path'];
                $syncPath = $aligned['sync_path'];
                $syncMode = $aligned['sync_mode'];
                $cueCount = $aligned['cue_count'];
                $matchRatio = $aligned['match_ratio'];
            }
        }

        $pdo->prepare(
            'UPDATE audiobook_tracks
             SET chapter_index = ?, sort_order = ?, audio_path = ?, srt_path = ?, sync_path = ?,
                 sync_mode = ?, cue_count = ?, match_ratio = ?, updated_at = ?
             WHERE id = ?'
        )->execute([
            $newChapterIndex,
            $newChapterIndex,
            $renamed['audio_path'],
            $renamed['srt_path'],
            $syncPath,
            $syncMode,
            $cueCount,
            $matchRatio,
            Bootstrap::now(),
            $trackId,
        ]);

        $row = $pdo->prepare('SELECT * FROM audiobook_tracks WHERE id = ?');
        $row->execute([$trackId]);
        return $row->fetch() ?: [];
    }

    public static function deleteTrack(array $book, int $trackId): void
    {
        $bookId = (int)$book['id'];
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT * FROM audiobook_tracks WHERE id = ? AND book_id = ?');
        $stmt->execute([$trackId, $bookId]);
        $track = $stmt->fetch();
        if (!$track) {
            throw new RuntimeException('Hörbuch-Kapitel nicht gefunden.');
        }

        AudiobookStorage::deleteTrackFiles($track);
        $pdo->prepare('DELETE FROM audiobook_tracks WHERE id = ?')->execute([$trackId]);
        self::refreshBookSummary($bookId);
    }

    public static function deleteAllTracks(array $book): void
    {
        $bookId = (int)$book['id'];
        AudiobookStorage::deleteAllForBook((string)$book['uuid']);
        Database::pdo()->prepare('DELETE FROM audiobook_tracks WHERE book_id = ?')->execute([$bookId]);
        self::refreshBookSummary($bookId);
    }

    /**
     * Richtet nach einem Markdown-Reupload alle vorhandenen SRT-Tracks neu am aktualisierten Text aus.
     */
    public static function realignAllTracksForBook(array $book): int
    {
        $bookId = (int)$book['id'];
        $pdo = Database::pdo();
        $stmt = $pdo->prepare("SELECT * FROM audiobook_tracks WHERE book_id = ? AND srt_path != ''");
        $stmt->execute([$bookId]);
        $tracks = $stmt->fetchAll();

        $realigned = 0;
        foreach ($tracks as $track) {
            $rawSrt = AudiobookStorage::readRawFile((string)$track['srt_path']);
            if ($rawSrt === null || trim($rawSrt) === '') {
                continue;
            }
            $cIdx = (int)$track['chapter_index'];
            $chFile = Bootstrap::storagePath("books/{$book['uuid']}/chapters/{$cIdx}.html");
            if (!is_file($chFile)) {
                continue;
            }
            $aligned = self::alignAndStoreSrt($book, $cIdx, $rawSrt);
            $pdo->prepare(
                'UPDATE audiobook_tracks SET sync_path = ?, sync_mode = ?, cue_count = ?, match_ratio = ?, updated_at = ? WHERE id = ?'
            )->execute([
                $aligned['sync_path'],
                $aligned['sync_mode'],
                $aligned['cue_count'],
                $aligned['match_ratio'],
                Bootstrap::now(),
                (int)$track['id'],
            ]);
            $realigned++;
        }

        return $realigned;
    }

    /**
     * Bulk-Import eines lokalen Verzeichnisses (.m4a/.mp3 + optionale gleichnamige .srt/.vtt) für CLI/SSH.
     */
    public static function importDirectory(int $bookId, string $dirPath, bool $dryRun = false): array
    {
        if (!is_dir($dirPath)) {
            throw new RuntimeException("Verzeichnis nicht gefunden: {$dirPath}");
        }

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT * FROM books WHERE id = ?');
        $stmt->execute([$bookId]);
        $book = $stmt->fetch();
        if (!$book) {
            throw new RuntimeException("Buch mit ID {$bookId} nicht gefunden.");
        }

        $chapters = self::loadBookChapters($book);
        if ($chapters === []) {
            throw new RuntimeException('Das Buch enthält keine Textkapitel im Manifest.');
        }

        $audioFiles = [];
        $srtByBase = [];
        foreach (scandir($dirPath) ?: [] as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $full = rtrim($dirPath, '/\\') . DIRECTORY_SEPARATOR . $entry;
            if (!is_file($full)) {
                continue;
            }
            $ext = strtolower(pathinfo($entry, PATHINFO_EXTENSION));
            $base = mb_strtolower(pathinfo($entry, PATHINFO_FILENAME), 'UTF-8');
            if (self::isAllowedAudioExtension($ext)) {
                $audioFiles[] = $entry;
            } elseif ($ext === 'srt' || $ext === 'vtt') {
                $srtByBase[$base] = $full;
            }
        }

        natsort($audioFiles);
        $audioFiles = array_values($audioFiles);
        $mapping = self::matchFilenamesToChapters($audioFiles, $chapters);

        $chapterTitles = [];
        foreach ($chapters as $ch) {
            $chapterTitles[(int)$ch['index']] = (string)$ch['title'];
        }

        $items = [];
        $imported = 0;
        $skipped = 0;

        foreach ($audioFiles as $fname) {
            $targetCh = $mapping[$fname] ?? null;
            $base = mb_strtolower(pathinfo($fname, PATHINFO_FILENAME), 'UTF-8');
            $srtFull = $srtByBase[$base] ?? null;
            $fullAudio = rtrim($dirPath, '/\\') . DIRECTORY_SEPARATOR . $fname;

            if ($targetCh === null) {
                $skipped++;
                $items[] = [
                    'file' => $fname,
                    'chapter_index' => null,
                    'chapter_title' => null,
                    'has_srt' => $srtFull !== null,
                    'status' => 'skipped_no_chapter',
                ];
                continue;
            }

            if ($dryRun) {
                $items[] = [
                    'file' => $fname,
                    'chapter_index' => $targetCh,
                    'chapter_title' => $chapterTitles[$targetCh] ?? "Kapitel {$targetCh}",
                    'has_srt' => $srtFull !== null,
                    'status' => 'dry_run',
                ];
                continue;
            }

            $srtRaw = $srtFull !== null ? (file_get_contents($srtFull) ?: null) : null;
            $track = self::upsertTrack($book, $targetCh, $fullAudio, $fname, $srtRaw);
            $imported++;
            $items[] = [
                'file' => $fname,
                'chapter_index' => $targetCh,
                'chapter_title' => $chapterTitles[$targetCh] ?? "Kapitel {$targetCh}",
                'duration_sec' => (float)($track['duration_sec'] ?? 0),
                'sync_mode' => (string)($track['sync_mode'] ?? 'estimated'),
                'cue_count' => (int)($track['cue_count'] ?? 0),
                'match_ratio' => (float)($track['match_ratio'] ?? 0),
                'status' => 'imported',
            ];
        }

        return [
            'book_id' => $bookId,
            'book_title' => (string)$book['title'],
            'dry_run' => $dryRun,
            'total_audio_files' => count($audioFiles),
            'imported' => $imported,
            'skipped' => $skipped,
            'items' => $items,
        ];
    }

    public static function listTracksForBook(array $book, string $apiPrefix): array
    {
        $pdo = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT * FROM audiobook_tracks WHERE book_id = ? ORDER BY sort_order ASC, chapter_index ASC'
        );
        $stmt->execute([(int)$book['id']]);
        $rows = $stmt->fetchAll();

        $chapters = self::loadBookChapters($book);
        $titles = [];
        foreach ($chapters as $ch) {
            $titles[(int)$ch['index']] = (string)$ch['title'];
        }

        $tracks = [];
        foreach ($rows as $r) {
            $cIdx = (int)$r['chapter_index'];
            $tracks[] = [
                'id' => (int)$r['id'],
                'book_id' => (int)$r['book_id'],
                'chapter_index' => $cIdx,
                'chapter_title' => $titles[$cIdx] ?? ('Kapitel ' . ($cIdx + 1)),
                'audio_filename' => (string)$r['audio_filename'],
                'audio_mime' => (string)$r['audio_mime'],
                'file_size' => (int)$r['file_size'],
                'duration_sec' => (float)$r['duration_sec'],
                'sync_mode' => (string)$r['sync_mode'],
                'has_srt' => (string)$r['srt_path'] !== '',
                'cue_count' => (int)$r['cue_count'],
                'match_ratio' => (float)$r['match_ratio'],
                'audio_url' => Bootstrap::$basePath . "{$apiPrefix}/audio/{$cIdx}",
                'sync_url' => Bootstrap::$basePath . "{$apiPrefix}/audio/{$cIdx}/sync",
                'updated_at' => (string)$r['updated_at'],
            ];
        }

        return $tracks;
    }

    public static function refreshBookSummary(int $bookId): void
    {
        $pdo = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0) AS dur, COALESCE(SUM(file_size), 0) AS sz
             FROM audiobook_tracks WHERE book_id = ?'
        );
        $stmt->execute([$bookId]);
        $agg = $stmt->fetch() ?: ['cnt' => 0, 'dur' => 0, 'sz' => 0];
        $cnt = (int)$agg['cnt'];
        $dur = round((float)$agg['dur'], 2);
        $sz = (int)$agg['sz'];

        $pdo->prepare(
            'UPDATE books
             SET has_audiobook = ?, audio_track_count = ?, audio_total_duration_sec = ?, audio_total_size = ?, updated_at = ?
             WHERE id = ?'
        )->execute([$cnt > 0 ? 1 : 0, $cnt, $dur, $sz, Bootstrap::now(), $bookId]);
    }

    private static function alignAndStoreSrt(array $book, int $chapterIndex, string $srtContent): array
    {
        $cues = SrtAlignmentService::parseSubtitles($srtContent);
        if ($cues === []) {
            throw new RuntimeException('Die hochgeladene .srt/.vtt-Datei enthält keine gültigen Zeitstempel.');
        }

        $chFile = Bootstrap::storagePath("books/{$book['uuid']}/chapters/{$chapterIndex}.html");
        $plain = is_file($chFile)
            ? HtmlSanitizer::extractPlainText((string)file_get_contents($chFile))
            : '';

        $aligned = SrtAlignmentService::alignCuesToPlainText($cues, $plain);
        $srtRelPath = AudiobookStorage::saveSrtFile((string)$book['uuid'], $chapterIndex, $srtContent);
        $syncRelPath = AudiobookStorage::saveSyncJson((string)$book['uuid'], $chapterIndex, $aligned);

        $lastCue = end($cues);
        $lastEndSec = is_array($lastCue) ? round(((int)$lastCue['e']) / 1000.0, 2) : 0.0;

        return [
            'srt_path' => $srtRelPath,
            'sync_path' => $syncRelPath,
            'sync_mode' => $aligned['mode'],
            'cue_count' => $aligned['cue_count'],
            'match_ratio' => $aligned['match_ratio'],
            'last_cue_end_sec' => $lastEndSec,
        ];
    }
}
