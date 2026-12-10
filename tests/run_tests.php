<?php
declare(strict_types=1);

// Bookly – Automatisierte PHP-Testsuite (läuft direkt mit PHP 8.x ohne externe Pakete)
require_once dirname(__DIR__) . '/app/Bootstrap.php';

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Services\AutoCoverService;
use Bookly\Services\BookIngestService;
use Bookly\Services\HtmlSanitizer;
use Bookly\Services\MarkdownParser;
use Bookly\Services\ZipReader;

$passed = 0;
$failed = 0;

function assertTrue(bool $cond, string $label): void {
    global $passed, $failed;
    if ($cond) {
        $passed++;
        echo "[PASS] {$label}\n";
    } else {
        $failed++;
        echo "[FAIL] {$label}\n";
    }
}

/**
 * Erstellt ein gültiges Store-ZIP (Method 0) in reinem PHP ohne ext-zip.
 * @param array<string, string> $files
 */
function buildTestZip(string $destPath, array $files): void {
    $data = '';
    $cd = '';
    $count = 0;
    foreach ($files as $name => $content) {
        $offset = strlen($data);
        $crc = crc32($content);
        $len = strlen($content);
        $nameLen = strlen($name);
        $data .= "PK\x03\x04" . pack('vvvvvVVVvv', 20, 0, 0, 0, 0, $crc, $len, $len, $nameLen, 0) . $name . $content;
        $cd .= "PK\x01\x02" . pack('vvvvvvVVVvvvvvVV', 20, 20, 0, 0, 0, 0, $crc, $len, $len, $nameLen, 0, 0, 0, 0, 0, $offset) . $name;
        $count++;
    }
    $cdOffset = strlen($data);
    $cdSize = strlen($cd);
    $eocd = "PK\x05\x06" . pack('vvvvVVv', 0, 0, $count, $count, $cdSize, $cdOffset, 0);
    file_put_contents($destPath, $data . $cd . $eocd);
}

// Temporäres Test-Storage verwenden (produktive Daten unberührt lassen)
$tmpStorage = sys_get_temp_dir() . '/bookly_test_' . bin2hex(random_bytes(4));
@mkdir($tmpStorage, 0750, true);

Bootstrap::init(dirname(__DIR__), false);
Bootstrap::$config['storage_path'] = $tmpStorage;
Bootstrap::$config['sqlite_path'] = $tmpStorage . '/test.sqlite';
@mkdir("{$tmpStorage}/books", 0750, true);
@mkdir("{$tmpStorage}/covers", 0750, true);
Database::reset();

// 1. Datenbank & Schema
$pdo = Database::pdo();
assertTrue(Database::getSetting('site_name') === 'Bookly – Privates Lesezimmer', 'SQLite-Schema & Standard-Einstellungen initialisiert');

$now = Bootstrap::now();
$pdo->prepare("INSERT INTO users (username, display_name, password_hash, role, status, can_upload, preferences_json, created_at) VALUES (?, ?, ?, 'admin', 'active', 1, '{}', ?)")
    ->execute(['alice', 'Alice', password_hash('secret123', PASSWORD_DEFAULT), $now]);
$aliceId = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO users (username, display_name, password_hash, role, status, can_upload, preferences_json, created_at) VALUES (?, ?, ?, 'reader', 'active', 1, '{}', ?)")
    ->execute(['bob', 'Bob', password_hash('secret123', PASSWORD_DEFAULT), $now]);
$bobId = (int)$pdo->lastInsertId();
assertTrue($aliceId > 0 && $bobId > 0, 'Test-Nutzer Alice & Bob angelegt');

// 2. HtmlSanitizer XSS-Schutz
$dirty = '<p onclick="alert(1)">Hallo <em>Welt</em><script>evil()</script><iframe src="https://evil.test"></iframe></p>';
$clean = HtmlSanitizer::sanitize($dirty);
assertTrue(!str_contains($clean, '<script') && !str_contains($clean, 'onclick') && !str_contains($clean, '<iframe'), 'HtmlSanitizer entfernt Script/Iframe/Event-Handler');
assertTrue(str_contains($clean, '<em>Welt</em>'), 'HtmlSanitizer bewahrt semantisches Buch-HTML');

// 3. ZipReader & Zip-Slip-Schutz
assertTrue(ZipReader::normalizePath('../../etc/passwd') === '', 'ZipReader blockiert Path Traversal (Zip-Slip)');

