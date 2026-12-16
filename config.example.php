<?php
declare(strict_types=1);

/**
 * Optionale Konfiguration für Bookly – Privates Lesezimmer.
 * Kopiere diese Datei nach `config.php`, um Standardwerte anzupassen
 * (z. B. MySQL/MariaDB statt SQLite oder ein Speicherverzeichnis außerhalb des Webroots).
 */
return [
    // Datenbank-Treiber: 'sqlite' (Standard, Zero-Config) oder 'mysql'
    'db_driver' => 'sqlite',

    // SQLite-Pfad (Standard: <storage_path>/bookly.sqlite)
    'sqlite_path' => null,

    // MySQL / MariaDB Zugangsdaten (nur bei db_driver = 'mysql')
    'mysql' => [
        'host' => '127.0.0.1',
        'port' => 3306,
        'database' => 'bookly',
        'username' => 'bookly_user',
        'password' => '',
        'charset' => 'utf8mb4',
    ],

    // Geschütztes Speicherverzeichnis (kann auch außerhalb des Webroots liegen, z. B. dirname(__DIR__) . '/bookly-storage')
    'storage_path' => __DIR__ . '/storage',

    // Optionaler Zielordner für die persönlichen Geschmacks-Markdown-Dateien (.md) pro Benutzer
    // (Standard: <storage_path>/taste-profiles; bei lokalem Betrieb z. B. 'C:/Users/.../Romane')
    'taste_profile_dir' => null,

    // Maximale Upload-Größe in Bytes (Standard: 64 MB)
    'max_upload_bytes' => 64 * 1024 * 1024,

    // Debug-Modus (im Produktivbetrieb immer false lassen!)
    'debug' => false,
];
