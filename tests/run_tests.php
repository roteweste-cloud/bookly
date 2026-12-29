<?php
declare(strict_types=1);

// Bookly – Automatisierte PHP-Testsuite (läuft direkt mit PHP 8.x ohne externe Pakete)
require_once dirname(__DIR__) . '/app/Bootstrap.php';

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Controllers\JournalController;
use Bookly\Services\AutoCoverService;
use Bookly\Services\BookIngestService;
use Bookly\Services\HtmlSanitizer;
use Bookly\Services\MarkdownParser;
use Bookly\Services\TasteProfileService;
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
$baseTmp = getenv('BOOKLY_TEST_TMP') ?: sys_get_temp_dir();
$tmpStorage = rtrim($baseTmp, '/\\') . '/bookly_test_' . bin2hex(random_bytes(4));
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

// 9. Kindle-artiges Fortschritts-Schema (max_chapter_index, max_char_offset, max_pdf_page, max_progress)
$cols = array_column($pdo->query('PRAGMA table_info(user_book_state)')->fetchAll(), 'name');
assertTrue(
    in_array('max_chapter_index', $cols, true)
        && in_array('max_char_offset', $cols, true)
        && in_array('max_pdf_page', $cols, true)
        && in_array('max_progress', $cols, true),
    'user_book_state enthält alle max_*-Spalten für den weitesten Lesestand'
);
$pdo->prepare(
    'INSERT INTO user_book_state (user_id, book_id, status, chapter_index, char_offset, pdf_page, progress, max_chapter_index, max_char_offset, max_pdf_page, max_progress, last_read_at, started_at, updated_at)
     VALUES (?, ?, ?, 1, 200, 1, 0.75, 1, 200, 1, 0.75, ?, ?, ?)'
)->execute([$aliceId, (int)$mdBook['id'], 'reading', $now, $now, $now]);
$stateRow = $pdo->query("SELECT * FROM user_book_state WHERE user_id = {$aliceId} AND book_id = " . (int)$mdBook['id'])->fetch();
assertTrue(
    (int)$stateRow['max_chapter_index'] === 1 && (int)$stateRow['max_char_offset'] === 200 && abs((float)$stateRow['max_progress'] - 0.75) < 0.001,
    'Weitester Lesestand wird korrekt in user_book_state gespeichert'
);

// 10. Schema v4: bookmarks, reading_sessions & user_book_state.reflection
assertTrue(in_array('reflection', $cols, true), 'user_book_state enthält Spalte reflection (Schema v4)');
$tables = array_column($pdo->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(), 'name');
assertTrue(in_array('bookmarks', $tables, true), 'Tabelle bookmarks existiert (Schema v4)');
assertTrue(in_array('reading_sessions', $tables, true), 'Tabelle reading_sessions existiert (Schema v4)');

$pdo->prepare('INSERT INTO bookmarks (user_id, book_id, chapter_index, char_offset, label, excerpt, created_at) VALUES (?, ?, 0, 120, ?, ?, ?)')
    ->execute([$aliceId, (int)$mdBook['id'], 'Seite 3', 'Auszug...', $now]);
$bmCount = (int)$pdo->query("SELECT COUNT(*) FROM bookmarks WHERE user_id = {$aliceId}")->fetchColumn();
assertTrue($bmCount === 1, 'Seiden-Lesezeichen werden in bookmarks gespeichert');

$pdo->prepare('INSERT INTO reading_sessions (user_id, book_id, date_key, duration_sec, words_read, wpm, started_at, ended_at) VALUES (?, ?, ?, 600, 2400, 240, ?, ?)')
    ->execute([$aliceId, (int)$mdBook['id'], date('Y-m-d'), $now, $now]);
$rsWpm = (int)$pdo->query("SELECT wpm FROM reading_sessions WHERE user_id = {$aliceId} LIMIT 1")->fetchColumn();
assertTrue($rsWpm === 240, 'Lese-Sitzungen & WPM werden in reading_sessions gespeichert');

$pdo->prepare('UPDATE user_book_state SET reflection = ? WHERE user_id = ? AND book_id = ?')
    ->execute(['Wunderbares Buch über das tiefe Lesen.', $aliceId, (int)$mdBook['id']]);
$refl = (string)$pdo->query("SELECT reflection FROM user_book_state WHERE user_id = {$aliceId} AND book_id = " . (int)$mdBook['id'])->fetchColumn();
assertTrue($refl === 'Wunderbares Buch über das tiefe Lesen.', 'Abschlussgedanke (reflection) wird in user_book_state gespeichert');

// 11. Schema v5: book_feedback, TasteProfileService (.md-Erzeugung) & Bibliotheks-Empfehlungen
assertTrue(in_array('book_feedback', $tables, true), 'Tabelle book_feedback existiert (Schema v5)');

