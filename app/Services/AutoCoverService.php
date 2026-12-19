<?php
declare(strict_types=1);

namespace Bookly\Services;

/**
 * Generiert minimalistische, gestochen scharfe Verlags-Typografie-Cover als SVG.
 * 4 kuratierte Stile: classic (Insel/Diogenes), editorial (Suhrkamp), linen (Leinen), minimal (Essay).
 */
final class AutoCoverService
{
    private const PALETTES = [
        'terracotta' => ['bg' => '#8C4A32', 'bg2' => '#6E3723', 'fg' => '#FAF6EE', 'accent' => '#E6C9A8'],
        'sage'       => ['bg' => '#496354', 'bg2' => '#354A3E', 'fg' => '#F7F4EC', 'accent' => '#D4DFC7'],
        'navy'       => ['bg' => '#27384C', 'bg2' => '#1B2736', 'fg' => '#F5F1E8', 'accent' => '#D8C29D'],
        'ochre'      => ['bg' => '#9B6E35', 'bg2' => '#7C5525', 'fg' => '#FBF8F1', 'accent' => '#F0DEC0'],
        'burgundy'   => ['bg' => '#5C2C35', 'bg2' => '#431E25', 'fg' => '#F8F3EB', 'accent' => '#DFC2B5'],
        'slate'      => ['bg' => '#3E4752', 'bg2' => '#2C333B', 'fg' => '#F5F2EB', 'accent' => '#C9D2DC'],
        'olive'      => ['bg' => '#585B3C', 'bg2' => '#40432B', 'fg' => '#F8F5EC', 'accent' => '#DDD9B8'],
        'plum'       => ['bg' => '#4B3A52', 'bg2' => '#36293C', 'fg' => '#F7F2F5', 'accent' => '#D9C8DF'],
    ];

    public static function defaultColorForTitle(string $seed): string
    {
        $keys = array_keys(self::PALETTES);
        $idx = abs(crc32($seed)) % count($keys);
        return $keys[$idx];
    }

    /**
     * Rendert ein 800×1200-JPEG-Cover (für Kindle/EPUB) – nur mit ext-gd und einer TrueType-Schrift.
     * Gibt null zurück, wenn nicht möglich (EPUB enthält dann die typografische Titelseite).
     */
    public static function renderJpeg(array $book): ?string
    {
        if (!function_exists('imagecreatetruecolor') || !function_exists('imagettftext') || !function_exists('imagejpeg')) {
            return null;
        }
        $font = null;
        foreach ([
            'C:/Windows/Fonts/georgia.ttf',
            '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf',
            '/usr/share/fonts/dejavu/DejaVuSerif.ttf',
            '/usr/share/fonts/TTF/DejaVuSerif.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf',
        ] as $candidate) {
            if (is_file($candidate)) {
                $font = $candidate;
                break;
            }
        }
        if ($font === null) {
            return null;
        }

        $title = trim((string)($book['title'] ?? 'Ohne Titel'));
        $author = trim((string)($book['author'] ?? ''));
        $colorKey = (string)($book['cover_color'] ?? '');
        if (!isset(self::PALETTES[$colorKey])) {
            $colorKey = self::defaultColorForTitle($title . '|' . $author);
        }
        $p = self::PALETTES[$colorKey];
        $rgb = static fn(string $hex): array => [hexdec(substr($hex, 1, 2)), hexdec(substr($hex, 3, 2)), hexdec(substr($hex, 5, 2))];

        $w = 800;
        $h = 1200;
        $im = imagecreatetruecolor($w, $h);
        [$r, $g, $b] = $rgb($p['bg']);
        imagefill($im, 0, 0, imagecolorallocate($im, $r, $g, $b));
        [$r, $g, $b] = $rgb($p['accent']);
        $accent = imagecolorallocate($im, $r, $g, $b);
        [$r, $g, $b] = $rgb($p['fg']);
        $fg = imagecolorallocate($im, $r, $g, $b);
        imagerectangle($im, 40, 40, $w - 41, $h - 41, $accent);

        $lines = self::wrapText($title, 16, 5);
        $y = 400;
        foreach ($lines as $line) {
            $box = imagettfbbox(54, 0, $font, $line);
            $tw = abs($box[2] - $box[0]);
            imagettftext($im, 54, 0, (int)(($w - $tw) / 2), $y, $fg, $font, $line);
            $y += 82;
        }
        if ($author !== '') {
            $box = imagettfbbox(30, 0, $font, $author);
            $tw = abs($box[2] - $box[0]);
            imagettftext($im, 30, 0, (int)(($w - $tw) / 2), 1040, $accent, $font, $author);
        }
        ob_start();
        imagejpeg($im, null, 90);
        $out = (string)ob_get_clean();
        imagedestroy($im);
        return $out !== '' ? $out : null;
    }

