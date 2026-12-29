<?php
declare(strict_types=1);

namespace Bookly\Services;

use Bookly\Bootstrap;
use Bookly\Database;
use RuntimeException;

/**
 * Einheitliche Import- und Re-Upload-Pipeline für .md, .zip (MD-Buch), .epub und .pdf.
 */
final class BookIngestService
{
    public static function ingestFile(int $ownerId, string $tmpPath, string $originalFilename, array $options = []): array
    {
        $ext = strtolower(pathinfo($originalFilename, PATHINFO_EXTENSION));
        if (!in_array($ext, ['md', 'markdown', 'txt', 'epub', 'zip', 'pdf'], true)) {
            throw new RuntimeException('Nicht unterstütztes Dateiformat. Erlaubt sind .md, .epub, .zip (Markdown-Buch) und .pdf.');
        }

        $bytes = file_get_contents($tmpPath);
        if ($bytes === false || $bytes === '') {
            throw new RuntimeException('Die hochgeladene Datei ist leer.');
        }

        $format = match ($ext) {
            'epub' => 'epub',
            'zip' => 'mdzip',
            'pdf' => 'pdf',
            default => 'md',
        };

        // Magic-Byte-Prüfung
        if ($format === 'pdf' && !str_starts_with($bytes, '%PDF-')) {
            throw new RuntimeException('Die Datei ist keine gültige PDF-Datei.');
        }
        if (($format === 'epub' || $format === 'mdzip') && !str_starts_with($bytes, "PK\x03\x04")) {
            throw new RuntimeException('Die Datei ist kein gültiges ZIP-/EPUB-Archiv.');
        }

        $uuid = Bootstrap::uuid();
        $bookDir = Bootstrap::storagePath("books/{$uuid}");
        @mkdir("{$bookDir}/chapters", 0750, true);
        @mkdir("{$bookDir}/assets", 0750, true);

        $origExt = $format === 'md' ? 'md' : ($format === 'mdzip' ? 'zip' : $format);
        $origPath = "{$bookDir}/original.{$origExt}";
        file_put_contents($origPath, $bytes);

        $fallbackTitle = trim(preg_replace('/[_-]+/', ' ', pathinfo($originalFilename, PATHINFO_FILENAME)) ?? '') ?: 'Unbenanntes Buch';

        try {
            $parsed = match ($format) {
                'md' => self::processMarkdown($bytes, $fallbackTitle),
                'mdzip' => self::processMarkdownZip($origPath, $fallbackTitle),
                'epub' => self::processEpub($origPath, $fallbackTitle),
                'pdf' => self::processPdf($origPath, $fallbackTitle),
            };
        } catch (\Throwable $e) {
            self::removeDirectory($bookDir);
            throw $e;
        }

        return self::persistNewBook(
            $ownerId,
            $uuid,
            $bookDir,
            $format,
            $originalFilename,
            strlen($bytes),
            hash('sha256', $bytes),
            $parsed,
            $options
        );
    }

    public static function ingestMarkdownText(int $ownerId, string $markdown, string $fallbackTitle = 'Neuer Text', array $options = []): array
    {
        if (trim($markdown) === '') {
            throw new RuntimeException('Der Markdown-Text darf nicht leer sein.');
        }
        $uuid = Bootstrap::uuid();
        $bookDir = Bootstrap::storagePath("books/{$uuid}");
        @mkdir("{$bookDir}/chapters", 0750, true);
        @mkdir("{$bookDir}/assets", 0750, true);
        file_put_contents("{$bookDir}/original.md", $markdown);

        $parsed = self::processMarkdown($markdown, $fallbackTitle);

        return self::persistNewBook(
            $ownerId,
            $uuid,
            $bookDir,
            'md',
            preg_replace('/[^\w\-]+/u', '_', $fallbackTitle) . '.md',
            strlen($markdown),
            hash('sha256', $markdown),
            $parsed,
            $options
        );
    }

