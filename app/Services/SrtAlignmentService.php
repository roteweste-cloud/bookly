<?php
declare(strict_types=1);

namespace Bookly\Services;

/**
 * Parst .srt- und .vtt-Dateien und richtet jeden Untertitel-Satz monoton
 * gegen den normalisierten Kapiteltext (HtmlSanitizer::extractPlainText) aus.
 */
final class SrtAlignmentService
{
    /**
     * Parst SRT- oder WebVTT-Inhalt in eine Liste von Cues:
     * [['s' => start_ms, 'e' => end_ms, 't' => text], ...]
     *
     * @return list<array{s: int, e: int, t: string}>
     */
    public static function parseSubtitles(string $raw): array
    {
        // UTF-8 BOM entfernen & Zeilenenden normalisieren
        $clean = preg_replace('/^\xEF\xBB\xBF/', '', $raw) ?? $raw;
        $clean = str_replace(["\r\n", "\r"], "\n", $clean);
        $clean = preg_replace('/^WEBVTT[^\n]*\n+/i', '', ltrim($clean)) ?? $clean;

        $blocks = preg_split('/\n{2,}/', trim($clean)) ?: [];
        $cues = [];

        foreach ($blocks as $block) {
            $lines = array_values(array_filter(
                array_map('trim', explode("\n", trim($block))),
                static fn(string $l): bool => $l !== ''
            ));
            if ($lines === []) {
                continue;
            }

            // Zeitcode-Zeile finden (kann Zeile 0 oder 1 sein, wenn davor eine Nummer steht)
            $timeIdx = -1;
            $startMs = 0;
            $endMs = 0;
            foreach ($lines as $idx => $line) {
                if (preg_match('/(\d{1,2}:)?(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}:)?(\d{2}):(\d{2})[,.](\d{1,3})/', $line, $m)) {
                    $startMs = self::toMs($m[1], $m[2], $m[3], $m[4]);
                    $endMs = self::toMs($m[5], $m[6], $m[7], $m[8]);
                    $timeIdx = $idx;
                    break;
                }
            }
            if ($timeIdx < 0) {
                continue;
            }

            $textLines = array_slice($lines, $timeIdx + 1);
            if ($textLines === []) {
                continue;
            }
            $text = implode(' ', $textLines);
            // Eventuelle SRT/VTT-Inline-Tags (<i>, <b>, <c.xyz>) entfernen
            $text = html_entity_decode(strip_tags($text), ENT_QUOTES | ENT_HTML5, 'UTF-8');
            $text = trim(preg_replace('/\s+/u', ' ', $text) ?? '');
            if ($text === '') {
                continue;
            }

            if ($endMs < $startMs) {
                $endMs = $startMs + 500;
            }

            $cues[] = [
                's' => $startMs,
                'e' => $endMs,
                't' => $text,
            ];
        }

        usort($cues, static fn(array $a, array $b): int => $a['s'] <=> $b['s']);
        return $cues;
    }