$pdo->prepare(
    'INSERT INTO book_feedback (
        user_id, book_id, overall_rating, would_read_similar, pacing_pref,
        writing_style_rating, characters_rating, plot_rating, atmosphere_rating, ending_rating, emotional_impact,
        tone_tags_json, loved_elements_json, disliked_elements_json,
        favorite_moment, wish_for_next, general_notes, created_at, updated_at
     ) VALUES (?, ?, 5, 5, ?, 5, 5, 4, 5, 4, 5, ?, ?, ?, ?, ?, ?, ?, ?)'
)->execute([
    $aliceId,
    (int)$mdBook['id'],
    'just_right',
    json_encode(['Atmosphärisch', 'Tiefgründig'], JSON_UNESCAPED_UNICODE),
    json_encode(['Starke Dialoge', 'Komplexe Figuren'], JSON_UNESCAPED_UNICODE),
    json_encode(['Zu hektisch'], JSON_UNESCAPED_UNICODE),
    'Die stille Szene in der Bibliothek.',
    'Gerne noch mehr ruhige Charaktertiefe.',
    'Ein außergewöhnlich stimmungsvoller Roman.',
    $now,
    $now,
]);

// Zweites ähnliches Buch (ungelesen, gleicher Tag & Autor) für Bibliotheks-Empfehlungen anlegen
$mdSimilar = "---\ntitle: Der zweite Lesesaal\nauthor: Clara Lind\ntags: [Essay, Literatur]\n---\n\n# Auftakt\n\nEin weiteres atmosphärisches Kapitel über Bücher und Zeit.\n";
$simBook = BookIngestService::ingestMarkdownText($aliceId, $mdSimilar);

$aliceFull = ['id' => $aliceId, 'username' => 'alice', 'display_name' => 'Alice', 'role' => 'admin'];
$mdInfo = TasteProfileService::regenerateMarkdownForUser($aliceFull);
assertTrue(is_file($mdInfo['path']) && str_contains($mdInfo['markdown'], 'Atmosphärisch') && str_contains($mdInfo['markdown'], 'Ein außergewöhnlich stimmungsvoller Roman.'), 'TasteProfileService erzeugt & aktualisiert Benutzer-Geschmacks-Markdown (.md)');

$styleData = TasteProfileService::buildStyleData($aliceFull);
assertTrue(count($styleData['favorite_books']) >= 1 && (int)$styleData['favorite_books'][0]['id'] === (int)$mdBook['id'], 'Mein-Stil-Ranking ermittelt Lieblingsroman aus Feedback + Lesezeit');
assertTrue(count($styleData['library_recommendations']) >= 1 && (int)$styleData['library_recommendations'][0]['id'] === (int)$simBook['id'], 'Mein-Stil-Empfehlungen finden ähnliches ungelesenes Buch in der Bibliothek');

// 12. Ausblick-Funke (kommendes Kapitel)
$mdLong = "---\ntitle: Zukunftsroman\nauthor: Test\n---\n\n# Kapitel 1\n\nDies ist der Anfang des Buches mit genügend Text.\n\n# Kapitel 2\n\nAls der Nebel über den alten Hafen zog, hörte Mara zum ersten Mal das leise Läuten der versunkenen Glocke. Niemand im Dorf wollte ihr glauben, doch sie wusste genau, was unter dem Wasser wartete.\n";
$teaserBook = BookIngestService::ingestMarkdownText($aliceId, $mdLong);
// Nur ein aktiv gelesenes Buch, sonst wählt der Funke gelegentlich zufällig ein anderes
$pdo->prepare("UPDATE user_book_state SET status = 'finished', progress = 1 WHERE user_id = ?")->execute([$aliceId]);
$pdo->prepare(
    'INSERT INTO user_book_state (user_id, book_id, status, chapter_index, char_offset, progress, max_chapter_index, max_char_offset, max_progress, last_read_at, updated_at)
     VALUES (?, ?, ?, 0, 10, 0.2, 0, 10, 0.2, ?, ?)'
)->execute([$aliceId, (int)$teaserBook['id'], 'reading', '2099-01-01 00:00:00', $now]);
$teaser = JournalController::pickUpcomingChapterTeaser($aliceId);
assertTrue($teaser !== null && $teaser['kind'] === 'teaser' && (int)$teaser['chapter_index'] === 1 && (str_contains($teaser['quote_exact'], 'Nebel') || str_contains($teaser['quote_exact'], 'Dorf')), 'Ausblick-Funke zieht spoilerarmes Zitat aus dem kommenden Kapitel');

// 13. Kindle: Schema v6, ZipWriter, EpubBuilder, MailService
assertTrue(in_array('kindle_sends', array_column($pdo->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(), 'name'), true), 'Tabelle kindle_sends existiert (Schema v6)');