    /**
     * Erstellt einen Kindle-/Katalog-Eintrag ohne Datei-Upload (legal für DRM-geschützte Kindle-Bücher).
     * @param array<string, mixed> $data
     */
    public static function createKindleCatalogBook(int $ownerId, array $data): array
    {
        $title = trim((string)($data['title'] ?? ''));
        if ($title === '') {
            throw new RuntimeException('Bitte einen Buchtitel eingeben.');
        }

        $rawAsin = trim((string)($data['external_asin'] ?? $data['asin'] ?? ''));
        $rawUrl = trim((string)($data['external_url'] ?? ''));

        $asin = self::extractAsin($rawAsin !== '' ? $rawAsin : $rawUrl);
        $externalUrl = self::normalizeKindleUrl($rawUrl, $asin);

        $uuid = Bootstrap::uuid();
        $coverData = null;
        $coverUrl = trim((string)($data['cover_url'] ?? ''));

        $rawTags = is_array($data['tags'] ?? null) ? $data['tags'] : [];
        $parsed = [
            'meta' => [
                'title' => $title,
                'subtitle' => trim((string)($data['subtitle'] ?? '')),
                'author' => trim((string)($data['author'] ?? '')),
                'description' => trim((string)($data['description'] ?? '')),
                'language' => trim((string)($data['language'] ?? 'de')) ?: 'de',
                'series_name' => trim((string)($data['series_name'] ?? '')),
                'series_index' => isset($data['series_index']) && $data['series_index'] !== '' && is_numeric($data['series_index'])
                    ? (float)$data['series_index'] : null,
                'publisher' => trim((string)($data['publisher'] ?? '')),
                'published_year' => trim((string)($data['published_year'] ?? '')),
                'isbn' => trim((string)($data['isbn'] ?? '')),
                'tags' => $rawTags,
            ],
            'cover_data' => $coverData,
            'chapters' => [],
            'assets' => [],
        ];

        $book = self::persistNewBook(
            $ownerId,
            $uuid,
            '',
            'kindle',
            '',
            0,
            '',
            $parsed,
            [
                'visibility' => (string)($data['visibility'] ?? 'private'),
                'external_asin' => $asin,
                'external_url' => $externalUrl,
            ]
        );

        if ($coverUrl !== '') {
            try {
                $rel = ImageService::saveCoverFromUrl($uuid, $coverUrl);
                Database::pdo()->prepare("UPDATE books SET cover_type = 'file', cover_path = ?, updated_at = ? WHERE id = ?")
                    ->execute([$rel, Bootstrap::now(), (int)$book['id']]);
                $book['cover_type'] = 'file';
                $book['cover_path'] = $rel;
            } catch (\Throwable) {
                // Auto-Cover bleibt als Fallback erhalten
            }
        }

        return $book;
    }

    public static function extractAsin(string $input): string
    {
        $s = trim($input);
        if ($s === '') {
            return '';
        }
        // Direktes ASIN (10 alphanumerische Zeichen, meist B0... oder ISBN-10)
        if (preg_match('/^[A-Z0-9]{10}$/i', $s)) {
            return strtoupper($s);
        }
        // Aus Amazon- oder Kindle-URLs extrahieren (/dp/B0..., /gp/product/B0..., ?asin=B0...)
        if (preg_match('/(?:\/dp\/|\/gp\/product\/|[?&]asin=)([A-Z0-9]{10})/i', $s, $m)) {
            return strtoupper($m[1]);
        }
        return '';
    }

    public static function sanitizeExternalUrl(string $url): string
    {
        $url = trim($url);
        if ($url === '') {
            return '';
        }
        if (preg_match('/^(https?:\/\/|kindle:\/\/)/i', $url)) {
            return mb_substr($url, 0, 500);
        }
        return '';
    }

