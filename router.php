<?php
declare(strict_types=1);

// Hilfs-Router für lokalen PHP-Entwicklungsserver: php -S 127.0.0.1:8088 router.php
$uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';

// Interne Ordner & sensible Dateien wie in .htaccess blockieren
if (preg_match('#^/(app|database|storage|tests|vendor)(/|$)#i', $uri) ||
    preg_match('#^/(\.|config\.php|config\.example\.php|router\.php)#i', $uri) ||
    preg_match('#\.(sqlite|sqlite3|db|sql|log|bak|env|ini)$#i', $uri)) {
    http_response_code(403);
    echo '403 Forbidden';
    return true;
}

$file = __DIR__ . $uri;
if ($uri !== '/' && is_file($file)) {
    return false; // Statische Assets (CSS, JS, WOFF2, SVG, robots.txt, sw.js) direkt ausliefern
}

require __DIR__ . '/index.php';
return true;
