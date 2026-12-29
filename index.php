<?php
declare(strict_types=1);

require_once __DIR__ . '/app/Bootstrap.php';

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Controllers\AdminController;
use Bookly\Controllers\AudiobookController;
use Bookly\Controllers\AuthController;
use Bookly\Controllers\BookController;
use Bookly\Controllers\FeedbackController;
use Bookly\Controllers\JournalController;
use Bookly\Controllers\KindleController;
use Bookly\Controllers\MetadataController;
use Bookly\Controllers\ReaderController;

Bootstrap::init(__DIR__, true);

$method = Http::method();
$path = Http::path();

// API-Routen
if (str_starts_with($path, '/api/')) {
    try {
        // CSRF für alle schreibenden API-Aufrufe prüfen (außer Setup wenn noch keine Session)
        $csrfExempt = ($path === '/api/auth/setup' && !Auth::hasAnyUsers());
        if (!$csrfExempt) {
            Auth::verifyCsrf();
        }

        // --- Auth & Setup ---
        if ($path === '/api/auth/status' && $method === 'GET') {
            AuthController::status();
        }
        if ($path === '/api/auth/setup' && $method === 'POST') {
            AuthController::setup();
        }
        if ($path === '/api/auth/login' && $method === 'POST') {
            AuthController::login();
        }
        if ($path === '/api/auth/logout' && $method === 'POST') {
            AuthController::logout();
        }
        if ($path === '/api/auth/invite/accept' && $method === 'POST') {
            AuthController::acceptInvite();
        }
        if (preg_match('#^/api/auth/invite/([a-f0-9]{16,128})$#', $path, $m) && $method === 'GET') {
            AuthController::checkInvite($m[1]);
        }
        if ($path === '/api/auth/register' && $method === 'POST') {
            AuthController::register();
        }
        if ($path === '/api/auth/request-access' && $method === 'POST') {
            AuthController::requestAccess();
        }
        if ($path === '/api/user/request-upload' && $method === 'POST') {
            AuthController::requestUploadPermission();
        }
        if ($path === '/api/user/preferences' && ($method === 'PUT' || $method === 'POST')) {
            AuthController::updatePreferences();
        }
        if ($path === '/api/user/password' && $method === 'POST') {
            AuthController::changePassword();
        }
        if ($path === '/api/users/share-targets' && $method === 'GET') {
            AdminController::listShareTargets();
        }

        // --- Admin ---
        if ($path === '/api/admin/overview' && $method === 'GET') {
            AdminController::overview();
        }
        if ($path === '/api/admin/settings' && ($method === 'PUT' || $method === 'POST')) {
            AdminController::updateSettings();
        }
        if ($path === '/api/admin/users' && $method === 'POST') {
            AdminController::createUser();
        }
        if (preg_match('#^/api/admin/users/(\d+)$#', $path, $m) && ($method === 'PATCH' || $method === 'PUT')) {
            AdminController::updateUser((int)$m[1]);
        }
        if (preg_match('#^/api/admin/users/(\d+)$#', $path, $m) && $method === 'DELETE') {
            AdminController::deleteUser((int)$m[1]);
        }
        if ($path === '/api/admin/invitations' && $method === 'POST') {
            AdminController::createInvitation();
        }
        if (preg_match('#^/api/admin/invitations/(\d+)$#', $path, $m) && $method === 'DELETE') {
            AdminController::deleteInvitation((int)$m[1]);
        }
        if ($path === '/api/admin/groups' && $method === 'POST') {
            AdminController::createGroup();
        }
        if (preg_match('#^/api/admin/groups/(\d+)$#', $path, $m) && ($method === 'PUT' || $method === 'PATCH')) {
            AdminController::updateGroup((int)$m[1]);
        }
        if (preg_match('#^/api/admin/groups/(\d+)$#', $path, $m) && $method === 'DELETE') {
            AdminController::deleteGroup((int)$m[1]);
        }
        if ($path === '/api/admin/tags/rename' && $method === 'POST') {
            BookController::renameTag();
        }

        if ($path === '/api/admin/mail' && ($method === 'PUT' || $method === 'POST')) {
            AdminController::updateMailSettings();
        }
        if ($path === '/api/admin/mail/test' && $method === 'POST') {
            AdminController::testMail();
        }

        // --- Kindle ---
        if ($path === '/api/kindle/config' && $method === 'GET') {
            KindleController::config();
        }
        if ($path === '/api/kindle/devices' && ($method === 'PUT' || $method === 'POST')) {
            KindleController::saveDevices();
        }
        if ($path === '/api/kindle/clippings/preview' && $method === 'POST') {
            KindleController::previewClippings();
        }
        if ($path === '/api/kindle/clippings/import' && $method === 'POST') {
            KindleController::importClippings();
        }
        if ($path === '/api/kindle/library/preview' && $method === 'POST') {
            KindleController::previewLibrarySync();
        }
        if ($path === '/api/kindle/library/import' && $method === 'POST') {
            KindleController::importLibrarySync();
        }
        if (preg_match('#^/api/books/(\d+)/export/epub$#', $path, $m) && $method === 'GET') {
            KindleController::exportEpub((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/kindle/send$#', $path, $m) && $method === 'POST') {
            KindleController::sendBook((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/kindle/history$#', $path, $m) && $method === 'GET') {
            KindleController::history((int)$m[1]);
        }

        // --- Bücher & Bibliothek ---
        if ($path === '/api/books' && $method === 'GET') {
            BookController::index();
        }
        if ($path === '/api/books/upload' && $method === 'POST') {
            BookController::upload();
        }
        if ($path === '/api/books/paste' && $method === 'POST') {
            BookController::createFromMarkdown();
        }
        if ($path === '/api/books/kindle' && $method === 'POST') {
            BookController::createKindle();
        }
        if ($path === '/api/tags' && $method === 'GET') {
            BookController::listTags();
        }
        if ($path === '/api/books/auto-categorize' && $method === 'POST') {
            BookController::autoCategorize();
        }
        if (preg_match('#^/api/books/(\d+)$#', $path, $m)) {
            $bookId = (int)$m[1];
            if ($method === 'GET') {
                BookController::show($bookId);
            }
            if ($method === 'PUT' || $method === 'PATCH') {
                BookController::update($bookId);
            }
            if ($method === 'DELETE') {
                BookController::delete($bookId);
            }
        }
        if (preg_match('#^/api/books/(\d+)/reupload$#', $path, $m) && $method === 'POST') {
            BookController::reupload((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/attach-file$#', $path, $m) && $method === 'POST') {
            BookController::attachFile((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/cover$#', $path, $m)) {
            $bookId = (int)$m[1];
            if ($method === 'GET') {
                BookController::serveCover($bookId);
            }
            if ($method === 'POST') {
                BookController::updateCover($bookId);
            }
        }
        if (preg_match('#^/api/books/(\d+)/shares$#', $path, $m)) {
            $bookId = (int)$m[1];
            if ($method === 'GET') {
                BookController::getShares($bookId);
            }
            if ($method === 'PUT' || $method === 'POST') {
                BookController::updateShares($bookId);
            }
        }
        if (preg_match('#^/api/books/(\d+)/share-link$#', $path, $m)) {
            $bookId = (int)$m[1];
            if ($method === 'POST') {
                BookController::createShareLink($bookId);
            }
            if ($method === 'DELETE') {
                BookController::deleteShareLink($bookId);
            }
        }
        if (preg_match('#^/api/books/(\d+)/state$#', $path, $m) && ($method === 'PUT' || $method === 'POST')) {
            BookController::updateState((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/file$#', $path, $m) && $method === 'GET') {
            BookController::serveOriginalFile((int)$m[1]);
        }

        // --- Hörbuch (Kapitel-Audio, SRT-Sync & Streaming) ---
        if (preg_match('#^/api/books/(\d+)/audiobook$#', $path, $m)) {
            $bookId = (int)$m[1];
            if ($method === 'GET') {
                AudiobookController::show($bookId);
            }
            if ($method === 'DELETE') {
                AudiobookController::deleteAll($bookId);
            }
        }
        if (preg_match('#^/api/books/(\d+)/audiobook/tracks$#', $path, $m) && $method === 'POST') {
            AudiobookController::uploadTrack((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/audiobook/tracks/(\d+)/srt$#', $path, $m) && $method === 'POST') {
            AudiobookController::uploadSrt((int)$m[1], (int)$m[2]);
        }
        if (preg_match('#^/api/books/(\d+)/audiobook/tracks/(\d+)$#', $path, $m)) {
            $bookId = (int)$m[1];
            $trackId = (int)$m[2];
            if ($method === 'PATCH' || $method === 'PUT') {
                AudiobookController::updateTrack($bookId, $trackId);
            }
            if ($method === 'DELETE') {
                AudiobookController::deleteTrack($bookId, $trackId);
            }
        }
        if (preg_match('#^/api/books/(\d+)/audio/(\d+)$#', $path, $m) && $method === 'GET') {
            AudiobookController::streamAudio((int)$m[1], (int)$m[2]);
        }
        if (preg_match('#^/api/books/(\d+)/audio/(\d+)/sync$#', $path, $m) && $method === 'GET') {
            AudiobookController::syncData((int)$m[1], (int)$m[2]);
        }

        // --- Reader, Kapitel, Assets, Markierungen, Suche & Export ---
        if (preg_match('#^/api/books/(\d+)/manifest$#', $path, $m) && $method === 'GET') {
            ReaderController::manifest((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/chapters/(\d+)$#', $path, $m) && $method === 'GET') {
            ReaderController::chapter((int)$m[1], (int)$m[2]);
        }
        if (preg_match('#^/api/books/(\d+)/asset/(.+)$#', $path, $m) && $method === 'GET') {
            ReaderController::asset((int)$m[1], $m[2]);
        }
        if (preg_match('#^/api/books/(\d+)/progress$#', $path, $m) && ($method === 'PUT' || $method === 'POST')) {
            ReaderController::saveProgress((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/highlights$#', $path, $m)) {
            $bookId = (int)$m[1];
            if ($method === 'GET') {
                ReaderController::listHighlights($bookId);
            }
            if ($method === 'POST') {
                ReaderController::createHighlight($bookId);
            }
        }
        if (preg_match('#^/api/highlights/(\d+)$#', $path, $m)) {
            $hlId = (int)$m[1];
            if ($method === 'PUT' || $method === 'PATCH') {
                ReaderController::updateHighlight($hlId);
            }
            if ($method === 'DELETE') {
                ReaderController::deleteHighlight($hlId);
            }
        }
        if (preg_match('#^/api/books/(\d+)/highlights/export$#', $path, $m) && $method === 'GET') {
            ReaderController::exportHighlights($bookId = (int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/search$#', $path, $m) && $method === 'GET') {
            ReaderController::search((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/bookmarks$#', $path, $m)) {
            $bookId = (int)$m[1];
            if ($method === 'GET') {
                ReaderController::listBookmarks($bookId);
            }
            if ($method === 'POST') {
                ReaderController::createBookmark($bookId);
            }
        }
        if (preg_match('#^/api/bookmarks/(\d+)$#', $path, $m) && $method === 'DELETE') {
            ReaderController::deleteBookmark((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/sessions$#', $path, $m) && $method === 'POST') {
            ReaderController::recordSession((int)$m[1]);
        }
        if (preg_match('#^/api/books/(\d+)/reflection$#', $path, $m) && ($method === 'PUT' || $method === 'POST')) {
            ReaderController::saveReflection((int)$m[1]);
        }
        if ($path === '/api/lookup' && $method === 'GET') {
            ReaderController::lookupWord();
        }
        if ($path === '/api/journal' && $method === 'GET') {
            JournalController::overview();
        }
        if ($path === '/api/highlights/all' && $method === 'GET') {
            JournalController::allHighlights();
        }
        if ($path === '/api/spark' && $method === 'GET') {
            JournalController::spark();
        }
        if (preg_match('#^/api/books/(\d+)/feedback$#', $path, $m)) {
            $bookId = (int)$m[1];
            if ($method === 'GET') {
                FeedbackController::show($bookId);
            }
            if ($method === 'PUT' || $method === 'POST') {
                FeedbackController::save($bookId);
            }
        }
        if ($path === '/api/profile/style' && $method === 'GET') {
            FeedbackController::styleOverview();
        }
        if ($path === '/api/profile/discover' && $method === 'GET') {
            FeedbackController::discoverExternal();
        }
        if ($path === '/api/profile/taste-markdown' && $method === 'GET') {
            FeedbackController::tasteMarkdown();
        }

        // --- Öffentliche Freigabe-Links (ohne Anmeldung lesbar) ---
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/manifest$#i', $path, $m) && $method === 'GET') {
            ReaderController::sharedManifest($m[1]);
        }
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/chapters/(\d+)$#i', $path, $m) && $method === 'GET') {
            ReaderController::sharedChapter($m[1], (int)$m[2]);
        }
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/asset/(.+)$#i', $path, $m) && $method === 'GET') {
            ReaderController::sharedAsset($m[1], $m[2]);
        }
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/cover$#i', $path, $m) && $method === 'GET') {
            BookController::serveSharedCover($m[1]);
        }
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/file$#i', $path, $m) && $method === 'GET') {
            BookController::serveSharedFile($m[1]);
        }
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/search$#i', $path, $m) && $method === 'GET') {
            ReaderController::sharedSearch($m[1]);
        }
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/audiobook$#i', $path, $m) && $method === 'GET') {
            AudiobookController::sharedShow($m[1]);
        }
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/audio/(\d+)$#i', $path, $m) && $method === 'GET') {
            AudiobookController::sharedStreamAudio($m[1], (int)$m[2]);
        }
        if (preg_match('#^/api/share/([a-f0-9]{16,64})/audio/(\d+)/sync$#i', $path, $m) && $method === 'GET') {
            AudiobookController::sharedSyncData($m[1], (int)$m[2]);
        }

        // --- Metadaten & Cover-Fetcher ---
        if ($path === '/api/metadata/search' && $method === 'GET') {
            MetadataController::search();
        }

        Http::error('API-Endpunkt nicht gefunden.', 404);
    } catch (\Throwable $e) {
        $msg = !empty(Bootstrap::$config['debug'])
            ? $e->getMessage() . ' in ' . basename($e->getFile()) . ':' . $e->getLine()
            : 'Interner Serverfehler.';
        Http::error($msg, 500);
    }
}

// SPA HTML-Shell ausliefern
$siteName = 'Bookly – Privates Lesezimmer';
try {
    $siteName = Database::getSetting('site_name', $siteName);
} catch (\Throwable) {
    // Fallback
}
$base = Bootstrap::$basePath;
$csrf = Auth::csrfToken();
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-store');
?>
<!DOCTYPE html>
<html lang="de" data-ui-theme="light">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="robots" content="noindex, nofollow, noarchive">
    <meta name="theme-color" content="#F5F1E8">
    <script>
        // Design vor dem ersten Zeichnen setzen (kein helles Aufblitzen im Dunkelmodus)
        (function () {
            try {
                var mode = localStorage.getItem('bookly_ui_mode') || 'system';
                var dark = mode === 'dark';
                if (mode === 'system') {
                    var app = window.BooklyAndroid;
                    dark = app && app.isSystemDark ? app.isSystemDark() : window.matchMedia('(prefers-color-scheme: dark)').matches;
                }
                document.documentElement.setAttribute('data-ui-mode', mode);
                document.documentElement.setAttribute('data-ui-theme', dark ? 'dark' : 'light');
                if (dark) document.querySelector('meta[name="theme-color"]').setAttribute('content', '#171614');
            } catch (e) {}
        })();
    </script>
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="default">
    <title><?= htmlspecialchars($siteName, ENT_QUOTES, 'UTF-8') ?></title>
    <link rel="manifest" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/manifest.php">
    <link rel="icon" type="image/svg+xml" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/icons/bookly-icon-small.svg">
    <link rel="apple-touch-icon" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/icons/icon-180.png">
    <?php
        $vTokens = @filemtime(__DIR__ . '/assets/css/tokens.css') ?: 1;
        $vAppCss = @filemtime(__DIR__ . '/assets/css/app.css') ?: 1;
        $vReaderCss = @filemtime(__DIR__ . '/assets/css/reader.css') ?: 1;
        $vImmersionCss = @filemtime(__DIR__ . '/assets/css/immersion.css') ?: 1;
        $vAudiobookCss = @filemtime(__DIR__ . '/assets/css/audiobook.css') ?: 1;
        $vAppJs = @filemtime(__DIR__ . '/assets/js/app.js') ?: 1;
    ?>
    <link rel="stylesheet" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/css/tokens.css?v=<?= $vTokens ?>">
    <link rel="stylesheet" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/css/app.css?v=<?= $vAppCss ?>">
    <link rel="stylesheet" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/css/reader.css?v=<?= $vReaderCss ?>">
    <link rel="stylesheet" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/css/immersion.css?v=<?= $vImmersionCss ?>">
    <link rel="stylesheet" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/css/audiobook.css?v=<?= $vAudiobookCss ?>">
    <script>
        window.__BOOKLY__ = {
            basePath: <?= json_encode($base, JSON_UNESCAPED_SLASHES) ?>,
            csrfToken: <?= json_encode($csrf, JSON_UNESCAPED_SLASHES) ?>,
            siteName: <?= json_encode($siteName, JSON_UNESCAPED_UNICODE) ?>
        };
    </script>
</head>
<body>
    <div id="app" class="app-root">
        <div class="boot-screen">
            <img class="boot-mark" src="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/icons/bookly-icon.svg" alt="">
            <p>Lesezimmer wird geöffnet…</p>
        </div>
    </div>
    <div id="toast-root" class="toast-root" aria-live="polite"></div>
    <div id="modal-root"></div>

    <script type="module" src="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/js/app.js?v=<?= $vAppJs ?>"></script>
</body>
</html>