    public static function normalizeKindleUrl(string $rawUrl, string $asin = ''): string
    {
        $clean = self::sanitizeExternalUrl($rawUrl);
        $effectiveAsin = $asin !== '' ? $asin : self::extractAsin($clean);
        // Amazon-Produkt-, Embed- oder veraltete read.amazon.de-URLs auf lesen.amazon.de (volles Buch) umbiegen
        if ($effectiveAsin !== '' && (
            $clean === ''
            || preg_match('#^https?://(?:www\.)?amazon\.[a-z.]+/(?:dp|gp/product)/#i', $clean)
            || preg_match('#^https?://read\.amazon\.de/\?asin=#i', $clean)
            || str_contains($clean, '/kp/embed')
        )) {
            return 'https://lesen.amazon.de/?asin=' . rawurlencode($effectiveAsin);
        }
        return $clean;
    }

    /**
     * Ergänzt ein bestehendes Amazon-Kindle-Buch um eine echte E-Book-Datei (.epub, .md, .zip, .pdf),
     * sodass es direkt im Bookly-Reader gelesen werden kann – unter Erhalt von Metadaten, Cover,
     * Tags, Freigaben, Lesestatus, Markierungen sowie external_asin & external_url.
     */
    public static function attachFileToBook(array $book, string $tmpPath, string $originalFilename): array
    {
        $ext = strtolower(pathinfo($originalFilename, PATHINFO_EXTENSION));
        if (!in_array($ext, ['md', 'markdown', 'txt', 'epub', 'zip', 'pdf'], true)) {
            throw new RuntimeException('Nicht unterstütztes Dateiformat. Erlaubt sind .epub, .md, .zip (Markdown-Buch) und .pdf.');
        }

        $bytes = file_get_contents($tmpPath);
        if ($bytes === false || $bytes === '') {
            throw new RuntimeException('Die hochgeladene Datei ist leer.');
        }

        $format = match ($ext) {
            'epub' => 'epub',
            'zip' => 'mdzip',
            'pdf' => 'pdf',
            default => 'md',
        };

        if ($format === 'pdf' && !str_starts_with($bytes, '%PDF-')) {
            throw new RuntimeException('Die Datei ist keine gültige PDF-Datei.');
        }
        if (($format === 'epub' || $format === 'mdzip') && !str_starts_with($bytes, "PK\x03\x04")) {
            throw new RuntimeException('Die Datei ist kein gültiges ZIP-/EPUB-Archiv.');
        }

        $uuid = (string)$book['uuid'];
        $bookId = (int)$book['id'];
        $bookDir = Bootstrap::storagePath("books/{$uuid}");
        @mkdir("{$bookDir}/chapters", 0750, true);
        @mkdir("{$bookDir}/assets", 0750, true);

        $origExt = $format === 'md' ? 'md' : ($format === 'mdzip' ? 'zip' : $format);
        $origPath = "{$bookDir}/original.{$origExt}";
        file_put_contents($origPath, $bytes);

        $fallbackTitle = trim((string)$book['title']) ?: 'Unbenanntes Buch';
        $parsed = match ($format) {
            'md' => self::processMarkdown($bytes, $fallbackTitle),
            'mdzip' => self::processMarkdownZip($origPath, $fallbackTitle),
            'epub' => self::processEpub($origPath, $fallbackTitle),
            'pdf' => self::processPdf($origPath, $fallbackTitle),
        };

        foreach (glob("{$bookDir}/chapters/*.html") ?: [] as $f) {
            @unlink($f);
        }

        $stats = ['chapter_count' => 0, 'word_count' => 0, 'char_count' => 0];
        if ($format !== 'pdf') {
            $stats = self::writeChaptersAndAssets($bookDir, $bookId, $parsed['chapters'], $parsed['assets']);
        }

        $pdo = Database::pdo();
        $now = Bootstrap::now();

        // Cover nur übernehmen, wenn das Buch bisher kein eigenes Bild-Cover hatte
        $coverType = (string)($book['cover_type'] ?? 'auto');
        $coverPath = (string)($book['cover_path'] ?? '');
        if ($coverType !== 'file' && !empty($parsed['cover_data'])) {
            try {
                $coverPath = ImageService::saveCoverBytes($uuid, (string)$parsed['cover_data']);
                $coverType = 'file';
            } catch (\Throwable) {
                // Bestehendes Auto-Cover behalten
            }
        }

        $pdo->prepare(
            'UPDATE books
             SET format = ?, cover_type = ?, cover_path = ?,
                 chapter_count = ?, word_count = ?, char_count = ?,
                 file_size = ?, original_filename = ?, content_hash = ?, updated_at = ?
             WHERE id = ?'
        )->execute([
            $format,
            $coverType,
            $coverPath,
            $stats['chapter_count'],
            $stats['word_count'],
            $stats['char_count'],
            strlen($bytes),
            mb_substr($originalFilename, 0, 250),
            hash('sha256', $bytes),
            $now,
            $bookId,
        ]);

        $reanchored = $format !== 'pdf' ? self::reanchorHighlights($bookId, $parsed['chapters']) : 0;

        return [
            'format' => $format,
            'chapter_count' => $stats['chapter_count'],
            'word_count' => $stats['word_count'],
            'reanchored_highlights' => $reanchored,
        ];
    }

