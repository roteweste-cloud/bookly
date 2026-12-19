<?php
declare(strict_types=1);

namespace Bookly\Services;

use DOMDocument;
use DOMXPath;
use RuntimeException;

/**
 * EPUB 2 & EPUB 3 Parser auf Basis von ZipReader & DOMDocument.
 * Extrahiert Metadaten, Cover, Inhaltsverzeichnis, Kapitel-HTML und eingebettete Bilder.
 */
final class EpubParser
{
    /**
     * @return array{
     *   meta: array<string, mixed>,
     *   cover_data: ?string,
     *   cover_mime: ?string,
     *   chapters: array<int, array{title:string, html:string, plain_text:string, href:string}>,
     *   assets: array<string, string>
     * }
     */
    public static function parse(string $epubPath, int $bookId): array
    {
        $zip = new ZipReader($epubPath);

        $containerXml = $zip->get('META-INF/container.xml');
        if ($containerXml === null) {
            throw new RuntimeException('Ungültige EPUB-Datei: META-INF/container.xml fehlt.');
        }

        // DRM-Erkennung (META-INF/encryption.xml – reine Schriftarten-Obfuskation bleibt erlaubt)
        $encryptionXml = $zip->get('META-INF/encryption.xml');
        if ($encryptionXml !== null && self::hasDrmEncryption($encryptionXml)) {
            throw new RuntimeException(
                'Diese EPUB-Datei ist kopiergeschützt (DRM) und kann nicht direkt importiert werden. '
                . 'Tipp: Lege das Buch unter „Kindle / Extern“ als Katalog-Eintrag mit Cover & Link an oder verwende eine DRM-freie EPUB-Version.'
            );
        }

        $opfPath = self::findOpfPath($containerXml);
        if ($opfPath === null) {
            throw new RuntimeException('Ungültige EPUB-Datei: OPF-Paketdokument nicht gefunden.');
        }

        $opfXml = $zip->get($opfPath);
        if ($opfXml === null) {
            throw new RuntimeException('OPF-Dokument konnte nicht gelesen werden.');
        }

        $opfDir = dirname($opfPath);
        $opfDir = ($opfDir === '.' || $opfDir === '') ? '' : $opfDir . '/';

        $prev = libxml_use_internal_errors(true);
        $dom = new DOMDocument();
        $dom->loadXML($opfXml, LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        $xpath = new DOMXPath($dom);
        $xpath->registerNamespace('opf', 'http://www.idpf.org/2007/opf');
        $xpath->registerNamespace('dc', 'http://purl.org/dc/elements/1.1/');

        // Metadaten auslesen
        $meta = [
            'title' => self::firstText($xpath, '//dc:title') ?: '',
            'author' => implode(', ', self::allTexts($xpath, '//dc:creator')),
            'description' => strip_tags(self::firstText($xpath, '//dc:description') ?: ''),
            'language' => self::normalizeLang(self::firstText($xpath, '//dc:language') ?: 'de'),
            'publisher' => self::firstText($xpath, '//dc:publisher') ?: '',
            'published_year' => self::extractYear(self::firstText($xpath, '//dc:date') ?: ''),
            'isbn' => self::extractIsbn($xpath),
            'tags' => array_slice(self::allTexts($xpath, '//dc:subject'), 0, 10),
            'series_name' => '',
            'series_index' => null,
        ];

        // Calibre / EPUB3 Reihen-Metadaten
        foreach ($xpath->query('//*[local-name()="meta"]') ?: [] as $mNode) {
            $name = strtolower((string)$mNode->getAttribute('name'));
            $prop = strtolower((string)$mNode->getAttribute('property'));
            if ($name === 'calibre:series') {
                $meta['series_name'] = trim((string)$mNode->getAttribute('content'));
            } elseif ($name === 'calibre:series_index') {
                $val = trim((string)$mNode->getAttribute('content'));
                if (is_numeric($val)) {
                    $meta['series_index'] = (float)$val;
                }
            } elseif ($prop === 'belongs-to-collection' && $meta['series_name'] === '') {
                $meta['series_name'] = trim($mNode->textContent);
            } elseif ($prop === 'group-position' && $meta['series_index'] === null) {
                $val = trim($mNode->textContent);
                if (is_numeric($val)) {
                    $meta['series_index'] = (float)$val;
                }
            }
        }

        // Manifest einlesen
        $manifest = [];
        $coverId = null;
        $navHref = null;
        $ncxHref = null;

        foreach ($xpath->query('//*[local-name()="meta"][@name="cover"]') ?: [] as $cMeta) {
            $coverId = trim((string)$cMeta->getAttribute('content'));
        }

        foreach ($xpath->query('//*[local-name()="manifest"]/*[local-name()="item"]') ?: [] as $item) {
            $id = (string)$item->getAttribute('id');
            $href = rawurldecode((string)$item->getAttribute('href'));
            $mediaType = strtolower((string)$item->getAttribute('media-type'));
            $props = strtolower((string)$item->getAttribute('properties'));
            $fullHref = ZipReader::normalizePath($opfDir . $href);
            $manifest[$id] = [
                'id' => $id,
                'href' => $href,
                'full_href' => $fullHref,
                'media_type' => $mediaType,
                'properties' => $props,
            ];
            if (str_contains($props, 'cover-image')) {
                $coverId = $id;
            }
            if (str_contains($props, 'nav')) {
                $navHref = $fullHref;
            }
            if ($mediaType === 'application/x-dtbncx+xml') {
                $ncxHref = $fullHref;
            }
        }

        // Cover-Bild extrahieren
        $coverData = null;
        $coverMime = null;
        if ($coverId !== null && isset($manifest[$coverId]) && str_starts_with($manifest[$coverId]['media_type'], 'image/')) {
            $coverData = $zip->get($manifest[$coverId]['full_href']);
            $coverMime = $manifest[$coverId]['media_type'];
        } else {
            // Heuristik: Manifest-Item mit "cover" im Namen/ID
            foreach ($manifest as $item) {
                if (str_starts_with($item['media_type'], 'image/') &&
                    (str_contains(strtolower($item['id']), 'cover') || str_contains(strtolower($item['href']), 'cover'))) {
                    $coverData = $zip->get($item['full_href']);
                    $coverMime = $item['media_type'];
                    break;
                }
            }
        }

        // TOC-Titel-Map (full_href => Titel)
        $tocTitles = [];
        if ($navHref !== null) {
            $navXml = $zip->get($navHref);
            if ($navXml !== null) {
                $tocTitles = self::parseNavTitles($navXml, dirname($navHref));
            }
        }
        if ($tocTitles === [] && $ncxHref !== null) {
            $ncxXml = $zip->get($ncxHref);
            if ($ncxXml !== null) {
                $tocTitles = self::parseNcxTitles($ncxXml, dirname($ncxHref));
            }
        }

        // Spine-Reihenfolge auslesen
        $spineIds = [];
        foreach ($xpath->query('//*[local-name()="spine"]/*[local-name()="itemref"]') ?: [] as $ref) {
            $idref = (string)$ref->getAttribute('idref');
            if (isset($manifest[$idref])) {
                $spineIds[] = $idref;
            }
        }

        // Spine-Href → Kapitel-Index Map (für interne Querverweise)
        $hrefToChapterIndex = [];
        $spineItems = [];
        foreach ($spineIds as $idref) {
            $item = $manifest[$idref];
            if (!str_contains($item['media_type'], 'html') && !str_contains($item['media_type'], 'xml')) {
                continue;
            }
            $hrefToChapterIndex[$item['full_href']] = count($spineItems);
            $spineItems[] = $item;
        }

        $assets = [];
        $chapters = [];

        foreach ($spineItems as $idx => $item) {
            $rawXhtml = $zip->get($item['full_href']);
            if ($rawXhtml === null) {
                continue;
            }

            $bodyHtml = self::extractBodyHtml($rawXhtml);
            $chapterDir = dirname($item['full_href']);
            $chapterDir = ($chapterDir === '.' || $chapterDir === '') ? '' : $chapterDir . '/';

            $sanitized = HtmlSanitizer::sanitize($bodyHtml, static function (string $type, string $url) use ($zip, $chapterDir, $bookId, &$assets, $hrefToChapterIndex): ?string {
                if ($url === '' || str_starts_with($url, '#')) {
                    return $url;
                }
                if (preg_match('/^(https?:\/\/|mailto:)/i', $url)) {
                    return $url;
                }

                if ($type === 'img') {
                    $cleanRel = rawurldecode(explode('#', explode('?', $url, 2)[0], 2)[0]);
                    $resolved = ZipReader::normalizePath($chapterDir . $cleanRel);
                    if ($resolved === '') {
                        return null;
                    }
                    $imgBytes = $zip->get($resolved);
                    if ($imgBytes === null) {
                        return null;
                    }
                    $ext = strtolower(pathinfo($resolved, PATHINFO_EXTENSION));
                    if (!in_array($ext, ['jpg', 'jpeg', 'png', 'gif', 'webp'], true)) {
                        return null;
                    }
                    $assetName = substr(md5($resolved), 0, 16) . '.' . $ext;
                    $assets[$assetName] = $imgBytes;
                    return "__BOOKLY_ASSET__/{$assetName}";
                }

                if ($type === 'href') {
                    [$targetPath, $frag] = array_pad(explode('#', $url, 2), 2, '');
                    $resolved = ZipReader::normalizePath($chapterDir . rawurldecode($targetPath));
                    if (isset($hrefToChapterIndex[$resolved])) {
                        $targetIdx = $hrefToChapterIndex[$resolved];
                        return 'chapter:' . $targetIdx . ($frag !== '' ? '#' . $frag : '');
                    }
                    return null;
                }

                return null;
            });

            $plain = HtmlSanitizer::extractPlainText($sanitized);
            if ($plain === '' && !str_contains($sanitized, '<img')) {
                continue;
            }

            $title = $tocTitles[$item['full_href']] ?? self::guessHeadingFromHtml($sanitized) ?? ('Kapitel ' . (count($chapters) + 1));

            $chapters[] = [
                'title' => $title,
                'html' => $sanitized,
                'plain_text' => $plain,
                'href' => $item['full_href'],
            ];
        }

        if ($chapters === []) {
            throw new RuntimeException('In der EPUB-Datei wurden keine lesbaren Kapitel gefunden.');
        }

        return [
            'meta' => $meta,
            'cover_data' => $coverData,
            'cover_mime' => $coverMime,
            'chapters' => $chapters,
            'assets' => $assets,
        ];
    }

    private static function findOpfPath(string $containerXml): ?string
    {
        $prev = libxml_use_internal_errors(true);
        $dom = new DOMDocument();
        $dom->loadXML($containerXml, LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        $xpath = new DOMXPath($dom);
        $nodes = $xpath->query('//*[local-name()="rootfile"]/@full-path');
        if ($nodes && $nodes->length > 0) {
            return ZipReader::normalizePath((string)$nodes->item(0)?->nodeValue);
        }
        return null;
    }

    private static function firstText(DOMXPath $xpath, string $query): ?string
    {
        $nodes = $xpath->query($query);
        if ($nodes && $nodes->length > 0) {
            $val = trim((string)$nodes->item(0)?->textContent);
            return $val !== '' ? $val : null;
        }
        return null;
    }

    /** @return string[] */
    private static function allTexts(DOMXPath $xpath, string $query): array
    {
        $out = [];
        $nodes = $xpath->query($query);
        if ($nodes) {
            foreach ($nodes as $n) {
                $val = trim((string)$n->textContent);
                if ($val !== '' && !in_array($val, $out, true)) {
                    $out[] = $val;
                }
            }
        }
        return $out;
    }

    private static function extractIsbn(DOMXPath $xpath): string
    {
        foreach (self::allTexts($xpath, '//dc:identifier') as $id) {
            $clean = preg_replace('/[^0-9Xx]/', '', $id) ?? '';
            if (strlen($clean) === 10 || strlen($clean) === 13) {
                return strtoupper($clean);
            }
        }
        return '';
    }

    private static function extractYear(string $date): string
    {
        if (preg_match('/\b(1[5-9]\d{2}|20\d{2})\b/', $date, $m)) {
            return $m[1];
        }
        return '';
    }

    private static function normalizeLang(string $lang): string
    {
        $lang = strtolower(trim($lang));
        if (preg_match('/^([a-z]{2})/', $lang, $m)) {
            return $m[1];
        }
        return 'de';
    }

    /** @return array<string, string> */
    private static function parseNavTitles(string $navXml, string $navDir): array
    {
        $dir = ($navDir === '.' || $navDir === '') ? '' : $navDir . '/';
        $prev = libxml_use_internal_errors(true);
        $dom = new DOMDocument();
        $dom->loadHTML('<?xml encoding="utf-8" ?>' . $navXml, LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        $xpath = new DOMXPath($dom);
        $map = [];
        foreach ($xpath->query('//nav//a[@href]') ?: [] as $a) {
            $href = rawurldecode(explode('#', (string)$a->getAttribute('href'), 2)[0]);
            $full = ZipReader::normalizePath($dir . $href);
            $label = trim(preg_replace('/\s+/u', ' ', (string)$a->textContent) ?? '');
            if ($full !== '' && $label !== '' && !isset($map[$full])) {
                $map[$full] = $label;
            }
        }
        return $map;
    }

    /** @return array<string, string> */
    private static function parseNcxTitles(string $ncxXml, string $ncxDir): array
    {
        $dir = ($ncxDir === '.' || $ncxDir === '') ? '' : $ncxDir . '/';
        $prev = libxml_use_internal_errors(true);
        $dom = new DOMDocument();
        $dom->loadXML($ncxXml, LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        $xpath = new DOMXPath($dom);
        $map = [];
        foreach ($xpath->query('//*[local-name()="navPoint"]') ?: [] as $np) {
            $labelNode = $xpath->query('.//*[local-name()="navLabel"]/*[local-name()="text"]', $np)?->item(0);
            $contentNode = $xpath->query('.//*[local-name()="content"]/@src', $np)?->item(0);
            if ($labelNode && $contentNode) {
                $href = rawurldecode(explode('#', (string)$contentNode->nodeValue, 2)[0]);
                $full = ZipReader::normalizePath($dir . $href);
                $label = trim(preg_replace('/\s+/u', ' ', (string)$labelNode->textContent) ?? '');
                if ($full !== '' && $label !== '' && !isset($map[$full])) {
                    $map[$full] = $label;
                }
            }
        }
        return $map;
    }

    private static function extractBodyHtml(string $xhtml): string
    {
        if (preg_match('/<body[^>]*>(.*)<\/body>/is', $xhtml, $m)) {
            return $m[1];
        }
        return $xhtml;
    }

    private static function guessHeadingFromHtml(string $html): ?string
    {
        if (preg_match('/<h[1-3][^>]*>(.*?)<\/h[1-3]>/is', $html, $m)) {
            $t = trim(html_entity_decode(strip_tags($m[1]), ENT_QUOTES | ENT_HTML5, 'UTF-8'));
            if ($t !== '') {
                return mb_substr($t, 0, 120);
            }
        }
        return null;
    }

    /**
     * Prüft META-INF/encryption.xml auf echten DRM-Kopierschutz.
     * Reine Schriftarten-Obfuskation (IDPF / Adobe Font Mangling) gilt nicht als DRM.
     */
    public static function hasDrmEncryption(string $encryptionXml): bool
    {
        $prev = libxml_use_internal_errors(true);
        $dom = new DOMDocument();
        $ok = @$dom->loadXML($encryptionXml, LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        if (!$ok) {
            return str_contains($encryptionXml, 'EncryptedData');
        }

        $xpath = new DOMXPath($dom);
        $fontObfuscationAlgs = [
            'http://www.idpf.org/2008/embedding',
            'http://ns.adobe.com/pdf/enc#rc',
        ];

        $nodes = $xpath->query('//*[local-name()="EncryptedData"]');
        if (!$nodes || $nodes->length === 0) {
            return false;
        }

        foreach ($nodes as $node) {
            $method = $xpath->query('.//*[local-name()="EncryptionMethod"]/@Algorithm', $node);
            $alg = ($method && $method->length > 0) ? strtolower(trim((string)$method->item(0)?->nodeValue)) : '';
            if ($alg === '' || !in_array($alg, $fontObfuscationAlgs, true)) {
                return true;
            }
        }
        return false;
    }
}