$zw = new \Bookly\Services\ZipWriter();
$zw->addFile('mimetype', 'application/epub+zip', false);
$zw->addFile('a/b.txt', str_repeat('Hallo Welt ', 200));
$zwPath = "{$tmpStorage}/zw.zip";
$zw->saveToFile($zwPath);
$zwRaw = (string)file_get_contents($zwPath);
assertTrue(substr($zwRaw, 0, 4) === "PK\x03\x04" && substr($zwRaw, 30, 8) === 'mimetype' && substr($zwRaw, 38, 20) === 'application/epub+zip', 'ZipWriter: mimetype zuerst & unkomprimiert');
$zr = new ZipReader($zwPath);
assertTrue($zr->get('a/b.txt') === str_repeat('Hallo Welt ', 200) && $zr->get('mimetype') === 'application/epub+zip', 'ZipWriter/ZipReader Roundtrip');

// Buch mit Bild (MD-ZIP) → Kindle-EPUB
$png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
$imgZip = "{$tmpStorage}/img-book.zip";
buildTestZip($imgZip, [
    'book.yaml' => "title: Kindle Test & Co\nauthor: Äöü Autor\nlanguage: de\n",
    '01-eins.md' => "# Eins\n\nAbsatz mit Umlauten äöüß & Sonderzeichen.\n\n![Bild](bild.png)\n\nZeile<br>Umbruch\n",
    '02-zwei.md' => "# Zwei\n\nZweites Kapitel.\n",
    'bild.png' => $png,
]);
$imgBook = BookIngestService::ingestFile($aliceId, $imgZip, 'img-book.zip');
$built = \Bookly\Services\EpubBuilder::build($imgBook);
$epubOut = "{$tmpStorage}/built.epub";
file_put_contents($epubOut, $built['bytes']);
assertTrue(str_starts_with($built['bytes'], "PK\x03\x04") && substr($built['bytes'], 30, 8) === 'mimetype' && substr($built['bytes'], 38, 20) === 'application/epub+zip', 'EpubBuilder: mimetype ist erster, unkomprimierter Eintrag');
$bz = new ZipReader($epubOut);
$xmlOk = true;
foreach ($bz->listFiles() as $f) {
    if (preg_match('/\.(xhtml|opf|ncx|xml)$/', $f)) {
        $d = new DOMDocument();
        libxml_use_internal_errors(true);
        if (!$d->loadXML((string)$bz->get($f))) { $xmlOk = false; echo "   XML defekt: {$f}\n"; }
        libxml_clear_errors();
    }
}
assertTrue($xmlOk, 'EpubBuilder: alle XHTML/OPF/NCX-Dateien sind wohlgeformtes XML');
$opf = (string)$bz->get('OEBPS/content.opf');
assertTrue(str_contains($opf, '<dc:title>Kindle Test &amp; Co</dc:title>') && str_contains($opf, 'Äöü Autor') && $bz->has('OEBPS/nav.xhtml') && $bz->has('OEBPS/toc.ncx'), 'EpubBuilder: OPF-Metadaten, nav.xhtml (EPUB3) und toc.ncx (EPUB2)');
$imgFiles = array_filter($bz->listFiles(), static fn($f) => str_starts_with($f, 'OEBPS/images/') && !str_starts_with($f, 'OEBPS/images/cover.'));
$ch1 = (string)$bz->get('OEBPS/chapters/ch1.xhtml');
assertTrue(count($imgFiles) === 1 && str_contains($ch1, 'src="../images/') && !str_contains($ch1, '/api/books/'), 'EpubBuilder: Bild eingebettet & API-Pfad umgeschrieben');
assertTrue(str_contains($ch1, 'Umlauten äöüß &amp; Sonderzeichen') && str_contains($ch1, '<br/>'), 'EpubBuilder: UTF-8 & selbstschließende Tags korrekt');
$reparsed = \Bookly\Services\EpubParser::parse($epubOut, 0);
assertTrue($reparsed['meta']['title'] === 'Kindle Test & Co' && count($reparsed['chapters']) >= 2, 'EpubBuilder: erzeugtes EPUB lässt sich mit EpubParser wieder lesen');

