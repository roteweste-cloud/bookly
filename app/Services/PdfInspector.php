<?php
declare(strict_types=1);

namespace Bookly\Services;

/**
 * Leichtgewichtiger, reiner PHP-PDF-Metadaten-Inspektor (ohne externe Tools).
 */
final class PdfInspector
{
    /**
     * @return array{title:string, author:string}
     */
    public static function inspect(string $filePath): array
    {
        $meta = ['title' => '', 'author' => ''];
        $fp = @fopen($filePath, 'rb');
        if ($fp === false) {
            return $meta;
        }
        $size = filesize($filePath) ?: 0;
        $head = fread($fp, min(65536, max(1, $size))) ?: '';
        $tail = '';
        if ($size > 65536) {
            fseek($fp, max(0, $size - 65536));
            $tail = fread($fp, 65536) ?: '';
        }
        fclose($fp);

        $sample = $head . "\n" . $tail;
        if (preg_match('/\/Title\s*\(([^)]{1,240})\)/', $sample, $m)) {
            $meta['title'] = self::cleanPdfString($m[1]);
        }
        if (preg_match('/\/Author\s*\(([^)]{1,240})\)/', $sample, $m)) {
            $meta['author'] = self::cleanPdfString($m[1]);
        }
        return $meta;
    }

    private static function cleanPdfString(string $raw): string
    {
        $raw = str_replace(['\\(', '\\)', '\\\\'], ['(', ')', '\\'], $raw);
        if (str_starts_with($raw, "\xFE\xFF")) {
            $conv = @mb_convert_encoding(substr($raw, 2), 'UTF-8', 'UTF-16BE');
            if ($conv !== false) {
                return trim($conv);
            }
        }
        return trim(mb_convert_encoding($raw, 'UTF-8', 'UTF-8, ISO-8859-1'));
    }
}