// 4. Markdown-Ingestion + Frontmatter + Kapitel-Split + Re-Upload + Highlight-Re-Anchoring
$mdText = "---\ntitle: Die stille Bibliothek\nauthor: Clara Lind\nlanguage: de\nseries: Lesezimmer-Chroniken\nseries_index: 1\ntags: [Essay, Literatur]\n---\n\n# Erstes Kapitel\n\nDies ist der erste Absatz mit einem wichtigen Satz über das langsame Lesen.\n\n* * *\n\n# Zweites Kapitel\n\nEin weiterer Absatz im zweiten Kapitel.\n";
$mdBook = BookIngestService::ingestMarkdownText($aliceId, $mdText);
assertTrue($mdBook['title'] === 'Die stille Bibliothek' && $mdBook['author'] === 'Clara Lind', 'Markdown Frontmatter korrekt ausgelesen');
assertTrue((int)$mdBook['chapter_count'] === 2, 'Markdown automatisch in 2 Kapitel geteilt');

// Highlight anlegen & Markdown aktualisieren (Text davor einfügen → Offset verschiebt sich)
$pdo->prepare("INSERT INTO highlights (uuid, user_id, book_id, chapter_index, start_offset, end_offset, quote_exact, quote_prefix, quote_suffix, color, note, created_at, updated_at) VALUES (?, ?, ?, 0, 50, 75, ?, ?, ?, 'sand', 'Schöner Gedanke', ?, ?)")
    ->execute([Bootstrap::uuid(), $aliceId, (int)$mdBook['id'], 'über das langsame Lesen', 'wichtigen Satz ', '.', $now, $now]);

$mdUpdated = "---\ntitle: Die stille Bibliothek\n---\n\n# Erstes Kapitel\n\nEin ganz neuer einleitender Absatz am Anfang des Kapitels.\n\nDies ist der erste Absatz mit einem wichtigen Satz über das langsame Lesen.\n\n# Zweites Kapitel\n\nZweiter Teil.\n";
$reRes = BookIngestService::reuploadMarkdown($mdBook, $mdUpdated, true);
assertTrue($reRes['reanchored_highlights'] === 1, 'Markdown Re-Upload verankert bestehende Markierung automatisch neu');

// 5. Multi-Kapitel-Markdown-ZIP
$zipPath = "{$tmpStorage}/sample-md.zip";
buildTestZip($zipPath, [
    'book.yaml' => "title: ZIP-Buch\nauthor: KI-Autor\n",
    '01-prolog.md' => "# Prolog\n\nHallo aus dem Prolog.",
    '02-hauptteil.md' => "# Hauptteil\n\nWeiter geht es hier.",
]);
$zipBook = BookIngestService::ingestFile($aliceId, $zipPath, 'sample-md.zip');
assertTrue($zipBook['format'] === 'mdzip' && $zipBook['title'] === 'ZIP-Buch' && (int)$zipBook['chapter_count'] === 2, 'Markdown-ZIP-Paket mit mehreren Kapiteln importiert');

// 6. Synthetisches EPUB mit XSS-Payload
$epubPath = "{$tmpStorage}/sample.epub";
buildTestZip($epubPath, [
    'mimetype' => 'application/epub+zip',
    'META-INF/container.xml' => '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/content.opf' => '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>EPUB-Testbuch</dc:title><dc:creator>Max Mustermann</dc:creator><dc:language>de</dc:language></metadata><manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>',
    'OEBPS/ch1.xhtml' => '<html><body><h1>Anfang</h1><p>Sauberer Buchtext.<script>alert(1)</script></p></body></html>',
]);
$epubBook = BookIngestService::ingestFile($aliceId, $epubPath, 'sample.epub');
$epubCh0 = file_get_contents("{$tmpStorage}/books/{$epubBook['uuid']}/chapters/0.html");
assertTrue($epubBook['title'] === 'EPUB-Testbuch' && $epubBook['author'] === 'Max Mustermann', 'EPUB-Metadaten korrekt extrahiert');
assertTrue(is_string($epubCh0) && str_contains($epubCh0, 'Sauberer Buchtext') && !str_contains($epubCh0, '<script'), 'EPUB-Kapitel extrahiert & XSS-bereinigt');

// 7. Berechtigungs-Isolation (Privates Buch von Alice darf Bob nicht sehen)
$bobUser = ['id' => $bobId, 'role' => 'reader'];
$aliceUser = ['id' => $aliceId, 'role' => 'admin'];
assertTrue(Auth::canAccessBook($aliceUser, $mdBook) === true, 'Eigentümer/Admin darf eigenes Buch öffnen');
assertTrue(Auth::canAccessBook($bobUser, $mdBook) === false, 'Anderer Nutzer darf privates Buch NICHT öffnen');

// 8. Auto-Cover SVG für alle 4 Presets
foreach (['classic', 'editorial', 'linen', 'minimal'] as $preset) {
    $svg = AutoCoverService::renderSvg(['title' => 'Testtitel', 'author' => 'Autor', 'cover_preset' => $preset]);
    assertTrue(str_starts_with($svg, '<svg') && str_contains($svg, 'Testtitel'), "Auto-Cover Preset '{$preset}' erzeugt gültiges SVG");
}

echo "\nErgebnis: {$passed} bestanden, {$failed} fehlgeschlagen.\n";
exit($failed > 0 ? 1 : 0);
