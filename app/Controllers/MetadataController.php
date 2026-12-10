<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Http;
use Bookly\Services\MetadataFetcher;

final class MetadataController
{
    public static function search(): never
    {
        Auth::requireUser();
        $q = trim((string)($_GET['q'] ?? ''));
        $author = trim((string)($_GET['author'] ?? ''));
        $isbn = trim((string)($_GET['isbn'] ?? ''));

        if ($q === '' && $isbn === '') {
            Http::error('Bitte einen Titel oder eine ISBN für die Suche eingeben.', 422);
        }

        $results = MetadataFetcher::search($q, $author, $isbn);
        Http::json(['results' => $results]);
    }
}