    public static function renderSvg(array $book): string
    {
        $title = trim((string)($book['title'] ?? 'Ohne Titel'));
        $author = trim((string)($book['author'] ?? ''));
        $series = trim((string)($book['series_name'] ?? ''));
        $preset = (string)($book['cover_preset'] ?? 'classic');
        $colorKey = (string)($book['cover_color'] ?? '');
        if (!isset(self::PALETTES[$colorKey])) {
            $colorKey = self::defaultColorForTitle($title . '|' . $author);
        }
        $p = self::PALETTES[$colorKey];

        $titleLines = self::wrapText($title, $preset === 'minimal' ? 14 : 16, 4);
        $authorEsc = htmlspecialchars(mb_strtoupper($author !== '' ? $author : 'PRIVATAUSGABE', 'UTF-8'), ENT_QUOTES, 'UTF-8');
        $seriesEsc = htmlspecialchars(mb_strtoupper($series, 'UTF-8'), ENT_QUOTES, 'UTF-8');

        $titleFontSize = count($titleLines) <= 2 ? 40 : (count($titleLines) === 3 ? 34 : 29);
        $lineHeight = (int)round($titleFontSize * 1.24);

        if ($preset === 'editorial') {
            return self::renderEditorial($p, $titleLines, $titleFontSize, $lineHeight, $authorEsc, $seriesEsc);
        }
        if ($preset === 'linen') {
            return self::renderLinen($p, $titleLines, $titleFontSize, $lineHeight, $authorEsc, $seriesEsc);
        }
        if ($preset === 'minimal') {
            return self::renderMinimal($p, $titleLines, $titleFontSize, $lineHeight, $authorEsc, $seriesEsc);
        }
        return self::renderClassic($p, $titleLines, $titleFontSize, $lineHeight, $authorEsc, $seriesEsc);
    }

    private static function renderClassic(array $p, array $lines, int $fs, int $lh, string $author, string $series): string
    {
        $tspans = self::buildTspans($lines, 200, 215, $lh);
        $seriesEl = $series !== '' ? "<text x=\"200\" y=\"88\" text-anchor=\"middle\" font-family=\"Georgia, serif\" font-size=\"11\" letter-spacing=\"3\" fill=\"{$p['bg']}\">{$series}</text>" : '';

        return <<<SVG
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" width="400" height="600">
  <defs>
    <linearGradient id="spine" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#000" stop-opacity="0.14"/>
      <stop offset="4%" stop-color="#000" stop-opacity="0.03"/>
      <stop offset="10%" stop-color="#000" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="#F4EFE4"/>
  <rect x="22" y="22" width="356" height="556" fill="none" stroke="{$p['bg']}" stroke-width="1.5" opacity="0.65"/>
  <rect x="30" y="30" width="340" height="540" fill="none" stroke="{$p['bg']}" stroke-width="0.6" opacity="0.35"/>
  {$seriesEl}
  <text x="200" y="138" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="13" letter-spacing="3.5" fill="#5A5349">{$author}</text>
  <line x1="150" y1="164" x2="250" y2="164" stroke="{$p['bg']}" stroke-width="1.2" opacity="0.7"/>
  <text x="200" y="215" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="{$fs}" fill="#221E19">{$tspans}</text>
  <circle cx="200" cy="486" r="18" fill="none" stroke="{$p['bg']}" stroke-width="1.2" opacity="0.55"/>
  <circle cx="200" cy="486" r="4" fill="{$p['bg']}" opacity="0.7"/>
  <text x="200" y="538" text-anchor="middle" font-family="Georgia, serif" font-size="10" letter-spacing="4" fill="#7C7468">LESEZIMMER EDITION</text>
  <rect width="400" height="600" fill="url(#spine)"/>
</svg>
SVG;
    }

    private static function renderEditorial(array $p, array $lines, int $fs, int $lh, string $author, string $series): string
    {
        $tspans = self::buildTspans($lines, 44, 175, $lh);
        $seriesEl = $series !== '' ? "<text x=\"44\" y=\"76\" font-family=\"system-ui, sans-serif\" font-size=\"11\" letter-spacing=\"2.5\" fill=\"{$p['accent']}\">{$series}</text>" : '';

        return <<<SVG
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" width="400" height="600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0%" stop-color="{$p['bg']}"/>
      <stop offset="100%" stop-color="{$p['bg2']}"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#bg)"/>
  <rect x="0" y="420" width="400" height="180" fill="#F5F0E6"/>
  {$seriesEl}
  <text x="44" y="175" font-family="Georgia, 'Times New Roman', serif" font-size="{$fs}" fill="{$p['fg']}">{$tspans}</text>
  <line x1="44" y1="458" x2="110" y2="458" stroke="{$p['bg']}" stroke-width="2.5"/>
  <text x="44" y="494" font-family="system-ui, -apple-system, sans-serif" font-size="13" font-weight="600" letter-spacing="2.2" fill="#2A251F">{$author}</text>
  <text x="44" y="556" font-family="Georgia, serif" font-size="10" letter-spacing="3" fill="#7D7569">BOOKLY · PRIVATAUSGABE</text>
</svg>
SVG;
    }

