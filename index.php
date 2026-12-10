<?php
declare(strict_types=1);

require_once __DIR__ . '/app/Bootstrap.php';

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Controllers\AdminController;
use Bookly\Controllers\AuthController;
use Bookly\Controllers\BookController;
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
        if ($path === '/api/auth/request-access' && $method === 'POST') {
            AuthController::requestAccess();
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
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="default">
    <title><?= htmlspecialchars($siteName, ENT_QUOTES, 'UTF-8') ?></title>
    <link rel="manifest" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/manifest.php">
    <link rel="icon" type="image/svg+xml" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/icons/bookly-icon.svg">
    <link rel="apple-touch-icon" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/icons/bookly-icon.svg">
    <link rel="stylesheet" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/css/tokens.css">
    <link rel="stylesheet" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/css/app.css">
    <link rel="stylesheet" href="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/css/reader.css">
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
            <div class="boot-mark">B</div>
            <p>Lesezimmer wird geöffnet…</p>
        </div>
    </div>
    <div id="toast-root" class="toast-root" aria-live="polite"></div>
    <div id="modal-root"></div>

    <script type="module" src="<?= htmlspecialchars($base, ENT_QUOTES, 'UTF-8') ?>/assets/js/app.js"></script>
</body>
</html>