// MailService
assertTrue(\Bookly\Services\MailService::decrypt(\Bookly\Services\MailService::encrypt('geheim-ä-123')) === 'geheim-ä-123', 'MailService: AES-256-GCM-Passwort Roundtrip');
assertTrue(\Bookly\Services\MailService::isKindleAddress('Max_1234@kindle.com') && \Bookly\Services\MailService::isKindleAddress('x@free.kindle.com') && !\Bookly\Services\MailService::isKindleAddress('x@gmail.com') && !\Bookly\Services\MailService::isKindleAddress('x@evil-kindle.com'), 'MailService: nur Kindle-Domains erlaubt');
$mimeCfg = ['from_email' => 'bookly@example.org', 'from_name' => 'Bookly Lesezimmer ä'];
[$mh, $mb] = \Bookly\Services\MailService::buildMime($mimeCfg, 'x@kindle.com', 'Convert', 'Text', ['path' => $epubOut, 'name' => 'Buch äö.epub', 'mime' => 'application/epub+zip']);
assertTrue(str_contains($mh, 'multipart/mixed') && str_contains($mh, '=?UTF-8?B?') && str_contains($mb, 'Content-Disposition: attachment') && str_contains($mb, "filename*=UTF-8''Buch%20%C3%A4%C3%B6.epub"), 'MailService: MIME multipart mit UTF-8-Header & Anhang');
\Bookly\Services\MailService::saveSettings(['driver' => 'smtp', 'from_email' => 'bookly@example.org', 'smtp_host' => 'smtp.example.org', 'smtp_port' => 465, 'smtp_encryption' => 'ssl', 'smtp_user' => 'u', 'smtp_pass' => 'pw']);
$pub = \Bookly\Services\MailService::getPublicConfig();
assertTrue($pub['has_password'] === true && !array_key_exists('smtp_pass', $pub) && $pub['smtp_port'] === 465 && \Bookly\Services\MailService::isEnabled(), 'MailService: Einstellungen speichern, Passwort nie im Public-Config');

// 14. Schema v7: Upload-Anfragen, Lesekreise (Gruppen) & Kindle-Katalog
$v7Tables = array_column($pdo->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(), 'name');
assertTrue(
    in_array('reading_groups', $v7Tables, true)
        && in_array('reading_group_members', $v7Tables, true)
        && in_array('book_group_shares', $v7Tables, true),
    'Schema v7: Tabellen reading_groups, reading_group_members & book_group_shares existieren'
);
$userCols = array_column($pdo->query('PRAGMA table_info(users)')->fetchAll(), 'name');
$bookCols = array_column($pdo->query('PRAGMA table_info(books)')->fetchAll(), 'name');
assertTrue(
    in_array('upload_requested_at', $userCols, true)
        && in_array('external_asin', $bookCols, true)
        && in_array('external_url', $bookCols, true),
    'Schema v7: Spalten upload_requested_at, external_asin & external_url existieren'
);

// 15. Lesekreise: Zugriff über Gruppenzugehörigkeit
$pdo->prepare("INSERT INTO users (username, display_name, password_hash, role, status, can_upload, preferences_json, created_at) VALUES (?, ?, ?, 'reader', 'active', 0, '{}', ?)")
    ->execute(['carol', 'Carol', password_hash('secret123', PASSWORD_DEFAULT), $now]);
$carolId = (int)$pdo->lastInsertId();
$carolUser = ['id' => $carolId, 'role' => 'reader'];

$pdo->prepare('INSERT INTO reading_groups (name, description, created_by, created_at) VALUES (?, ?, ?, ?)')
    ->execute(['Familie', 'Enge Familie', $aliceId, $now]);
$famGroupId = (int)$pdo->lastInsertId();
$pdo->prepare('INSERT INTO reading_group_members (group_id, user_id, created_at) VALUES (?, ?, ?)')
    ->execute([$famGroupId, $bobId, $now]);

$pdo->prepare("UPDATE books SET visibility = 'selected' WHERE id = ?")->execute([(int)$mdBook['id']]);
$pdo->prepare('INSERT INTO book_group_shares (book_id, group_id, created_at) VALUES (?, ?, ?)')
    ->execute([(int)$mdBook['id'], $famGroupId, $now]);
$mdBookSelected = $pdo->query('SELECT * FROM books WHERE id = ' . (int)$mdBook['id'])->fetch();
assertTrue(Auth::canAccessBook($bobUser, $mdBookSelected) === true, 'Lesekreis: Gruppenmitglied (Bob) darf freigegebenes Buch lesen');
assertTrue(Auth::canAccessBook($carolUser, $mdBookSelected) === false, 'Lesekreis: Nicht-Mitglied (Carol) darf Gruppenbuch NICHT lesen');

// 16. Kindle-Katalog-Eintrag & ASIN-Extraktion
assertTrue(BookIngestService::extractAsin('https://www.amazon.de/dp/B08XYZ1234/ref=sr_1_1') === 'B08XYZ1234', 'Kindle: ASIN wird aus Amazon-URL extrahiert');
$kindleBook = BookIngestService::createKindleCatalogBook($aliceId, [
    'title' => 'Der Schatten des Windes',
    'author' => 'Carlos Ruiz Zafón',
    'external_asin' => 'https://www.amazon.de/dp/B004L9LH8S',
    'tags' => ['Fiction / Mystery & Detective', 'Historical'],
    'visibility' => 'all',
]);
assertTrue(
    $kindleBook['format'] === 'kindle'
        && $kindleBook['external_asin'] === 'B004L9LH8S'
        && str_contains((string)$kindleBook['external_url'], 'lesen.amazon.de/?asin=B004L9LH8S'),
    'Kindle-Katalog-Buch erzeugt mit ASIN, automatischem Cloud-Reader-Link & Sichtbarkeit'
);
$kindleTags = json_decode((string)$kindleBook['tags_json'], true);
assertTrue(in_array('Krimi', $kindleTags, true) && in_array('Historisch', $kindleTags, true), 'Kindle-Katalog-Buch normalisiert englische Genres automatisch auf Deutsch');

