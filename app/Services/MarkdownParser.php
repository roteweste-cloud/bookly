<?php
declare(strict_types=1);

namespace Bookly\Services;

/**
 * Buch-orientierter Markdown-Parser mit YAML-Frontmatter, Fußnoten, Tabellen,
 * Codeblöcken, Szenentrennern, typografischen Zeichen und automatischem Kapitel-Split.
 */
final class MarkdownParser
{
    /**
     * Extrahiert optionales YAML-Frontmatter am Dateianfang.
     * @return array{meta: array<string, mixed>, body: string}
     */
    public static function extractFrontmatter(string $markdown): array
    {
        $markdown = preg_replace('/^\xEF\xBB\xBF/', '', $markdown) ?? $markdown;
        $markdown = str_replace(["\r\n", "\r"], "\n", $markdown);

        if (!preg_match('/\A---\n(.*?)\n---(?:\n|\z)/s', $markdown, $m)) {
            return ['meta' => [], 'body' => $markdown];
        }

        $yaml = $m[1];
        $body = substr($markdown, strlen($m[0]));
        $meta = [];
        $currentListKey = null;

        foreach (explode("\n", $yaml) as $line) {
            if (preg_match('/^\s*#/', $line) || trim($line) === '') {
                continue;
            }
            if ($currentListKey !== null && preg_match('/^\s*-\s+(.+)$/', $line, $lm)) {
                $meta[$currentListKey][] = self::unquoteYaml(trim($lm[1]));
                continue;
            }
            $currentListKey = null;

            if (preg_match('/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/', $line, $kv)) {
                $key = strtolower(trim($kv[1]));
                $val = trim($kv[2]);
                if ($val === '') {
                    $meta[$key] = [];
                    $currentListKey = $key;
                } elseif (str_starts_with($val, '[') && str_ends_with($val, ']')) {
                    $inner = trim(substr($val, 1, -1));
                    $items = $inner === '' ? [] : array_map(
                        static fn(string $s): string => self::unquoteYaml(trim($s)),
                        explode(',', $inner)
                    );
                    $meta[$key] = array_values(array_filter($items, static fn(string $s): bool => $s !== ''));
                } else {
                    $meta[$key] = self::unquoteYaml($val);
                }
            }
        }

        return ['meta' => $meta, 'body' => $body];
    }

    /**
     * Zerlegt ein Markdown-Dokument anhand von # oder ## Überschriften in Kapitel.
     * @return array<int, array{title: string, markdown: string}>
     */
    public static function splitIntoChapters(string $markdown, string $fallbackTitle = 'Kapitel 1'): array
    {
        $lines = explode("\n", str_replace(["\r\n", "\r"], "\n", $markdown));
        $inFence = false;
        $h1Positions = [];
        $h2Positions = [];

        foreach ($lines as $i => $line) {
            if (preg_match('/^\s*(```|~~~)/', $line)) {
                $inFence = !$inFence;
                continue;
            }
            if ($inFence) {
                continue;
            }
            if (preg_match('/^#\s+(.+)$/', $line, $m)) {
                $h1Positions[] = ['line' => $i, 'title' => trim($m[1], " #\t")];
            } elseif (preg_match('/^##\s+(.+)$/', $line, $m)) {
                $h2Positions[] = ['line' => $i, 'title' => trim($m[1], " #\t")];
            }
        }

        // Wenn es mehrere H1 gibt, an H1 teilen; sonst wenn es mehrere H2 gibt, an H2 teilen
        $splits = [];
        if (count($h1Positions) >= 2) {
            $splits = $h1Positions;
        } elseif (count($h2Positions) >= 2) {
            $splits = $h2Positions;
        } elseif (count($h1Positions) === 1 && count($h2Positions) >= 1) {
            $splits = $h2Positions;
        }

        if ($splits === []) {
            $title = $h1Positions[0]['title'] ?? $h2Positions[0]['title'] ?? $fallbackTitle;
            return [['title' => $title, 'markdown' => trim($markdown)]];
        }

        $chapters = [];
        $firstLine = $splits[0]['line'];
        if ($firstLine > 0) {
            $pre = trim(implode("\n", array_slice($lines, 0, $firstLine)));
            // Nur als eigenes Vorwort/Auftakt anlegen, wenn substanzieller Text vorhanden ist
            $preStripped = trim(preg_replace('/^#\s+.+$/m', '', $pre) ?? '');
            if (mb_strlen($preStripped) > 40) {
                $preTitle = $h1Positions[0]['title'] ?? 'Auftakt';
                $chapters[] = ['title' => $preTitle, 'markdown' => $pre];
            }
        }

        $total = count($splits);
        for ($idx = 0; $idx < $total; $idx++) {
            $start = $splits[$idx]['line'];
            $end = ($idx + 1 < $total) ? $splits[$idx + 1]['line'] : count($lines);
            $chunk = trim(implode("\n", array_slice($lines, $start, $end - $start)));
            if ($chunk !== '') {
                $chapters[] = [
                    'title' => $splits[$idx]['title'],
                    'markdown' => $chunk,
                ];
            }
        }

        return $chapters !== [] ? $chapters : [['title' => $fallbackTitle, 'markdown' => trim($markdown)]];
    }

