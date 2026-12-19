<?php
declare(strict_types=1);

namespace Bookly\Services;

/**
 * Parst die unverschlüsselte Kindle-Datei "My Clippings.txt" (Deutsch & Englisch).
 * Extrahiert Bücher, Markierungen und verknüpft zugehörige Notizen.
 */
final class KindleClippingsParser
{
    /**
     * @return array<int, array{
     *   key: string,
     *   title: string,
     *   author: string,
     *   highlights: array<int, array{quote: string, note: string, location: string, page: string, added_at: string}>
     * }>
     */
    public static function parse(string $rawContent): array
    {
        // UTF-8 BOM entfernen & Zeilenenden normalisieren
        $content = preg_replace('/^\xEF\xBB\xBF/', '', $rawContent) ?? $rawContent;
        $content = str_replace(["\r\n", "\r"], "\n", $content);

        $blocks = preg_split('/\n==========\n?/u', $content) ?: [];

        $books = [];
        $pendingNotes = [];

        foreach ($blocks as $block) {
            $block = trim($block);
            if ($block === '') {
                continue;
            }
            $lines = explode("\n", $block);
            if (count($lines) < 2) {
                continue;
            }

            $headerLine = trim((string)$lines[0]);
            $metaLine = trim((string)$lines[1]);
            $bodyLines = array_slice($lines, 2);
            $body = trim(implode("\n", $bodyLines));

            if ($headerLine === '' || !str_starts_with($metaLine, '-')) {
                continue;
            }

            $type = self::detectType($metaLine);
            if ($type === 'bookmark' || $body === '') {
                continue;
            }

            [$title, $author] = self::parseTitleAuthor($headerLine);
            if ($title === '') {
                continue;
            }

            $loc = self::extractLocation($metaLine);
            $page = self::extractPage($metaLine);
            $addedAt = self::extractDate($metaLine);
            $bookKey = self::normalizeKey($title . '|' . $author);

            if (!isset($books[$bookKey])) {
                $books[$bookKey] = [
                    'key' => $bookKey,
                    'title' => $title,
                    'author' => $author,
                    'highlights' => [],
                ];
            }

            if ($type === 'note') {
                $pendingNotes[] = [
                    'book_key' => $bookKey,
                    'location' => $loc,
                    'note' => $body,
                ];
                continue;
            }

            // Markierung deduplizieren (innerhalb derselben Datei)
            $normQuote = self::normalizeQuote($body);
            $duplicate = false;
            foreach ($books[$bookKey]['highlights'] as $existing) {
                if (self::normalizeQuote($existing['quote']) === $normQuote) {
                    $duplicate = true;
                    break;
                }
            }
            if ($duplicate) {
                continue;
            }

            $books[$bookKey]['highlights'][] = [
                'quote' => $body,
                'note' => '',
                'location' => $loc,
                'page' => $page,
                'added_at' => $addedAt,
            ];
        }

        // Notizen an passende Markierungen anhängen (gleiches Buch + Position innerhalb/nahe Bereich)
        foreach ($pendingNotes as $pn) {
            $bk = $pn['book_key'];
            if (empty($books[$bk]['highlights'])) {
                continue;
            }
            $noteLoc = self::locationStart($pn['location']);
            $attached = false;
            foreach ($books[$bk]['highlights'] as &$hl) {
                if (self::locationMatches($hl['location'], $noteLoc)) {
                    $hl['note'] = $hl['note'] === '' ? $pn['note'] : ($hl['note'] . "\n" . $pn['note']);
                    $attached = true;
                    break;
                }
            }
            unset($hl);
            if (!$attached && $noteLoc === 0) {
                $lastIdx = count($books[$bk]['highlights']) - 1;
                $existingNote = $books[$bk]['highlights'][$lastIdx]['note'];
                $books[$bk]['highlights'][$lastIdx]['note'] = $existingNote === ''
                    ? $pn['note']
                    : ($existingNote . "\n" . $pn['note']);
            }
        }

        // Bücher ohne Markierungen entfernen
        $result = [];
        foreach ($books as $b) {
            if ($b['highlights'] !== []) {
                $result[] = $b;
            }
        }

        return $result;
    }

    public static function normalizeKey(string $str): string
    {
        $s = mb_strtolower(trim($str));
        $s = preg_replace('/[^\p{L}\p{N}]+/u', ' ', $s) ?? $s;
        return trim($s);
    }

    private static function normalizeQuote(string $quote): string
    {
        return mb_strtolower(preg_replace('/\s+/u', ' ', trim($quote)) ?? trim($quote));
    }

    /**
     * @return array{0: string, 1: string} [title, author]
     */
    private static function parseTitleAuthor(string $line): array
    {
        $line = trim($line);
        // Letzte Klammergruppe am Ende ist beim Kindle der Autor: "Titel (Reihe) (Autor)"
        if (preg_match('/^(.+?)\s*\(([^()]+)\)\s*$/u', $line, $m)) {
            $title = trim($m[1]);
            $author = trim($m[2]);
            // "Nachname, Vorname" -> "Vorname Nachname"
            if (substr_count($author, ',') === 1) {
                [$last, $first] = array_map('trim', explode(',', $author, 2));
                if ($first !== '' && $last !== '' && !str_contains($first, ' ')) {
                    $author = "{$first} {$last}";
                }
            }
            return [$title, $author];
        }
        return [$line, ''];
    }

    private static function detectType(string $metaLine): string
    {
        $low = mb_strtolower($metaLine);
        if (str_contains($low, 'lesezeichen') || str_contains($low, 'bookmark')) {
            return 'bookmark';
        }
        if (str_contains($low, 'notiz') || str_contains($low, 'your note') || str_contains($low, 'note on')) {
            return 'note';
        }
        return 'highlight';
    }

    private static function extractLocation(string $metaLine): string
    {
        if (preg_match('/(?:Position|Location|Loc\.?)\s*([0-9]+(?:-[0-9]+)?)/iu', $metaLine, $m)) {
            return $m[1];
        }
        return '';
    }

    private static function extractPage(string $metaLine): string
    {
        if (preg_match('/(?:Seite|Page)\s*([0-9]+(?:-[0-9]+)?)/iu', $metaLine, $m)) {
            return $m[1];
        }
        return '';
    }

    private static function extractDate(string $metaLine): string
    {
        if (preg_match('/(?:Hinzugefügt am|Added on)\s*(.+)$/iu', $metaLine, $m)) {
            return trim($m[1]);
        }
        return '';
    }

    private static function locationStart(string $loc): int
    {
        if (preg_match('/^(\d+)/', $loc, $m)) {
            return (int)$m[1];
        }
        return 0;
    }

    private static function locationMatches(string $highlightLoc, int $noteLoc): bool
    {
        if ($highlightLoc === '' || $noteLoc <= 0) {
            return false;
        }
        if (preg_match('/^(\d+)-(\d+)$/', $highlightLoc, $m)) {
            $start = (int)$m[1];
            $end = (int)$m[2];
            return $noteLoc >= ($start - 2) && $noteLoc <= ($end + 2);
        }
        if (preg_match('/^(\d+)$/', $highlightLoc, $m)) {
            $pos = (int)$m[1];
            return abs($pos - $noteLoc) <= 2;
        }
        return false;
    }
}