// 17. EPUB-DRM-Erkennung
$drmXml = '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></enc:EncryptedData></encryption>';
$fontObfXml = '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></enc:EncryptedData></encryption>';
assertTrue(\Bookly\Services\EpubParser::hasDrmEncryption($drmXml) === true, 'EpubParser erkennt DRM-Verschlüsselung in encryption.xml');
assertTrue(\Bookly\Services\EpubParser::hasDrmEncryption($fontObfXml) === false, 'EpubParser erlaubt reine IDPF-Font-Obfuskation');

// 18. KindleClippingsParser (Deutsch & Englisch + Notiz-Zuordnung)
$clippingsSample = "\xEF\xBB\xBFDer Name der Rose (Eco, Umberto)\r\n- Ihre Markierung auf Seite 42 | Position 510-515 | Hinzugefügt am Montag, 1. Januar 2026 10:00:00\r\n\r\nBücher sind nicht dazu da, dass man ihnen glaubt, sondern dass man sie einer Prüfung unterzieht.\r\n==========\r\nDer Name der Rose (Eco, Umberto)\r\n- Ihre Notiz auf Seite 42 | Position 515 | Hinzugefügt am Montag, 1. Januar 2026 10:01:00\r\n\r\nGroßartiger Leitgedanke!\r\n==========\r\nDune (Frank Herbert)\r\n- Your Highlight on Location 100-104 | Added on Tuesday, January 2, 2026 11:00:00 AM\r\n\r\nI must not fear. Fear is the mind-killer.\r\n==========\r\nDune (Frank Herbert)\r\n- Your Bookmark on Location 120 | Added on Tuesday, January 2, 2026 11:05:00 AM\r\n\r\n\r\n==========\r\n";
$parsedClips = \Bookly\Services\KindleClippingsParser::parse($clippingsSample);
assertTrue(
    count($parsedClips) === 2
        && $parsedClips[0]['author'] === 'Umberto Eco'
        && count($parsedClips[0]['highlights']) === 1
        && $parsedClips[0]['highlights'][0]['note'] === 'Großartiger Leitgedanke!'
        && count($parsedClips[1]['highlights']) === 1,
    'KindleClippingsParser parst DE/EN Clippings, verknüpft Notizen & ignoriert Lesezeichen'
);

// 19. TagService: Normalisierung, Rauschfilter & Keyword-Vorschläge
$normTags = \Bookly\Services\TagService::normalizeTags(['Fiction / Mystery & Detective / General', 'Science Fiction', 'Krimis', 'Books', 'BISAC123456']);
assertTrue(
    in_array('Krimi', $normTags, true)
        && in_array('Sci-Fi', $normTags, true)
        && !in_array('General', $normTags, true)
        && !in_array('Books', $normTags, true),
    'TagService normalisiert englische/doppelte Genres & filtert Rausch-Tags'
);
$suggested = \Bookly\Services\TagService::suggestTagsForBook([
    'title' => 'Mord am Nordstrand',
    'description' => 'Kommissar Lindner ermittelt im rätselhaften Fall einer Leiche im Nebel.',
    'tags_json' => '[]',
]);
assertTrue(in_array('Krimi', $suggested, true), 'TagService schlägt passende Kategorie anhand von Titel & Beschreibung vor');

// 20. EPUB-3-Cover-Fix, System-Tags (Amazon & KI-generiert) & E-Book-Nachrüstung für Amazon-Bücher
assertTrue(in_array('Amazon', $kindleTags, true), 'Kindle-Katalog-Buch erhält automatisch das Tag Amazon');

$aiBook = BookIngestService::ingestMarkdownText($aliceId, "---\ntitle: Mein KI-Roman\nauthor: Patrick Jung\n---\n\n# Kapitel 1\n\nEin Satz über die Zukunft.\n");
$aiTags = json_decode((string)$aiBook['tags_json'], true);
assertTrue(in_array('KI-generiert', $aiTags, true), 'Buch von Autor Patrick Jung erhält automatisch das Tag KI-generiert');

