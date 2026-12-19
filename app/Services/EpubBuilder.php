<?php
declare(strict_types=1);

namespace Bookly\Services;

use Bookly\Bootstrap;
use DOMDocument;
use DOMElement;
use DOMXPath;
use RuntimeException;

/**
 * Baut aus einem Bookly-Buch (md / mdzip / epub) ein Kindle-taugliches Hybrid-EPUB (EPUB 3 + EPUB 2 NCX).
 * Reines PHP – keine externen Programme.
 */
final class EpubBuilder
{
    private const CSS = <<<CSS
body { margin: 0; padding: 0; line-height: 1.4; }
h1, h2, h3, h4, h5, h6 { text-align: left; font-weight: bold; page-break-after: avoid; }
h1 { font-size: 1.6em; margin: 1.2em 0 0.8em; }
h2 { font-size: 1.35em; margin: 1.1em 0 0.6em; }
h3 { font-size: 1.15em; margin: 1em 0 0.5em; }
p { margin: 0; text-indent: 1.2em; text-align: justify; }
h1 + p, h2 + p, h3 + p, hr + p, blockquote + p, .scene-break + p { text-indent: 0; }
blockquote { margin: 1em 1.5em; font-style: italic; }
hr, .scene-break { border: none; text-align: center; margin: 1.2em 0; }
hr { height: 1px; background: #888; width: 30%; margin-left: 35%; }
pre, code { font-family: monospace; font-size: 0.9em; white-space: pre-wrap; }
img { max-width: 100%; height: auto; }
figure { margin: 1em 0; text-align: center; }
figcaption { font-size: 0.85em; text-indent: 0; }
table { border-collapse: collapse; margin: 1em 0; }
th, td { border: 1px solid #888; padding: 0.25em 0.5em; text-align: left; }
.titlepage { text-align: center; margin-top: 25%; }
.titlepage h1 { font-size: 2em; text-align: center; }
.titlepage p { text-indent: 0; text-align: center; }
.cover-page { text-align: center; margin: 0; padding: 0; }
.cover-page img { max-height: 100%; }
CSS;

    /**
     * Erzeugt das EPUB als Binärstring.
     * @return array{bytes:string, filename:string}
     */
    public static function build(array $book): array
    {
        $uuid = (string)$book['uuid'];
        $bookDir = Bootstrap::storagePath("books/{$uuid}");
        $manifestFile = "{$bookDir}/manifest.json";
        if (!is_file($manifestFile)) {
            throw new RuntimeException('Für dieses Buch liegen keine Kapitel vor.');
        }
        $manifest = json_decode((string)file_get_contents($manifestFile), true);
        $chapterMeta = is_array($manifest['chapters'] ?? null) ? $manifest['chapters'] : [];
        if ($chapterMeta === []) {
            throw new RuntimeException('Das Buch enthält keine Kapitel.');
        }

        $lang = self::langCode((string)($book['language'] ?? 'de'));
        $title = trim((string)$book['title']) ?: 'Unbenanntes Buch';
        $images = []; // epubName => ['bytes'=>..., 'mime'=>...]
        $chapters = [];

        foreach ($chapterMeta as $i => $ch) {
            $idx = (int)($ch['index'] ?? $i);
            $file = "{$bookDir}/chapters/{$idx}.html";
            $html = is_file($file) ? (string)file_get_contents($file) : '';
            $body = self::toXhtmlBody($html, $bookDir, $images);
            $chTitle = trim((string)($ch['title'] ?? '')) ?: ('Kapitel ' . ($i + 1));
            $chapters[] = ['title' => $chTitle, 'body' => $body, 'file' => 'chapters/ch' . ($i + 1) . '.xhtml', 'id' => 'ch' . ($i + 1)];
        }

        // Cover
        $cover = self::loadCover($book);
        $coverName = null;
        if ($cover !== null) {
            $coverName = 'cover.' . $cover['ext'];
        }

        $zip = new ZipWriter();
        $zip->addFile('mimetype', 'application/epub+zip', false);
        $zip->addFile('META-INF/container.xml',
            '<?xml version="1.0" encoding="UTF-8"?>' . "\n"
            . '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
            . '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
        $zip->addFile('OEBPS/styles/kindle.css', self::CSS);

        $manifestItems = [];
        $spine = [];
        $manifestItems[] = '<item id="css" href="styles/kindle.css" media-type="text/css"/>';
        $manifestItems[] = '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>';
        $manifestItems[] = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>';

        if ($cover !== null) {
            $zip->addFile("OEBPS/images/{$coverName}", $cover['bytes'], false);
            $manifestItems[] = '<item id="cover-image" href="images/' . $coverName . '" media-type="' . $cover['mime'] . '" properties="cover-image"/>';
            $zip->addFile('OEBPS/cover.xhtml', self::xhtml($title, '<div class="cover-page"><img src="images/' . $coverName . '" alt="Cover"/></div>', 'styles/kindle.css', $lang));
            $manifestItems[] = '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>';
            $spine[] = '<itemref idref="cover" linear="yes"/>';
        }

        $author = trim((string)($book['author'] ?? ''));
        $titlePage = '<div class="titlepage"><h1>' . self::x($title) . '</h1>'
            . (trim((string)$book['subtitle']) !== '' ? '<p><em>' . self::x((string)$book['subtitle']) . '</em></p>' : '')
            . ($author !== '' ? '<p>' . self::x($author) . '</p>' : '') . '</div>';
        $zip->addFile('OEBPS/titlepage.xhtml', self::xhtml($title, $titlePage, 'styles/kindle.css', $lang));
        $manifestItems[] = '<item id="titlepage" href="titlepage.xhtml" media-type="application/xhtml+xml"/>';
        $spine[] = '<itemref idref="titlepage"/>';

        foreach ($chapters as $c) {
            $zip->addFile('OEBPS/' . $c['file'], self::xhtml($c['title'], $c['body'], '../styles/kindle.css', $lang));
            $manifestItems[] = '<item id="' . $c['id'] . '" href="' . $c['file'] . '" media-type="application/xhtml+xml"/>';
            $spine[] = '<itemref idref="' . $c['id'] . '"/>';
        }

        $n = 0;
        foreach ($images as $name => $img) {
            $n++;
            $zip->addFile("OEBPS/images/{$name}", $img['bytes'], false);
            $manifestItems[] = '<item id="img' . $n . '" href="images/' . $name . '" media-type="' . $img['mime'] . '"/>';
        }

        // nav.xhtml (EPUB 3)
        $navLis = '<li><a href="titlepage.xhtml">' . self::x($title) . '</a></li>';
        foreach ($chapters as $c) {
            $navLis .= '<li><a href="' . $c['file'] . '">' . self::x($c['title']) . '</a></li>';
        }
        $landmarks = ($cover !== null ? '<li><a epub:type="cover" href="cover.xhtml">Cover</a></li>' : '')
            . '<li><a epub:type="bodymatter" href="' . $chapters[0]['file'] . '">Beginn</a></li>';
        $nav = '<?xml version="1.0" encoding="UTF-8"?>' . "\n"
            . '<!DOCTYPE html>' . "\n"
            . '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="' . $lang . '" lang="' . $lang . '">'
            . '<head><meta charset="utf-8"/><title>Inhaltsverzeichnis</title></head><body>'
            . '<nav epub:type="toc" id="toc"><h1>Inhaltsverzeichnis</h1><ol>' . $navLis . '</ol></nav>'
            . '<nav epub:type="landmarks" hidden="hidden"><ol>' . $landmarks . '</ol></nav>'
            . '</body></html>';
        $zip->addFile('OEBPS/nav.xhtml', $nav);

        // toc.ncx (EPUB 2)
        $uid = 'urn:uuid:' . $uuid;
        $points = '';
        $order = 1;
        $points .= '<navPoint id="np0" playOrder="' . $order++ . '"><navLabel><text>' . self::x($title) . '</text></navLabel><content src="titlepage.xhtml"/></navPoint>';
        foreach ($chapters as $c) {
            $points .= '<navPoint id="np' . $order . '" playOrder="' . $order . '"><navLabel><text>' . self::x($c['title']) . '</text></navLabel><content src="' . $c['file'] . '"/></navPoint>';
            $order++;
        }
        $ncx = '<?xml version="1.0" encoding="UTF-8"?>' . "\n"
            . '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head>'
            . '<meta name="dtb:uid" content="' . self::x($uid) . '"/><meta name="dtb:depth" content="1"/>'
            . '<meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>'
            . '<docTitle><text>' . self::x($title) . '</text></docTitle><navMap>' . $points . '</navMap></ncx>';
        $zip->addFile('OEBPS/toc.ncx', $ncx);

        // content.opf
        $meta = '<dc:identifier id="bookid">' . self::x($uid) . '</dc:identifier>'
            . '<dc:title>' . self::x($title) . '</dc:title>'
            . ($author !== '' ? '<dc:creator id="creator">' . self::x($author) . '</dc:creator><meta refines="#creator" property="role" scheme="marc:relators">aut</meta>' : '')
            . '<dc:language>' . $lang . '</dc:language>';
        if (trim((string)$book['description']) !== '') {
            $meta .= '<dc:description>' . self::x(mb_substr((string)$book['description'], 0, 2000)) . '</dc:description>';
        }
        if (trim((string)$book['publisher']) !== '') {
            $meta .= '<dc:publisher>' . self::x((string)$book['publisher']) . '</dc:publisher>';
        }
        if (preg_match('/^\d{4}/', (string)$book['published_year'], $ym)) {
            $meta .= '<dc:date>' . $ym[0] . '</dc:date>';
        }
        foreach ((array)json_decode((string)($book['tags_json'] ?? '[]'), true) as $tag) {
            if (is_string($tag) && $tag !== '') {
                $meta .= '<dc:subject>' . self::x($tag) . '</dc:subject>';
            }
        }
        $meta .= '<meta property="dcterms:modified">' . gmdate('Y-m-d\TH:i:s\Z') . '</meta>';
        if ($cover !== null) {
            $meta .= '<meta name="cover" content="cover-image"/>';
        }
        if (trim((string)$book['series_name']) !== '') {
            $meta .= '<meta name="calibre:series" content="' . self::x((string)$book['series_name']) . '"/>';
            if ($book['series_index'] !== null && $book['series_index'] !== '') {
                $meta .= '<meta name="calibre:series_index" content="' . (float)$book['series_index'] . '"/>';
            }
        }
        $guide = '<guide>' . ($cover !== null ? '<reference type="cover" title="Cover" href="cover.xhtml"/>' : '')
            . '<reference type="text" title="Beginn" href="' . $chapters[0]['file'] . '"/></guide>';
        $opf = '<?xml version="1.0" encoding="UTF-8"?>' . "\n"
            . '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="' . $lang . '">'
            . '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">' . $meta . '</metadata>'
            . '<manifest>' . implode('', $manifestItems) . '</manifest>'
            . '<spine toc="ncx">' . implode('', $spine) . '</spine>' . $guide . '</package>';
        $zip->addFile('OEBPS/content.opf', $opf);

        return ['bytes' => $zip->toString(), 'filename' => self::safeFilename($book, 'epub')];
    }

    /** Schreibt das EPUB in eine temporäre Datei (Aufrufer löscht sie). */
    public static function buildToTempFile(array $book): array
    {
        $res = self::build($book);
        $tmpDir = Bootstrap::storagePath('tmp');
        if (!is_dir($tmpDir)) {
            @mkdir($tmpDir, 0750, true);
        }
        $path = $tmpDir . '/kindle_' . bin2hex(random_bytes(6)) . '.epub';
        if (file_put_contents($path, $res['bytes']) === false) {
            throw new RuntimeException('Temporäre EPUB-Datei konnte nicht geschrieben werden.');
        }
        return ['path' => $path, 'filename' => $res['filename'], 'size' => strlen($res['bytes'])];
    }

    public static function safeFilename(array $book, string $ext): string
    {
        $base = trim((string)$book['title']);
        $author = trim((string)($book['author'] ?? ''));
        if ($author !== '') {
            $base .= ' - ' . $author;
        }
        $base = preg_replace('/[^\p{L}\p{N}\-_. ()]+/u', '', $base) ?? '';
        $base = trim(mb_substr($base, 0, 120));
        return ($base !== '' ? $base : 'Buch') . '.' . $ext;
    }

    // ---------------------------------------------------------------- intern

    private static function x(string $s): string
    {
        return htmlspecialchars($s, ENT_XML1 | ENT_QUOTES, 'UTF-8');
    }

    private static function langCode(string $lang): string
    {
        $l = strtolower(trim($lang));
        return preg_match('/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/', $l) ? $l : 'de';
    }

    private static function xhtml(string $title, string $body, string $css, string $lang = 'de'): string
    {
        return '<?xml version="1.0" encoding="UTF-8"?>' . "\n"
            . '<!DOCTYPE html>' . "\n"
            . '<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="' . $lang . '" lang="' . $lang . '"><head><meta charset="utf-8"/><title>' . self::x($title) . '</title>'
            . '<link rel="stylesheet" type="text/css" href="' . $css . '"/></head><body>' . $body . '</body></html>';
    }

    /**
     * Wandelt gespeichertes Kapitel-HTML in wohlgeformtes XHTML um und sammelt referenzierte Bilder.
     * @param array<string, array{bytes:string, mime:string}> $images
     */
    private static function toXhtmlBody(string $html, string $bookDir, array &$images): string
    {
        if (trim($html) === '') {
            return '<p></p>';
        }
        $prev = libxml_use_internal_errors(true);
        $dom = new DOMDocument('1.0', 'UTF-8');
        $dom->loadHTML('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="__r__">' . $html . '</div></body></html>', LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        $xp = new DOMXPath($dom);
        foreach (iterator_to_array($xp->query('//img') ?: []) as $img) {
            /** @var DOMElement $img */
            $src = $img->getAttribute('src');
            $name = null;
            if (preg_match('#/api/books/\d+/asset/([^"\'?\#]+)#', $src, $m)) {
                $name = basename(rawurldecode($m[1]));
            }
            $newName = $name !== null ? self::registerImage($bookDir, $name, $images) : null;
            if ($newName === null) {
                $img->parentNode?->removeChild($img);
                continue;
            }
            $img->setAttribute('src', '../images/' . $newName);
            if (!$img->hasAttribute('alt')) {
                $img->setAttribute('alt', '');
            }
        }
        foreach ($xp->query('//*[@loading or @target or @rel or @data-chapter-href]') ?: [] as $el) {
            /** @var DOMElement $el */
            foreach (['loading', 'target', 'rel', 'data-chapter-href'] as $a) {
                $el->removeAttribute($a);
            }
        }
        foreach (iterator_to_array($xp->query('//a[@href="#"]') ?: []) as $a) {
            /** @var DOMElement $a */
            $a->removeAttribute('href');
        }

        $root = $dom->getElementById('__r__');
        $out = '';
        if ($root) {
            foreach ($root->childNodes as $child) {
                $out .= $dom->saveXML($child);
            }
        }
        $out = trim($out);
        return $out !== '' ? $out : '<p></p>';
    }

    /** @param array<string, array{bytes:string, mime:string}> $images */
    private static function registerImage(string $bookDir, string $name, array &$images): ?string
    {
        $path = "{$bookDir}/assets/" . basename($name);
        if (!is_file($path)) {
            return null;
        }
        $bytes = (string)file_get_contents($path);
        $ext = ImageService::detectImageExtension($bytes);
        if ($ext === 'webp') {
            $bytes = self::webpToJpeg($bytes);
            $ext = $bytes !== null ? 'jpg' : null;
        }
        if ($ext === null || $bytes === null) {
            return null;
        }
        $newName = substr(md5($name), 0, 16) . '.' . $ext;
        $images[$newName] = ['bytes' => $bytes, 'mime' => self::mime($ext)];
        return $newName;
    }

    /** @return array{bytes:string, ext:string, mime:string}|null */
    private static function loadCover(array $book): ?array
    {
        $bytes = null;
        if (($book['cover_type'] ?? '') === 'file' && !empty($book['cover_path'])) {
            $full = Bootstrap::storagePath((string)$book['cover_path']);
            if (is_file($full)) {
                $bytes = (string)file_get_contents($full);
            }
        } else {
            $bytes = AutoCoverService::renderJpeg($book);
        }
        if ($bytes === null || $bytes === '') {
            return null;
        }
        $ext = ImageService::detectImageExtension($bytes);
        if ($ext === 'webp') {
            $bytes = self::webpToJpeg($bytes);
            $ext = 'jpg';
        }
        if ($bytes === null || !in_array($ext, ['jpg', 'png', 'gif'], true)) {
            return null;
        }
        return ['bytes' => $bytes, 'ext' => $ext, 'mime' => self::mime($ext)];
    }

    private static function webpToJpeg(string $bytes): ?string
    {
        if (!function_exists('imagecreatefromstring') || !function_exists('imagejpeg')) {
            return null;
        }
        $im = @imagecreatefromstring($bytes);
        if ($im === false) {
            return null;
        }
        ob_start();
        imagejpeg($im, null, 88);
        $out = (string)ob_get_clean();
        imagedestroy($im);
        return $out !== '' ? $out : null;
    }

    private static function mime(string $ext): string
    {
        return match ($ext) {
            'png' => 'image/png',
            'gif' => 'image/gif',
            default => 'image/jpeg',
        };
    }
}