    /**
     * Aktualisiert ein bestehendes Markdown-/MD-ZIP-Buch unter Erhalt von Metadaten, Cover, Freigaben & Markierungen.
     */
    public static function reuploadMarkdown(array $book, string $tmpOrRaw, bool $isRawText, string $filename = 'update.md'): array
    {
        if (!in_array($book['format'], ['md', 'mdzip'], true)) {
            throw new RuntimeException('Aktualisieren (Re-Upload) wird für Markdown- und MD-ZIP-Bücher unterstützt.');
        }

        $uuid = (string)$book['uuid'];
        $bookDir = Bootstrap::storagePath("books/{$uuid}");
        @mkdir("{$bookDir}/chapters", 0750, true);
        @mkdir("{$bookDir}/assets", 0750, true);

        if ($isRawText) {
            $bytes = $tmpOrRaw;
            $format = 'md';
            file_put_contents("{$bookDir}/original.md", $bytes);
            $parsed = self::processMarkdown($bytes, (string)$book['title']);
        } else {
            $bytes = file_get_contents($tmpOrRaw) ?: '';
            $ext = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
            if ($ext === 'zip') {
                if (!str_starts_with($bytes, "PK\x03\x04")) {
                    throw new RuntimeException('Ungültige ZIP-Datei.');
                }
                $format = 'mdzip';
                $origPath = "{$bookDir}/original.zip";
                file_put_contents($origPath, $bytes);
                $parsed = self::processMarkdownZip($origPath, (string)$book['title']);
            } else {
                $format = 'md';
                file_put_contents("{$bookDir}/original.md", $bytes);
                $parsed = self::processMarkdown($bytes, (string)$book['title']);
            }
        }

        // Alte Kapitel-Dateien aufräumen & neu schreiben
        foreach (glob("{$bookDir}/chapters/*.html") ?: [] as $f) {
            @unlink($f);
        }
        $stats = self::writeChaptersAndAssets($bookDir, (int)$book['id'], $parsed['chapters'], $parsed['assets']);

        Database::pdo()->prepare(
            'UPDATE books SET format = ?, chapter_count = ?, word_count = ?, char_count = ?,
                              file_size = ?, content_hash = ?, updated_at = ?
             WHERE id = ?'
        )->execute([
            $format,
            $stats['chapter_count'],
            $stats['word_count'],
            $stats['char_count'],
            strlen($bytes),
            hash('sha256', $bytes),
            Bootstrap::now(),
            (int)$book['id'],
        ]);

        // Bestehende Markierungen per Quote-Context neu verankern & Hörbuch-SRTs neu ausrichten
        $reanchored = self::reanchorHighlights((int)$book['id'], $parsed['chapters']);
        $realignedAudio = AudiobookService::realignAllTracksForBook($book);

        return [
            'chapter_count' => $stats['chapter_count'],
            'word_count' => $stats['word_count'],
            'reanchored_highlights' => $reanchored,
            'realigned_audiobook_tracks' => $realignedAudio,
        ];
    }