    /**
     * Richtet SRT/VTT-Cues monoton am normalisierten Kapiteltext aus.
     *
     * @param list<array{s: int, e: int, t: string}> $cues
     * @return array{version: int, mode: string, plain_len: int, cue_count: int, match_ratio: float, cues: list<array{s: int, e: int, cs: int, ce: int, t: string}>}
     */
    public static function alignCuesToPlainText(array $cues, string $plainText): array
    {
        $plain = trim(preg_replace('/\s+/u', ' ', $plainText) ?? '');
        $plainLen = mb_strlen($plain);

        if ($cues === [] || $plainLen === 0) {
            return [
                'version' => 1,
                'mode' => 'estimated',
                'plain_len' => $plainLen,
                'cue_count' => 0,
                'match_ratio' => 0.0,
                'cues' => [],
            ];
        }

        // Normalisierte Such-Spiegelung mit exaktem 1:1-Zeichenindex-Mapping zu $plain
        [$normStr, $normToPlain] = self::buildSearchIndex($plain);
        $normLen = mb_strlen($normStr);

        $cursor = 0;
        $aligned = [];
        $matchedCount = 0;

        foreach ($cues as $idx => $cue) {
            $cueNorm = self::normalizeForMatch($cue['t']);
            $cueNormLen = mb_strlen($cueNorm);
            $foundStart = null;
            $foundEnd = null;

            if ($cueNormLen >= 2) {
                // 1. Exakter Match in engem Vorwärtsfenster (deckt ~99% bei Originaltext-SRT ab)
                $windowLen = min($normLen - $cursor, max(2500, $cueNormLen * 8));
                $window = $windowLen > 0 ? mb_substr($normStr, $cursor, $windowLen) : '';
                $relPos = $window !== '' ? mb_strpos($window, $cueNorm) : false;

                if ($relPos !== false) {
                    $foundStart = $cursor + $relPos;
                    $foundEnd = $foundStart + $cueNormLen;
                } else {
                    // 2. Breiteres Fenster (falls eine längere Bildunterschrift/Box übersprungen wurde)
                    $wideLen = min($normLen - $cursor, 12000);
                    $wide = $wideLen > 0 ? mb_substr($normStr, $cursor, $wideLen) : '';
                    $relWide = $wide !== '' ? mb_strpos($wide, $cueNorm) : false;
                    if ($relWide !== false) {
                        $foundStart = $cursor + $relWide;
                        $foundEnd = $foundStart + $cueNormLen;
                    } else {
                        // 3. Wort-Anker-Match (Anfangs- und Endwörter) für leicht abweichende Satzzeichen/Zahlen
                        $words = preg_split('/\s+/u', $cueNorm, -1, PREG_SPLIT_NO_EMPTY) ?: [];
                        if (count($words) >= 3) {
                            $headAnchor = implode(' ', array_slice($words, 0, min(4, count($words))));
                            $tailAnchor = implode(' ', array_slice($words, -min(3, count($words))));
                            $hPos = $window !== '' ? mb_strpos($window, $headAnchor) : false;
                            if ($hPos !== false) {
                                $foundStart = $cursor + $hPos;
                                $afterHead = mb_substr($normStr, $foundStart, min($normLen - $foundStart, (int)round($cueNormLen * 1.5) + 80));
                                $tPos = mb_strpos($afterHead, $tailAnchor);
                                $foundEnd = $tPos !== false
                                    ? ($foundStart + $tPos + mb_strlen($tailAnchor))
                                    : min($normLen, $foundStart + $cueNormLen);
                            }
                        } elseif (count($words) >= 1 && mb_strlen($words[0]) >= 4) {
                            $hPos = $window !== '' ? mb_strpos($window, $words[0]) : false;
                            if ($hPos !== false) {
                                $foundStart = $cursor + $hPos;
                                $foundEnd = min($normLen, $foundStart + $cueNormLen);
                            }
                        }
                    }
                }
            }

            if ($foundStart !== null && $foundEnd !== null && $foundStart < $normLen) {
                $matchedCount++;
                $plainStart = $normToPlain[$foundStart] ?? 0;
                $endIdx = max($foundStart, min($normLen - 1, $foundEnd - 1));
                $plainEnd = min($plainLen, ($normToPlain[$endIdx] ?? $plainStart) + 1);
                $cursor = min($normLen, max($cursor, $foundEnd));

                $aligned[] = [
                    's' => $cue['s'],
                    'e' => $cue['e'],
                    'cs' => $plainStart,
                    'ce' => max($plainStart, $plainEnd),
                    't' => $cue['t'],
                    '_m' => true,
                ];
            } else {
                $aligned[] = [
                    's' => $cue['s'],
                    'e' => $cue['e'],
                    'cs' => -1,
                    'ce' => -1,
                    't' => $cue['t'],
                    '_m' => false,
                ];
            }
        }

        // Ungematchte Cues sauber & monoton zwischen benachbarten Ankern interpolieren
        $count = count($aligned);
        for ($i = 0; $i < $count; $i++) {
            if ($aligned[$i]['_m']) {
                continue;
            }
            $prevIdx = $i - 1;
            while ($prevIdx >= 0 && !$aligned[$prevIdx]['_m']) {
                $prevIdx--;
            }
            $nextIdx = $i + 1;
            while ($nextIdx < $count && !$aligned[$nextIdx]['_m']) {
                $nextIdx++;
            }

            $prevPos = $prevIdx >= 0 ? $aligned[$prevIdx]['ce'] : 0;
            $nextPos = $nextIdx < $count ? $aligned[$nextIdx]['cs'] : $plainLen;
            $span = max(0, $nextPos - $prevPos);
            $gapCount = ($nextIdx - $prevIdx);
            $step = $gapCount > 0 ? ($i - $prevIdx) / $gapCount : 0.0;
            $estStart = (int)round($prevPos + $span * $step);
            $estEnd = min($plainLen, max($estStart, $estStart + min(mb_strlen($aligned[$i]['t']), max(1, (int)round($span / max(1, $gapCount))))));

            $aligned[$i]['cs'] = max(0, min($plainLen, $estStart));
            $aligned[$i]['ce'] = max($aligned[$i]['cs'], min($plainLen, $estEnd));
        }

        // Interne Markierung entfernen & strikte Monotonie garantieren
        $resultCues = [];
        $lastCs = 0;
        foreach ($aligned as $item) {
            $cs = max($lastCs, (int)$item['cs']);
            $ce = max($cs, (int)$item['ce']);
            $lastCs = $cs;
            $resultCues[] = [
                's' => (int)$item['s'],
                'e' => (int)$item['e'],
                'cs' => $cs,
                'ce' => $ce,
                't' => (string)$item['t'],
            ];
        }

        return [
            'version' => 1,
            'mode' => 'srt',
            'plain_len' => $plainLen,
            'cue_count' => count($resultCues),
            'match_ratio' => $count > 0 ? round($matchedCount / $count, 4) : 0.0,
            'cues' => $resultCues,
        ];
    }