// Cover an aiBook anhängen und EPUB-3-Konformität inkl. cover.xhtml CSS-Pfad prüfen
$coverRel = \Bookly\Services\ImageService::saveCoverBytes((string)$aiBook['uuid'], $png);
$pdo->prepare("UPDATE books SET cover_type = 'file', cover_path = ? WHERE id = ?")->execute([$coverRel, (int)$aiBook['id']]);
$aiBookWithCover = $pdo->query('SELECT * FROM books WHERE id = ' . (int)$aiBook['id'])->fetch();
$builtCov = \Bookly\Services\EpubBuilder::build($aiBookWithCover);
$covEpubPath = "{$tmpStorage}/cov.epub";
file_put_contents($covEpubPath, $builtCov['bytes']);
$cz = new ZipReader($covEpubPath);
$covXhtml = (string)$cz->get('OEBPS/cover.xhtml');
$covOpf = (string)$cz->get('OEBPS/content.opf');
$covNav = (string)$cz->get('OEBPS/nav.xhtml');
assertTrue(
    str_contains($covXhtml, 'href="styles/kindle.css"')
        && !str_contains($covOpf, 'opf:role=')
        && str_contains($covOpf, 'property="role"')
        && str_contains($covNav, '<!DOCTYPE html>')
        && str_contains($covNav, 'epub:type="landmarks"'),
    'EpubBuilder: cover.xhtml nutzt styles/kindle.css & EPUB-3-OPF/NAV sind standardkonform'
);

// Amazon-Produkt-URL Normalisierung auf Kindle Cloud Reader (volles Buch)
assertTrue(
    BookIngestService::normalizeKindleUrl('https://www.amazon.de/dp/B08XYZ1234/ref=sr_1_1') === 'https://lesen.amazon.de/?asin=B08XYZ1234',
    'Amazon-Produkt-URL wird automatisch auf lesen.amazon.de/?asin=... normalisiert'
);
assertTrue(
    \Bookly\Controllers\KindleController::cleanAmazonTitle('Bullshit Jobs (German Edition)') === 'Bullshit Jobs'
        && \Bookly\Controllers\KindleController::cleanAmazonAuthors(['Droste, Julian:Gaschler, Christian:']) === 'Julian Droste, Christian Gaschler',
    'KindleController bereinigt Amazon-Titel & Nachname-Vorname-Autoren sauber'
);
$sampleHtml = '<ul><li id="library-item-option-B0F6N3P4T5"><div id="title-B0F6N3P4T5"><p>Testbuch</p></div><div id="author-B0F6N3P4T5"><p>Andrick, Michael</p></div><img src="https://m.media-amazon.com/images/I/x.jpg"/></li></ul>';
$parsedHtml = \Bookly\Controllers\KindleController::parseKindleLibraryHtml($sampleHtml);
assertTrue(count($parsedHtml) === 1 && $parsedHtml[0]['asin'] === 'B0F6N3P4T5' && $parsedHtml[0]['is_sample'] === false, 'KindleController parst gespeicherte lesen.amazon.de HTML-Seite');

// Nachträgliches Hochladen einer E-Book-Datei zu einem bestehenden Amazon-Kindle-Buch
$pdo->prepare("INSERT INTO highlights (uuid, user_id, book_id, chapter_index, start_offset, end_offset, quote_exact, quote_prefix, quote_suffix, color, note, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0, ?, '', 'Kindle', 'sand', 'Lieblingssatz', ?, ?)")
    ->execute([Bootstrap::uuid(), $aliceId, (int)$kindleBook['id'], 'Sauberer Buchtext.', $now, $now]);
$attachRes = BookIngestService::attachFileToBook($kindleBook, $epubPath, 'der-schatten-des-windes.epub');
$upgradedKindle = $pdo->query('SELECT * FROM books WHERE id = ' . (int)$kindleBook['id'])->fetch();
assertTrue(
    $attachRes['format'] === 'epub'
        && $upgradedKindle['format'] === 'epub'
        && $upgradedKindle['external_asin'] === 'B004L9LH8S'
        && str_contains((string)$upgradedKindle['external_url'], 'lesen.amazon.de/?asin=B004L9LH8S')
        && (int)$upgradedKindle['chapter_count'] >= 1
        && $attachRes['reanchored_highlights'] === 1,
    'attachFileToBook rüstet Amazon-Buch mit EPUB auf, erhält ASIN/URL/Metadaten & verankert Kindle-Markierungen'
);