    public static function deleteBookFiles(array $book): void
    {
        $uuid = (string)$book['uuid'];
        self::removeDirectory(Bootstrap::storagePath("books/{$uuid}"));
        if (!empty($book['cover_path'])) {
            $coverFile = Bootstrap::storagePath((string)$book['cover_path']);
            if (is_file($coverFile)) {
                @unlink($coverFile);
            }
        }
    }

    private static function persistNewBook(
        int $ownerId,
        string $uuid,
        string $bookDir,
        string $format,
        string $originalFilename,
        int $fileSize,
        string $contentHash,
        array $parsed,
        array $options = []
    ): array {
        $meta = $parsed['meta'];
        $title = trim((string)($meta['title'] ?? '')) ?: 'Unbenanntes Buch';
        $author = trim((string)($meta['author'] ?? ''));
        $coverPreset = 'classic';
        $coverColor = AutoCoverService::defaultColorForTitle($title . '|' . $author);

        $coverType = 'auto';
        $coverPath = '';
        if (!empty($parsed['cover_data'])) {
            try {
                $coverPath = ImageService::saveCoverBytes($uuid, (string)$parsed['cover_data']);
                $coverType = 'file';
            } catch (\Throwable) {
                $coverType = 'auto';
                $coverPath = '';
            }
        }

        $visibility = (string)($options['visibility'] ?? 'private');
        if (!in_array($visibility, ['private', 'selected', 'all'], true)) {
            $visibility = 'private';
        }
        $externalAsin = mb_substr(trim((string)($options['external_asin'] ?? '')), 0, 32);
        $externalUrl = self::sanitizeExternalUrl((string)($options['external_url'] ?? ''));

        $rawTags = (array)($meta['tags'] ?? []);
        if (isset($options['tags']) && is_array($options['tags'])) {
            $rawTags = array_merge($rawTags, $options['tags']);
        }
        $tags = TagService::normalizeTags($rawTags);
        $tags = TagService::applySystemTags($tags, [
            'format' => $format,
            'author' => $author,
            'external_asin' => $externalAsin,
            'external_url' => $externalUrl,
        ]);

        $now = Bootstrap::now();
        $pdo = Database::pdo();
        $stmt = $pdo->prepare(
            'INSERT INTO books (
                uuid, owner_id, format, title, subtitle, author, description, language,
                series_name, series_index, publisher, published_year, isbn, tags_json,
                external_asin, external_url,
                visibility, cover_type, cover_path, cover_preset, cover_color,
                chapter_count, word_count, char_count, file_size, original_filename, content_hash,
                created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?)'
        );

        $stmt->execute([
            $uuid,
            $ownerId,
            $format,
            mb_substr($title, 0, 250),
            mb_substr(trim((string)($meta['subtitle'] ?? '')), 0, 250),
            mb_substr($author, 0, 250),
            trim((string)($meta['description'] ?? '')),
            substr(strtolower(trim((string)($meta['language'] ?? 'de'))), 0, 10) ?: 'de',
            mb_substr(trim((string)($meta['series_name'] ?? '')), 0, 180),
            isset($meta['series_index']) && is_numeric($meta['series_index']) ? (float)$meta['series_index'] : null,
            mb_substr(trim((string)($meta['publisher'] ?? '')), 0, 180),
            mb_substr(trim((string)($meta['published_year'] ?? '')), 0, 16),
            mb_substr(trim((string)($meta['isbn'] ?? '')), 0, 32),
            json_encode(array_slice($tags, 0, 12), JSON_UNESCAPED_UNICODE),
            $externalAsin,
            $externalUrl,
            $visibility,
            $coverType,
            $coverPath,
            $coverPreset,
            $coverColor,
            $fileSize,
            mb_substr($originalFilename, 0, 250),
            $contentHash,
            $now,
            $now,
        ]);

