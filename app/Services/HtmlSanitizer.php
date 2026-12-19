<?php
declare(strict_types=1);

namespace Bookly\Services;

use DOMDocument;
use DOMElement;
use DOMNode;

/**
 * Strikter Whitelist-HTML-Sanitizer für Buchkapitel (EPUB & Markdown).
 * Entfernt Skripte, Event-Handler, fremde Inline-Stile und vereinheitlicht das Buch-HTML.
 */
final class HtmlSanitizer
{
    private const ALLOWED_TAGS = [
        'p', 'br', 'hr',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'em', 'i', 'strong', 'b', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'mark', 'abbr', 'cite', 'q', 'dfn', 'kbd', 'var',
        'blockquote', 'pre', 'code',
        'ul', 'ol', 'li', 'dl', 'dt', 'dd',
        'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
        'figure', 'figcaption', 'img',
        'a', 'span', 'div', 'section', 'article', 'aside', 'header', 'footer',
    ];

    private const DROP_WITH_CONTENT = [
        'script', 'style', 'iframe', 'object', 'embed', 'applet', 'form',
        'input', 'button', 'select', 'textarea', 'noscript', 'template',
        'head', 'meta', 'link', 'title', 'base', 'audio', 'video', 'canvas', 'svg',
    ];

    private const ALLOWED_ATTRS = [
        'a' => ['href', 'id', 'title', 'data-chapter-href', 'class'],
        'img' => ['src', 'alt', 'title', 'class'],
        'th' => ['colspan', 'rowspan'],
        'td' => ['colspan', 'rowspan'],
        'ol' => ['start', 'type'],
        '*' => ['id', 'lang', 'class'],
    ];

    private const ALLOWED_CLASSES = [
        'scene-break', 'footnote', 'footnotes', 'footnote-ref', 'footnote-back',
        'epigraph', 'verse', 'align-center', 'align-right', 'book-img', 'chapter-title',
    ];

    /**
     * @param callable|null $urlRewriter fn(string $type, string $url): ?string  ($type: 'img'|'href')
     */
    public static function sanitize(string $html, ?callable $urlRewriter = null): string
    {
        if (trim($html) === '') {
            return '';
        }

        $prev = libxml_use_internal_errors(true);
        $dom = new DOMDocument('1.0', 'UTF-8');
        $wrapped = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div id="__bookly_root__">'
            . $html . '</div></body></html>';
        $dom->loadHTML($wrapped, LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD | LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);

        $root = $dom->getElementById('__bookly_root__');
        if (!$root) {
            return '';
        }

        self::cleanNode($root, $urlRewriter);

        $out = '';
        foreach ($root->childNodes as $child) {
            $out .= $dom->saveHTML($child);
        }
        return trim($out);
    }

    public static function extractPlainText(string $html): string
    {
        $text = html_entity_decode(strip_tags($html), ENT_QUOTES | ENT_HTML5, 'UTF-8');
        return trim(preg_replace('/\s+/u', ' ', $text) ?? '');
    }

    private static function cleanNode(DOMNode $node, ?callable $urlRewriter): void
    {
        $children = [];
        foreach ($node->childNodes as $child) {
            $children[] = $child;
        }

        foreach ($children as $child) {
            if ($child->nodeType === XML_COMMENT_NODE) {
                $node->removeChild($child);
                continue;
            }
            if ($child->nodeType !== XML_ELEMENT_NODE) {
                continue;
            }
            /** @var DOMElement $child */
            $tag = strtolower($child->tagName);

            if (in_array($tag, self::DROP_WITH_CONTENT, true)) {
                $node->removeChild($child);
                continue;
            }

            // Rekursiv Kinder bereinigen
            self::cleanNode($child, $urlRewriter);

            if (!in_array($tag, self::ALLOWED_TAGS, true)) {
                // Tag entfernen, aber Kinder behalten (unwrap)
                while ($child->firstChild) {
                    $node->insertBefore($child->firstChild, $child);
                }
                $node->removeChild($child);
                continue;
            }

            // Attribute filtern
            $allowed = array_merge(self::ALLOWED_ATTRS['*'], self::ALLOWED_ATTRS[$tag] ?? []);
            $attrsToRemove = [];
            foreach ($child->attributes as $attr) {
                $aName = strtolower($attr->name);
                if (!in_array($aName, $allowed, true)) {
                    $attrsToRemove[] = $attr->name;
                }
            }
            foreach ($attrsToRemove as $aName) {
                $child->removeAttribute($aName);
            }

            // Klassen auf erlaubte semantische Buchklassen begrenzen
            if ($child->hasAttribute('class')) {
                $classes = preg_split('/\s+/', trim($child->getAttribute('class'))) ?: [];
                $kept = array_values(array_intersect($classes, self::ALLOWED_CLASSES));
                if ($kept === []) {
                    $child->removeAttribute('class');
                } else {
                    $child->setAttribute('class', implode(' ', $kept));
                }
            }

            // URLs prüfen / umschreiben
            if ($tag === 'img') {
                $src = trim($child->getAttribute('src'));
                $rewritten = $urlRewriter ? $urlRewriter('img', $src) : $src;
                if ($rewritten === null || $rewritten === '' || !self::isSafeUrl($rewritten, true)) {
                    $node->removeChild($child);
                    continue;
                }
                $child->setAttribute('src', $rewritten);
                $child->setAttribute('loading', 'lazy');
            } elseif ($tag === 'a') {
                $href = trim($child->getAttribute('href'));
                if ($href !== '') {
                    $rewritten = $urlRewriter ? $urlRewriter('href', $href) : $href;
                    if ($rewritten === null || $rewritten === '') {
                        $child->removeAttribute('href');
                    } elseif (str_starts_with($rewritten, 'chapter:')) {
                        $child->setAttribute('href', '#');
                        $child->setAttribute('data-chapter-href', substr($rewritten, 8));
                    } elseif (self::isSafeUrl($rewritten, false)) {
                        $child->setAttribute('href', $rewritten);
                        if (str_starts_with($rewritten, 'http://') || str_starts_with($rewritten, 'https://')) {
                            $child->setAttribute('target', '_blank');
                            $child->setAttribute('rel', 'noopener noreferrer');
                        }
                    } else {
                        $child->removeAttribute('href');
                    }
                }
            }
        }
    }

    private static function isSafeUrl(string $url, bool $allowRelativeAsset): bool
    {
        $trimmed = trim($url);
        if ($trimmed === '') {
            return false;
        }
        if (str_starts_with($trimmed, '#')) {
            return true;
        }
        if ($allowRelativeAsset && (str_starts_with($trimmed, '/') || str_starts_with($trimmed, 'api/') || str_starts_with($trimmed, '__BOOKLY_ASSET__/'))) {
            return true;
        }
        if (preg_match('/^https?:\/\//i', $trimmed)) {
            return true;
        }
        if (preg_match('/^mailto:/i', $trimmed)) {
            return true;
        }
        return false;
    }
}