    private static function renderLinen(array $p, array $lines, int $fs, int $lh, string $author, string $series): string
    {
        $tspans = self::buildTspans($lines, 200, 235, $lh);
        $seriesEl = $series !== '' ? "<text x=\"200\" y=\"104\" text-anchor=\"middle\" font-family=\"Georgia, serif\" font-size=\"11\" letter-spacing=\"3\" fill=\"{$p['accent']}\" opacity=\"0.85\">{$series}</text>" : '';

        return <<<SVG
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" width="400" height="600">
  <defs>
    <pattern id="weave" width="6" height="6" patternUnits="userSpaceOnUse">
      <path d="M0 0h6v1H0zM0 0v6h1V0z" fill="#fff" fill-opacity="0.035"/>
    </pattern>
  </defs>
  <rect width="400" height="600" fill="{$p['bg2']}"/>
  <rect width="400" height="600" fill="url(#weave)"/>
  <rect x="26" y="26" width="348" height="548" fill="none" stroke="{$p['accent']}" stroke-width="1" opacity="0.45"/>
  {$seriesEl}
  <text x="200" y="235" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="{$fs}" fill="{$p['accent']}">{$tspans}</text>
  <line x1="160" y1="450" x2="240" y2="450" stroke="{$p['accent']}" stroke-width="1" opacity="0.5"/>
  <text x="200" y="486" text-anchor="middle" font-family="Georgia, serif" font-size="13" letter-spacing="3.5" fill="{$p['fg']}" opacity="0.9">{$author}</text>
</svg>
SVG;
    }

    private static function renderMinimal(array $p, array $lines, int $fs, int $lh, string $author, string $series): string
    {
        $tspans = self::buildTspans($lines, 56, 210, $lh);
        $seriesEl = $series !== '' ? "<text x=\"56\" y=\"96\" font-family=\"system-ui, sans-serif\" font-size=\"11\" letter-spacing=\"2.5\" fill=\"#7D7569\">{$series}</text>" : '';

        return <<<SVG
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" width="400" height="600">
  <rect width="400" height="600" fill="#FAF7F0"/>
  <rect x="0" y="0" width="16" height="600" fill="{$p['bg']}"/>
  {$seriesEl}
  <text x="56" y="138" font-family="system-ui, -apple-system, sans-serif" font-size="12" font-weight="600" letter-spacing="2.5" fill="{$p['bg']}">{$author}</text>
  <text x="56" y="210" font-family="Georgia, 'Times New Roman', serif" font-size="{$fs}" fill="#1F1C18">{$tspans}</text>
  <line x1="56" y1="530" x2="344" y2="530" stroke="#DDD5C7" stroke-width="1"/>
  <text x="56" y="556" font-family="system-ui, sans-serif" font-size="10" letter-spacing="3" fill="#8A8276">ESSAY &amp; TEXT</text>
</svg>
SVG;
    }

    /** @return string[] */
    private static function wrapText(string $text, int $maxChars, int $maxLines): array
    {
        $words = preg_split('/\s+/u', trim($text)) ?: [];
        $lines = [];
        $current = '';

        foreach ($words as $w) {
            $candidate = $current === '' ? $w : ($current . ' ' . $w);
            if (mb_strlen($candidate) <= $maxChars) {
                $current = $candidate;
            } else {
                if ($current !== '') {
                    $lines[] = $current;
                }
                $current = mb_strlen($w) > $maxChars ? mb_substr($w, 0, $maxChars - 1) . '…' : $w;
                if (count($lines) >= $maxLines - 1) {
                    break;
                }
            }
        }
        if ($current !== '' && count($lines) < $maxLines) {
            $lines[] = $current;
        }
        return $lines !== [] ? $lines : ['Ohne Titel'];
    }

    private static function buildTspans(array $lines, int $x, int $startY, int $lh): string
    {
        $out = '';
        foreach ($lines as $i => $line) {
            $esc = htmlspecialchars($line, ENT_QUOTES, 'UTF-8');
            if ($i === 0) {
                $out .= "<tspan x=\"{$x}\" dy=\"0\">{$esc}</tspan>";
            } else {
                $out .= "<tspan x=\"{$x}\" dy=\"{$lh}\">{$esc}</tspan>";
            }
        }
        return $out;
    }
}