        $bookId = (int)$pdo->lastInsertId();

        if (!in_array($format, ['pdf', 'kindle'], true) && $bookDir !== '') {
            $stats = self::writeChaptersAndAssets($bookDir, $bookId, $parsed['chapters'], $parsed['assets']);
            $pdo->prepare('UPDATE books SET chapter_count = ?, word_count = ?, char_count = ? WHERE id = ?')
                ->execute([$stats['chapter_count'], $stats['word_count'], $stats['char_count'], $bookId]);
        }

        $row = $pdo->prepare('SELECT * FROM books WHERE id = ?');
        $row->execute([$bookId]);
        return $row->fetch() ?: ['id' => $bookId];
    }

    private static function writeChaptersAndAssets(string $bookDir, int $bookId, array $chapters, array $assets): array
    {
        foreach ($assets as $name => $bytes) {
            $safe = basename($name);
            file_put_contents("{$bookDir}/assets/{$safe}", $bytes);
        }

        $baseUrl = Bootstrap::$basePath . "/api/books/{$bookId}/asset/";
        $manifestChapters = [];
        $totalWords = 0;
        $totalChars = 0;

        foreach ($chapters as $idx => $ch) {
            $html = str_replace('__BOOKLY_ASSET__/', $baseUrl, (string)$ch['html']);
            file_put_contents("{$bookDir}/chapters/{$idx}.html", $html);

            $plain = (string)($ch['plain_text'] ?? HtmlSanitizer::extractPlainText($html));
            $chars = mb_strlen($plain);
            $words = $plain === '' ? 0 : count(preg_split('/\s+/u', $plain) ?: []);
            $totalChars += $chars;
            $totalWords += $words;

            $manifestChapters[] = [
                'index' => $idx,
                'title' => (string)$ch['title'],
                'char_count' => $chars,
                'word_count' => $words,
            ];
        }

        file_put_contents(
            "{$bookDir}/manifest.json",
            json_encode([
                'chapters' => $manifestChapters,
                'total_chars' => $totalChars,
                'total_words' => $totalWords,
            ], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT)
        );

        return [
            'chapter_count' => count($manifestChapters),
            'word_count' => $totalWords,
            'char_count' => $totalChars,
        ];
    }

    private static function processMarkdown(string $raw, string $fallbackTitle): array
    {
        $fm = MarkdownParser::extractFrontmatter($raw);
        $meta = $fm['meta'];
        $body = $fm['body'];

        $title = (string)($meta['title'] ?? '');
        if ($title === '' && preg_match('/^#\s+(.+)$/m', $body, $m)) {
            $title = trim($m[1], " #\t");
        }
        if ($title === '') {
            $title = $fallbackTitle;
        }

        $rawChapters = MarkdownParser::splitIntoChapters($body, $title);
        $chapters = [];
        foreach ($rawChapters as $ch) {
            $html = HtmlSanitizer::sanitize(MarkdownParser::toHtml($ch['markdown']));
            $chapters[] = [
                'title' => $ch['title'],
                'html' => $html,
                'plain_text' => HtmlSanitizer::extractPlainText($html),
            ];
        }

        return [
            'meta' => [
                'title' => $title,
                'subtitle' => (string)($meta['subtitle'] ?? ''),
                'author' => (string)($meta['author'] ?? $meta['autor'] ?? ''),
                'description' => (string)($meta['description'] ?? $meta['beschreibung'] ?? ''),
                'language' => (string)($meta['language'] ?? $meta['lang'] ?? $meta['sprache'] ?? 'de'),
                'series_name' => (string)($meta['series'] ?? $meta['reihe'] ?? ''),
                'series_index' => $meta['series_index'] ?? $meta['band'] ?? null,
                'publisher' => (string)($meta['publisher'] ?? $meta['verlag'] ?? ''),
                'published_year' => (string)($meta['year'] ?? $meta['date'] ?? $meta['jahr'] ?? ''),
                'isbn' => (string)($meta['isbn'] ?? ''),
                'tags' => (array)($meta['tags'] ?? $meta['schlagworte'] ?? []),
            ],
            'cover_data' => null,
            'chapters' => $chapters,
            'assets' => [],
        ];
    }

    private static function processMarkdownZip(string $zipPath, string $fallbackTitle): array
    {
        $zip = new ZipReader($zipPath);
        $files = $zip->listFiles();

        $mdFiles = [];
        $coverData = null;
        $meta = [];

        foreach ($files as $f) {
            $base = strtolower(basename($f));
            $ext = strtolower(pathinfo($f, PATHINFO_EXTENSION));
            if (in_array($ext, ['md', 'markdown'], true) && $base !== 'summary.md') {
                $mdFiles[] = $f;
            } elseif (in_array($base, ['cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp'], true) && $coverData === null) {
                $coverData = $zip->get($f);
            } elseif (in_array($base, ['book.yaml', 'meta.yaml', 'metadata.yaml'], true)) {
                $rawYaml = $zip->get($f);
                if ($rawYaml !== null) {
                    $fm = MarkdownParser::extractFrontmatter("---\n{$rawYaml}\n---\n");
                    $meta = array_merge($meta, $fm['meta']);
                }
            }
        }

        if ($mdFiles === []) {
            throw new RuntimeException('Im ZIP-Archiv wurden keine Markdown-Dateien (.md) gefunden.');
        }

        natsort($mdFiles);
        $mdFiles = array_values($mdFiles);

        $assets = [];
        $chapters = [];

        foreach ($mdFiles as $idx => $mdPath) {
            $raw = $zip->get($mdPath);
            if ($raw === null || trim($raw) === '') {
                continue;
            }
            $fm = MarkdownParser::extractFrontmatter($raw);
            if ($idx === 0) {
                $meta = array_merge($fm['meta'], $meta);
            }

            $mdDir = dirname($mdPath);
            $mdDir = ($mdDir === '.' || $mdDir === '') ? '' : $mdDir . '/';

            $imgResolver = static function (string $src) use ($zip, $mdDir, &$assets): ?string {
                if (preg_match('/^https?:\/\//i', $src)) {
                    return $src;
                }
                $clean = rawurldecode(explode('#', explode('?', $src, 2)[0], 2)[0]);
                $resolved = ZipReader::normalizePath($mdDir . $clean);
                $bytes = $resolved !== '' ? $zip->get($resolved) : null;
                if ($bytes === null) {
                    return null;
                }
                $ext = strtolower(pathinfo($resolved, PATHINFO_EXTENSION));
                if (!in_array($ext, ['jpg', 'jpeg', 'png', 'gif', 'webp'], true)) {
                    return null;
                }
                $assetName = substr(md5($resolved), 0, 16) . '.' . $ext;
                $assets[$assetName] = $bytes;
                return "__BOOKLY_ASSET__/{$assetName}";
            };

            $fileFallback = trim(preg_replace('/^\d+[\s._-]+/', '', pathinfo($mdPath, PATHINFO_FILENAME)) ?? '') ?: ('Kapitel ' . ($idx + 1));
            $title = (string)($fm['meta']['title'] ?? '');
            if ($title === '' && preg_match('/^#\s+(.+)$/m', $fm['body'], $m)) {
                $title = trim($m[1], " #\t");
            }
            if ($title === '') {
                $title = $fileFallback;
            }

            $html = HtmlSanitizer::sanitize(MarkdownParser::toHtml($fm['body'], $imgResolver));
            $chapters[] = [
                'title' => $title,
                'html' => $html,
                'plain_text' => HtmlSanitizer::extractPlainText($html),
            ];
        }

        $bookTitle = (string)($meta['title'] ?? $fallbackTitle);

        return [
            'meta' => [
                'title' => $bookTitle,
                'subtitle' => (string)($meta['subtitle'] ?? ''),
                'author' => (string)($meta['author'] ?? $meta['autor'] ?? ''),
                'description' => (string)($meta['description'] ?? $meta['beschreibung'] ?? ''),
                'language' => (string)($meta['language'] ?? $meta['lang'] ?? 'de'),
                'series_name' => (string)($meta['series'] ?? $meta['reihe'] ?? ''),
                'series_index' => $meta['series_index'] ?? null,
                'publisher' => (string)($meta['publisher'] ?? ''),
                'published_year' => (string)($meta['year'] ?? ''),
                'isbn' => (string)($meta['isbn'] ?? ''),
                'tags' => (array)($meta['tags'] ?? []),
            ],
            'cover_data' => $coverData,
            'chapters' => $chapters,
            'assets' => $assets,
        ];
    }

    private static function processEpub(string $epubPath, string $fallbackTitle): array
    {
        $parsed = EpubParser::parse($epubPath, 0);
        if (trim((string)($parsed['meta']['title'] ?? '')) === '') {
            $parsed['meta']['title'] = $fallbackTitle;
        }
        return $parsed;
    }

    private static function processPdf(string $pdfPath, string $fallbackTitle): array
    {
        $info = PdfInspector::inspect($pdfPath);
        return [
            'meta' => [
                'title' => $info['title'] !== '' ? $info['title'] : $fallbackTitle,
                'author' => $info['author'],
                'language' => 'de',
                'tags' => [],
            ],
            'cover_data' => null,
            'chapters' => [],
            'assets' => [],
        ];
    }

    /**
     * Sucht bestehende Markierungen nach einem Markdown-Re-Upload per Zitat + Kontext neu.
     */
    private static function reanchorHighlights(int $bookId, array $newChapters): int
    {
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT id, chapter_index, quote_exact, quote_prefix, quote_suffix FROM highlights WHERE book_id = ?');
        $stmt->execute([$bookId]);
        $highlights = $stmt->fetchAll();

        $reanchored = 0;
        $upd = $pdo->prepare('UPDATE highlights SET chapter_index = ?, start_offset = ?, end_offset = ?, updated_at = ? WHERE id = ?');

        foreach ($highlights as $hl) {
            $quote = (string)$hl['quote_exact'];
            if ($quote === '') {
                continue;
            }
            $prefix = (string)$hl['quote_prefix'];
            $suffix = (string)$hl['quote_suffix'];

            $bestChapter = null;
            $bestOffset = null;

            foreach ($newChapters as $cIdx => $ch) {
                $plain = (string)$ch['plain_text'];
                $pos = mb_strpos($plain, $quote);
                if ($pos === false) {
                    continue;
                }
                // Wenn Kontext passt, sofort übernehmen
                $contextMatch = ($prefix !== '' && mb_strpos($plain, $prefix . $quote) !== false)
                    || ($suffix !== '' && mb_strpos($plain, $quote . $suffix) !== false);

                if ($contextMatch) {
                    $bestChapter = $cIdx;
                    $bestOffset = $pos;
                    break;
                }
                if ($bestChapter === null) {
                    $bestChapter = $cIdx;
                    $bestOffset = $pos;
                }
            }

            if ($bestChapter !== null && $bestOffset !== null) {
                $upd->execute([
                    $bestChapter,
                    $bestOffset,
                    $bestOffset + mb_strlen($quote),
                    Bootstrap::now(),
                    (int)$hl['id'],
                ]);
                $reanchored++;
            }
        }
        return $reanchored;
    }

    private static function removeDirectory(string $dir): void
    {
        if (!is_dir($dir)) {
            return;
        }
        $items = scandir($dir) ?: [];
        foreach ($items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            $p = $dir . '/' . $item;
            if (is_dir($p)) {
                self::removeDirectory($p);
            } else {
                @unlink($p);
            }
        }
        @rmdir($dir);
    }
}