// Klangwelten-Integrität: Alle in ambient.js referenzierten MP3s existieren, sind gültig & in CREDITS.txt dokumentiert
$ambientJs = (string)file_get_contents(dirname(__DIR__) . '/assets/js/ambient.js');
$creditsTxt = (string)file_get_contents(dirname(__DIR__) . '/assets/audio/CREDITS.txt');
preg_match_all("#file:\s*'(/assets/audio/[a-z0-9\-]+\.mp3)'#", $ambientJs, $audioMatches);
$audioFiles = array_values(array_unique($audioMatches[1] ?? []));
$allAudioValid = count($audioFiles) >= 15;
$allCredited = true;
foreach ($audioFiles as $relPath) {
    $absPath = dirname(__DIR__) . $relPath;
    $baseName = basename($relPath);
    if (!is_file($absPath) || filesize($absPath) < 50000) {
        $allAudioValid = false;
        break;
    }
    $head = (string)file_get_contents($absPath, false, null, 0, 4);
    $isId3 = str_starts_with($head, 'ID3');
    $isMpegSync = strlen($head) >= 2 && ord($head[0]) === 0xFF && (ord($head[1]) & 0xE0) === 0xE0;
    if (!$isId3 && !$isMpegSync) {
        $allAudioValid = false;
        break;
    }
    if (!str_contains($creditsTxt, $baseName)) {
        $allCredited = false;
    }
}
assertTrue($allAudioValid, 'Alle ' . count($audioFiles) . ' Klangwelten-MP3s aus ambient.js existieren und besitzen gültige MP3-Header');
assertTrue($allCredited, 'Alle Klangwelten-MP3s sind in assets/audio/CREDITS.txt dokumentiert');

// 21. Schema v9 & Hörbuchfunktion (AudiobookService, SrtAlignmentService, Dauer-Parser, Kapitel-Matching, Listen-Sessions)
$v9Tables = array_column($pdo->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(), 'name');
$v9BookCols = array_column($pdo->query('PRAGMA table_info(books)')->fetchAll(), 'name');
$v9StateCols = array_column($pdo->query('PRAGMA table_info(user_book_state)')->fetchAll(), 'name');
$v9SessCols = array_column($pdo->query('PRAGMA table_info(reading_sessions)')->fetchAll(), 'name');
assertTrue(
    in_array('audiobook_tracks', $v9Tables, true)
        && in_array('has_audiobook', $v9BookCols, true)
        && in_array('audio_total_duration_sec', $v9BookCols, true)
        && in_array('audio_time_sec', $v9StateCols, true)
        && in_array('last_mode', $v9StateCols, true)
        && in_array('mode', $v9SessCols, true),
    'Schema v9: Tabelle audiobook_tracks & alle neuen Hörbuch-Spalten existieren'
);

// SRT- & VTT-Parsing + monotones Satz-Alignment
$sampleSrt = "\xEF\xBB\xBF1\r\n00:00:00,400 --> 00:00:03,200\r\nErstes Kapitel\r\n\r\n2\r\n00:00:03,500 --> 00:00:09,800\r\nDies ist der erste Absatz mit einem wichtigen Satz über das langsame Lesen.\r\n";
$parsedCues = \Bookly\Services\SrtAlignmentService::parseSubtitles($sampleSrt);
assertTrue(count($parsedCues) === 2 && $parsedCues[0]['s'] === 400 && $parsedCues[1]['e'] === 9800, 'SrtAlignmentService parst UTF-8-BOM SRT-Zeitcodes korrekt');

$alignedRes = \Bookly\Services\SrtAlignmentService::alignCuesToPlainText(
    $parsedCues,
    'Erstes Kapitel Dies ist der erste Absatz mit einem wichtigen Satz über das langsame Lesen.'
);
assertTrue(
    $alignedRes['mode'] === 'srt'
        && $alignedRes['cue_count'] === 2
        && $alignedRes['match_ratio'] === 1.0
        && $alignedRes['cues'][0]['cs'] === 0
        && $alignedRes['cues'][1]['cs'] > $alignedRes['cues'][0]['cs'],
    'SrtAlignmentService richtet Sätze exakt und streng monoton am Kapiteltext aus'
);

// Smart Chapter Auto-Matching (Cover & Titelseite auf 0/1 überspringen, ':' vs '–' tolerieren)
$mockChapters = [
    ['index' => 0, 'title' => 'Kapitel 1', 'char_count' => 0],
    ['index' => 1, 'title' => 'Titelseite', 'char_count' => 950],
    ['index' => 2, 'title' => 'Kapitel 1 – Die dritte Werkzeugklasse', 'char_count' => 17711],
    ['index' => 3, 'title' => 'Kapitel 12 – Die Werkstatt skaliert: Spezialisten-Teams', 'char_count' => 23458],
];
$matchedMap = \Bookly\Services\AudiobookService::matchFilenamesToChapters([
    '01 Kapitel 1 – Die dritte Werkzeugklasse.m4a',
    '12 Kapitel 12 – Die Werkstatt skaliert – Spezialisten-Teams.m4a',
], $mockChapters);
assertTrue(
    ($matchedMap['01 Kapitel 1 – Die dritte Werkzeugklasse.m4a'] ?? -1) === 2
        && ($matchedMap['12 Kapitel 12 – Die Werkstatt skaliert – Spezialisten-Teams.m4a'] ?? -1) === 3,
    'AudiobookService::matchFilenamesToChapters überspringt Frontmatter & matcht Kapitel trotz Doppelpunkt/Gedankenstrich'
);