    private static function toMs(string $hPart, string $m, string $s, string $ms): int
    {
        $hours = $hPart !== '' ? (int)rtrim($hPart, ':') : 0;
        $mins = (int)$m;
        $secs = (int)$s;
        $millis = (int)str_pad(substr($ms, 0, 3), 3, '0', STR_PAD_RIGHT);
        return (($hours * 3600) + ($mins * 60) + $secs) * 1000 + $millis;
    }

    private static function normalizeForMatch(string $text): string
    {
        $lower = mb_strtolower($text, 'UTF-8');
        // Typografische Zeichen vereinheitlichen, Satzzeichen zu Leerzeichen
        $lower = str_replace(['„', '“', '”', '«', '»', '‚', '‘', '’', '–', '—', '…'], ' ', $lower);
        $lower = preg_replace('/[^\p{L}\p{N}]+/u', ' ', $lower) ?? $lower;
        return trim($lower);
    }

    /**
     * Baut einen normalisierten Such-String samt 1:1-Mapping jeder Zeichenposition
     * auf den Zeichenindex im originalen $plain-Text.
     *
     * @return array{0: string, 1: list<int>}
     */
    private static function buildSearchIndex(string $plain): array
    {
        $chars = preg_split('//u', $plain, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $normChars = [];
        $map = [];
        $lastWasSpace = true;

        foreach ($chars as $idx => $ch) {
            if (preg_match('/[\p{L}\p{N}]/u', $ch)) {
                $low = mb_strtolower($ch, 'UTF-8');
                // Mehrzeichen-Lowercase (z. B. İ) sauber abbilden
                $lowParts = preg_split('//u', $low, -1, PREG_SPLIT_NO_EMPTY) ?: [$low];
                foreach ($lowParts as $lp) {
                    $normChars[] = $lp;
                    $map[] = $idx;
                }
                $lastWasSpace = false;
            } else {
                if (!$lastWasSpace) {
                    $normChars[] = ' ';
                    $map[] = $idx;
                    $lastWasSpace = true;
                }
            }
        }

        if ($normChars !== [] && end($normChars) === ' ') {
            array_pop($normChars);
            array_pop($map);
        }

        return [implode('', $normChars), $map];
    }
}