    /**
     * Wandelt Markdown in semantisches, typografisch veredeltes Buch-HTML um.
     * @param callable|null $imageResolver fn(string $src): ?string
     */
    public static function toHtml(string $markdown, ?callable $imageResolver = null): string
    {
        $markdown = str_replace(["\r\n", "\r"], "\n", $markdown);

        // Fußnoten-Definitionen einsammeln: [^id]: Text
        $footnotes = [];
        $markdown = preg_replace_callback('/^\[\^([^\]]+)\]:\s*(.+)$/m', static function (array $m) use (&$footnotes): string {
            $footnotes[trim($m[1])] = trim($m[2]);
            return '';
        }, $markdown) ?? $markdown;

        $lines = explode("\n", $markdown);
        $count = count($lines);
        $html = [];
        $i = 0;

        while ($i < $count) {
            $line = $lines[$i];

            // Leerzeile
            if (trim($line) === '') {
                $i++;
                continue;
            }

            // Fenced Codeblock ``` oder ~~~
            if (preg_match('/^\s*(```|~~~)\s*([a-zA-Z0-9_-]*)\s*$/', $line, $m)) {
                $fence = $m[1];
                $codeLines = [];
                $i++;
                while ($i < $count && !preg_match('/^\s*' . preg_quote($fence, '/') . '\s*$/', $lines[$i])) {
                    $codeLines[] = $lines[$i];
                    $i++;
                }
                $i++; // schließenden Fence überspringen
                $html[] = '<pre><code>' . htmlspecialchars(implode("\n", $codeLines), ENT_QUOTES, 'UTF-8') . '</code></pre>';
                continue;
            }

            // Szenentrenner / Horizontale Linie (***, ---, ___, * * *)
            if (preg_match('/^\s*((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/', $line)) {
                $html[] = '<hr class="scene-break">';
                $i++;
                continue;
            }

            // Überschriften # bis ######
            if (preg_match('/^(#{1,6})\s+(.+?)\s*#*$/', $line, $m)) {
                $lvl = strlen($m[1]);
                $content = self::inline($m[2], $footnotes, $imageResolver);
                $cls = $lvl <= 2 ? ' class="chapter-title"' : '';
                $html[] = "<h{$lvl}{$cls}>{$content}</h{$lvl}>";
                $i++;
                continue;
            }

            // Blockquote >
            if (preg_match('/^\s*>\s?(.*)$/', $line)) {
                $qLines = [];
                while ($i < $count && preg_match('/^\s*>\s?(.*)$/', $lines[$i], $qm)) {
                    $qLines[] = $qm[1];
                    $i++;
                }
                $inner = self::toHtml(implode("\n", $qLines), $imageResolver);
                $html[] = "<blockquote>{$inner}</blockquote>";
                continue;
            }

            // Tabelle (Header | Trennzeile | Zeilen)
            if (str_contains($line, '|') && $i + 1 < $count && preg_match('/^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/', $lines[$i + 1])) {
                $headers = self::splitTableRow($line);
                $i += 2;
                $rows = [];
                while ($i < $count && trim($lines[$i]) !== '' && str_contains($lines[$i], '|')) {
                    $rows[] = self::splitTableRow($lines[$i]);
                    $i++;
                }
                $t = '<table><thead><tr>';
                foreach ($headers as $h) {
                    $t .= '<th>' . self::inline($h, $footnotes, $imageResolver) . '</th>';
                }
                $t .= '</tr></thead><tbody>';
                foreach ($rows as $r) {
                    $t .= '<tr>';
                    foreach ($r as $c) {
                        $t .= '<td>' . self::inline($c, $footnotes, $imageResolver) . '</td>';
                    }
                    $t .= '</tr>';
                }
                $t .= '</tbody></table>';
                $html[] = $t;
                continue;
            }

            // Ungeordnete Liste
            if (preg_match('/^\s*[-*+]\s+(.+)$/', $line)) {
                $items = [];
                while ($i < $count && preg_match('/^\s*[-*+]\s+(.+)$/', $lines[$i], $lm)) {
                    $items[] = '<li>' . self::inline($lm[1], $footnotes, $imageResolver) . '</li>';
                    $i++;
                }
                $html[] = '<ul>' . implode('', $items) . '</ul>';
                continue;
            }

            // Geordnete Liste
            if (preg_match('/^\s*(\d+)\.\s+(.+)$/', $line, $om)) {
                $start = (int)$om[1];
                $items = [];
                while ($i < $count && preg_match('/^\s*\d+\.\s+(.+)$/', $lines[$i], $lm)) {
                    $items[] = '<li>' . self::inline($lm[1], $footnotes, $imageResolver) . '</li>';
                    $i++;
                }
                $startAttr = $start !== 1 ? ' start="' . $start . '"' : '';
                $html[] = "<ol{$startAttr}>" . implode('', $items) . '</ol>';
                continue;
            }

            // Einzelstehendes Bild als <figure>
            if (preg_match('/^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/', $line, $im)) {
                $alt = htmlspecialchars($im[1], ENT_QUOTES, 'UTF-8');
                $src = trim($im[2], " \t\"'");
                $resolved = $imageResolver ? $imageResolver($src) : $src;
                if ($resolved !== null && $resolved !== '') {
                    $srcEsc = htmlspecialchars($resolved, ENT_QUOTES, 'UTF-8');
                    $cap = $alt !== '' ? "<figcaption>{$alt}</figcaption>" : '';
                    $html[] = "<figure><img src=\"{$srcEsc}\" alt=\"{$alt}\" class=\"book-img\" loading=\"lazy\">{$cap}</figure>";
                }
                $i++;
                continue;
            }

            // Normaler Absatz (bis zur nächsten Leerzeile oder Block-Syntax)
            $pLines = [];
            while ($i < $count) {
                $l = $lines[$i];
                if (trim($l) === '') {
                    break;
                }
                if ($pLines !== [] && (
                    preg_match('/^(#{1,6})\s+/', $l) ||
                    preg_match('/^\s*(```|~~~)/', $l) ||
                    preg_match('/^\s*>\s?/', $l) ||
                    preg_match('/^\s*[-*+]\s+/', $l) ||
                    preg_match('/^\s*\d+\.\s+/', $l) ||
                    preg_match('/^\s*((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/', $l)
                )) {
                    break;
                }
                $pLines[] = $l;
                $i++;
            }
            $joined = implode("\n", $pLines);
            // Harte Zeilenumbrüche (2 Spaces am Ende) in <br> wandeln
            $joined = preg_replace('/  \n/', "<br>\n", $joined) ?? $joined;
            $html[] = '<p>' . self::inline($joined, $footnotes, $imageResolver) . '</p>';
        }

        if ($footnotes !== []) {
            $fnHtml = '<aside class="footnotes"><hr class="scene-break"><ol>';
            foreach ($footnotes as $id => $text) {
                $idEsc = htmlspecialchars($id, ENT_QUOTES, 'UTF-8');
                $fnHtml .= '<li id="fn-' . $idEsc . '">' . self::inline($text, [], $imageResolver) . '</li>';
            }
            $fnHtml .= '</ol></aside>';
            $html[] = $fnHtml;
        }

        return implode("\n", $html);
    }

