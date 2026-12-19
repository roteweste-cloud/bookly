<?php
declare(strict_types=1);

namespace Bookly\Services;

/**
 * Stabile, kostenlose Buch-APIs für Metadaten & Cover-Abruf:
 * - Apple Books (iTunes Search API) – gestochen scharfe Cover
 * - Google Books API – umfangreiche deutsch-/englischsprachige Metadaten
 * - Open Library API – solider Fallback für Klassiker & ISBNs
 * Ausdrücklich KEIN Amazon-Scraping.
 */
final class MetadataFetcher
{
    /**
     * @return array<int, array<string, mixed>>
     */
    public static function search(string $query, string $author = '', string $isbn = ''): array
    {
        $q = trim($query);
        $a = trim($author);
        $i = preg_replace('/[^0-9Xx]/', '', trim($isbn)) ?? '';

        if ($q === '' && $i === '') {
            return [];
        }

        $results = [];

        // 1. Apple Books (iTunes Search API)
        foreach (self::fetchAppleBooks($i !== '' ? $i : trim("$q $a")) as $item) {
            $results[] = $item;
        }

        // 2. Google Books API
        $gQuery = $i !== '' ? "isbn:{$i}" : trim($q . ($a !== '' ? " inauthor:{$a}" : ''));
        foreach (self::fetchGoogleBooks($gQuery) as $item) {
            $results[] = $item;
        }

        // 3. Open Library API
        foreach (self::fetchOpenLibrary($q, $a, $i) as $item) {
            $results[] = $item;
        }

        return $results;
    }

    private static function fetchAppleBooks(string $term): array
    {
        $url = 'https://itunes.apple.com/search?' . http_build_query([
            'term' => $term,
            'media' => 'ebook',
            'country' => 'DE',
            'limit' => 5,
        ]);
        $data = self::httpGetJson($url);
        if (!$data || empty($data['results']) || !is_array($data['results'])) {
            return [];
        }

        $out = [];
        foreach ($data['results'] as $r) {
            $thumb = (string)($r['artworkUrl100'] ?? '');
            $hiRes = $thumb !== '' ? preg_replace('/100x100bb/i', '600x900bb', $thumb) : '';
            $year = '';
            if (!empty($r['releaseDate']) && preg_match('/^(\d{4})/', (string)$r['releaseDate'], $m)) {
                $year = $m[1];
            }
            $out[] = [
                'source' => 'Apple Books',
                'title' => (string)($r['trackName'] ?? ''),
                'subtitle' => '',
                'author' => (string)($r['artistName'] ?? ''),
                'description' => trim(html_entity_decode(strip_tags((string)($r['description'] ?? '')), ENT_QUOTES | ENT_HTML5, 'UTF-8')),
                'publisher' => '',
                'published_year' => $year,
                'isbn' => '',
                'language' => 'de',
                'tags' => TagService::normalizeTags((array)($r['genres'] ?? [])),
                'cover_url' => $hiRes,
            ];
        }
        return $out;
    }

    private static function fetchGoogleBooks(string $q): array
    {
        $url = 'https://www.googleapis.com/books/v1/volumes?' . http_build_query([
            'q' => $q,
            'maxResults' => 5,
            'printType' => 'books',
        ]);
        $data = self::httpGetJson($url);
        if (!$data || empty($data['items']) || !is_array($data['items'])) {
            return [];
        }

        $out = [];
        foreach ($data['items'] as $item) {
            $v = $item['volumeInfo'] ?? [];
            if (!is_array($v) || empty($v['title'])) {
                continue;
            }
            $isbn = '';
            foreach ((array)($v['industryIdentifiers'] ?? []) as $ident) {
                if (($ident['type'] ?? '') === 'ISBN_13') {
                    $isbn = (string)$ident['identifier'];
                    break;
                }
                if (($ident['type'] ?? '') === 'ISBN_10' && $isbn === '') {
                    $isbn = (string)$ident['identifier'];
                }
            }
            $cover = (string)($v['imageLinks']['thumbnail'] ?? $v['imageLinks']['smallThumbnail'] ?? '');
            if ($cover !== '') {
                $cover = preg_replace('/^http:\/\//i', 'https://', $cover) ?? $cover;
                $cover = str_replace('&edge=curl', '', $cover);
            }
            $year = '';
            if (!empty($v['publishedDate']) && preg_match('/^(\d{4})/', (string)$v['publishedDate'], $m)) {
                $year = $m[1];
            }
            $out[] = [
                'source' => 'Google Books',
                'title' => (string)$v['title'],
                'subtitle' => (string)($v['subtitle'] ?? ''),
                'author' => implode(', ', (array)($v['authors'] ?? [])),
                'description' => trim(strip_tags((string)($v['description'] ?? ''))),
                'publisher' => (string)($v['publisher'] ?? ''),
                'published_year' => $year,
                'isbn' => $isbn,
                'language' => substr(strtolower((string)($v['language'] ?? 'de')), 0, 2),
                'tags' => TagService::normalizeTags((array)($v['categories'] ?? [])),
                'cover_url' => $cover,
            ];
        }
        return $out;
    }

    private static function fetchOpenLibrary(string $q, string $author, string $isbn): array
    {
        $params = ['limit' => 4];
        if ($isbn !== '') {
            $params['isbn'] = $isbn;
        } else {
            $params['title'] = $q;
            if ($author !== '') {
                $params['author'] = $author;
            }
        }
        $url = 'https://openlibrary.org/search.json?' . http_build_query($params);
        $data = self::httpGetJson($url);
        if (!$data || empty($data['docs']) || !is_array($data['docs'])) {
            return [];
        }

        $out = [];
        foreach ($data['docs'] as $d) {
            if (empty($d['title'])) {
                continue;
            }
            $cover = !empty($d['cover_i'])
                ? 'https://covers.openlibrary.org/b/id/' . (int)$d['cover_i'] . '-L.jpg'
                : '';
            $out[] = [
                'source' => 'Open Library',
                'title' => (string)$d['title'],
                'subtitle' => (string)($d['subtitle'] ?? ''),
                'author' => implode(', ', array_slice((array)($d['author_name'] ?? []), 0, 3)),
                'description' => '',
                'publisher' => (string)(($d['publisher'][0] ?? '')),
                'published_year' => !empty($d['first_publish_year']) ? (string)$d['first_publish_year'] : '',
                'isbn' => (string)(($d['isbn'][0] ?? '')),
                'language' => 'de',
                'tags' => TagService::normalizeTags((array)($d['subject'] ?? [])),
                'cover_url' => $cover,
            ];
        }
        return $out;
    }

    private static function httpGetJson(string $url): ?array
    {
        $ctx = stream_context_create([
            'http' => [
                'method' => 'GET',
                'timeout' => 5,
                'header' => "User-Agent: BooklyReader/1.0\r\nAccept: application/json\r\n",
            ],
            'ssl' => [
                'verify_peer' => true,
                'verify_peer_name' => true,
            ],
        ]);
        $raw = @file_get_contents($url, false, $ctx);
        if ($raw === false) {
            return null;
        }
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : null;
    }
}
