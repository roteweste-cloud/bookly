<?php
declare(strict_types=1);

require_once __DIR__ . '/app/Bootstrap.php';

use Bookly\Bootstrap;
use Bookly\Database;

Bootstrap::init(__DIR__, true);

$siteName = 'Bookly – Privates Lesezimmer';
try {
    $siteName = Database::getSetting('site_name', $siteName);
} catch (\Throwable) {
    // Fallback
}
$base = Bootstrap::$basePath;

header('Content-Type: application/manifest+json; charset=utf-8');
echo json_encode([
    'name' => $siteName,
    'short_name' => 'Bookly',
    'start_url' => ($base === '' ? '/' : $base . '/'),
    'display' => 'standalone',
    'background_color' => '#F5F1E8',
    'theme_color' => '#F5F1E8',
    'lang' => 'de',
    'icons' => [
        [
            'src' => $base . '/assets/icons/bookly-icon.svg',
            'sizes' => 'any',
            'type' => 'image/svg+xml',
            'purpose' => 'any maskable',
        ],
    ],
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