// Synthetische WAV-Datei (exakt 2,00 Sekunden PCM 8000 Hz Mono 8-bit) für Upload + Dauer-Probe + SRT-Attach + Reassign + Delete
$wavData = str_repeat("\x80", 16000);
$wavBytes = 'RIFF' . pack('V', 36 + strlen($wavData)) . 'WAVE'
    . 'fmt ' . pack('VvvVVvv', 16, 1, 1, 8000, 8000, 1, 8)
    . 'data' . pack('V', strlen($wavData)) . $wavData;
$wavPath = "{$tmpStorage}/kap01.wav";
file_put_contents($wavPath, $wavBytes);
assertTrue(abs(\Bookly\Services\AudiobookService::probeDurationSec($wavPath, 'wav') - 2.0) < 0.05, 'AudiobookService ermittelt WAV-Dauer in reinem PHP');

// Synthetische M4A-Datei (ftyp + moov/mvhd v0 mit 120,50s Dauer)
$mvhdPayload = pack('CCCC', 0, 0, 0, 0) . pack('NNNNN', 0, 0, 1000, 120500, 0) . str_repeat("\x00", 76);
$mvhdAtom = pack('Na4', 8 + strlen($mvhdPayload), 'mvhd') . $mvhdPayload;
$moovAtom = pack('Na4', 8 + strlen($mvhdAtom), 'moov') . $mvhdAtom;
$ftypAtom = pack('Na4a4Na4', 20, 'ftyp', 'M4A ', 0, 'M4A ');
$mdatAtom = pack('Na4', 128, 'mdat') . str_repeat("\x00", 120);
$m4aPath = "{$tmpStorage}/kap01.m4a";
file_put_contents($m4aPath, $ftypAtom . $mdatAtom . $moovAtom);
assertTrue(abs(\Bookly\Services\AudiobookService::probeDurationSec($m4aPath, 'm4a') - 120.5) < 0.05, 'AudiobookService ermittelt M4A-Dauer (moov nach mdat) in reinem PHP');

$abBookFresh = $pdo->query('SELECT * FROM books WHERE id = ' . (int)$mdBook['id'])->fetch();
$upTrack = \Bookly\Services\AudiobookService::upsertTrack($abBookFresh, 0, $m4aPath, '01 Erstes Kapitel.m4a', $sampleSrt);
$abBookAfter = $pdo->query('SELECT * FROM books WHERE id = ' . (int)$mdBook['id'])->fetch();
assertTrue(
    (int)$abBookAfter['has_audiobook'] === 1
        && (int)$abBookAfter['audio_track_count'] === 1
        && abs((float)$abBookAfter['audio_total_duration_sec'] - 120.5) < 0.1
        && $upTrack['sync_mode'] === 'srt'
        && (int)$upTrack['cue_count'] === 2,
    'AudiobookService::upsertTrack speichert M4A + SRT, richtet Sätze aus & aktualisiert Buch-Summary'
);

// Track auf Kapitel 1 umhängen und wieder löschen
$reassigned = \Bookly\Services\AudiobookService::reassignTrackChapter($abBookAfter, (int)$upTrack['id'], 1);
assertTrue((int)$reassigned['chapter_index'] === 1, 'AudiobookService::reassignTrackChapter verschiebt Track sauber auf Zielkapitel');

\Bookly\Services\AudiobookService::deleteAllTracks($abBookAfter);
$abBookCleared = $pdo->query('SELECT * FROM books WHERE id = ' . (int)$mdBook['id'])->fetch();
assertTrue((int)$abBookCleared['has_audiobook'] === 0 && (int)$abBookCleared['audio_track_count'] === 0, 'AudiobookService::deleteAllTracks räumt Tracks & Buch-Summary sauber auf');

// Hörbuch-Sitzung (mode = 'listen') verfälscht persönliches Lese-WPM nicht
$pdo->prepare("INSERT INTO reading_sessions (user_id, book_id, date_key, duration_sec, words_read, wpm, mode, started_at, ended_at) VALUES (?, ?, ?, 900, 2250, 0, 'listen', ?, ?)")
    ->execute([$aliceId, (int)$mdBook['id'], date('Y-m-d'), $now, $now]);
$listenCnt = (int)$pdo->query("SELECT COUNT(*) FROM reading_sessions WHERE user_id = {$aliceId} AND mode = 'listen'")->fetchColumn();
assertTrue($listenCnt === 1, 'Hörbuch-Sitzungen werden mit mode=listen separat in reading_sessions erfasst');

echo "\nErgebnis: {$passed} bestanden, {$failed} fehlgeschlagen.\n";
exit($failed > 0 ? 1 : 0);