    private static function inline(string $text, array $footnotes, ?callable $imageResolver): string
    {
        // Inline-Code schützen
        $codeSlots = [];
        $text = preg_replace_callback('/`([^`]+)`/', static function (array $m) use (&$codeSlots): string {
            $key = '%%CODE' . count($codeSlots) . '%%';
            $codeSlots[$key] = '<code>' . htmlspecialchars($m[1], ENT_QUOTES, 'UTF-8') . '</code>';
            return $key;
        }, $text) ?? $text;

        // HTML-Zeichen escapen (aber <br> erhalten)
        $text = str_replace('<br>', '%%BR%%', $text);
        $text = htmlspecialchars($text, ENT_QUOTES, 'UTF-8');
        $text = str_replace('%%BR%%', '<br>', $text);

        // Bilder inline
        $text = preg_replace_callback('/!\[([^\]]*)\]\(([^)]+)\)/', static function (array $m) use ($imageResolver): string {
            $src = html_entity_decode(trim($m[2], " \t\"'"), ENT_QUOTES, 'UTF-8');
            $resolved = $imageResolver ? $imageResolver($src) : $src;
            if ($resolved === null || $resolved === '') {
                return '';
            }
            return '<img src="' . htmlspecialchars($resolved, ENT_QUOTES, 'UTF-8') . '" alt="' . $m[1] . '" class="book-img" loading="lazy">';
        }, $text) ?? $text;

        // Links
        $text = preg_replace_callback('/\[([^\]]+)\]\(([^)]+)\)/', static function (array $m): string {
            $url = html_entity_decode(trim($m[2]), ENT_QUOTES, 'UTF-8');
            if (!preg_match('/^(https?:\/\/|mailto:|#)/i', $url)) {
                return $m[1];
            }
            $uEsc = htmlspecialchars($url, ENT_QUOTES, 'UTF-8');
            $ext = str_starts_with($url, '#') ? '' : ' target="_blank" rel="noopener noreferrer"';
            return "<a href=\"{$uEsc}\"{$ext}>{$m[1]}</a>";
        }, $text) ?? $text;

        // Fußnoten-Referenzen [^1]
        if ($footnotes !== []) {
            $text = preg_replace_callback('/\[\^([^\]]+)\]/', static function (array $m) use ($footnotes): string {
                $id = html_entity_decode($m[1], ENT_QUOTES, 'UTF-8');
                if (!isset($footnotes[$id])) {
                    return $m[0];
                }
                $idEsc = htmlspecialchars($id, ENT_QUOTES, 'UTF-8');
                return '<sup class="footnote-ref"><a href="#fn-' . $idEsc . '">' . $idEsc . '</a></sup>';
            }, $text) ?? $text;
        }

        // Fett + Kursiv, Fett, Kursiv, Durchgestrichen
        $text = preg_replace('/\*\*\*(.+?)\*\*\*/s', '<strong><em>$1</em></strong>', $text) ?? $text;
        $text = preg_replace('/\*\*(.+?)\*\*/s', '<strong>$1</strong>', $text) ?? $text;
        $text = preg_replace('/__(.+?)__/s', '<strong>$1</strong>', $text) ?? $text;
        $text = preg_replace('/(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)/s', '<em>$1</em>', $text) ?? $text;
        $text = preg_replace('/(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)/s', '<em>$1</em>', $text) ?? $text;
        $text = preg_replace('/~~(.+?)~~/s', '<del>$1</del>', $text) ?? $text;

        // Dezente Buchsatz-Typografie (Gedankenstrich & Auslassungspunkte)
        $text = str_replace(['---', '--', '...'], ['—', '–', '…'], $text);

        // Code-Slots zurücksetzen
        if ($codeSlots !== []) {
            $text = strtr($text, $codeSlots);
        }

        return $text;
    }

    /** @return string[] */
    private static function splitTableRow(string $line): array
    {
        $trimmed = trim($line);
        $trimmed = trim($trimmed, '|');
        return array_map('trim', explode('|', $trimmed));
    }

    private static function unquoteYaml(string $val): string
    {
        if ((str_starts_with($val, '"') && str_ends_with($val, '"')) ||
            (str_starts_with($val, "'") && str_ends_with($val, "'"))) {
            return substr($val, 1, -1);
        }
        return $val;
    }
}
