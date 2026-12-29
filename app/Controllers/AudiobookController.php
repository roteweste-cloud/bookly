<?php
declare(strict_types=1);

namespace Bookly\Controllers;

use Bookly\Auth;
use Bookly\Bootstrap;
use Bookly\Database;
use Bookly\Http;
use Bookly\Services\AudiobookService;
use Bookly\Services\AudiobookStorage;

final class AudiobookController
{
    public static function show(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        self::respondAudiobookInfo($book, "/api/books/{$bookId}");
    }

    public static function sharedShow(string $token): never
    {
        $book = BookController::findByShareToken($token);
        self::respondAudiobookInfo($book, '/api/share/' . rawurlencode($token));
    }

    private static function respondAudiobookInfo(array $book, string $apiPrefix): never
    {
        $tracks = AudiobookService::listTracksForBook($book, $apiPrefix);
        $srtCount = 0;
        $totalDur = 0.0;
        $totalSize = 0;
        foreach ($tracks as $t) {
            if ($t['sync_mode'] === 'srt') {
                $srtCount++;
            }
            $totalDur += (float)$t['duration_sec'];
            $totalSize += (int)$t['file_size'];
        }

        Http::json([
            'has_audiobook' => count($tracks) > 0,
            'track_count' => count($tracks),
            'srt_track_count' => $srtCount,
            'total_duration_sec' => round($totalDur, 2),
            'total_size' => $totalSize,
            'tracks' => $tracks,
        ]);
    }

    public static function uploadTrack(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Verwalten des Hörbuchs.', 403);
        }
        if (in_array((string)$book['format'], ['pdf', 'kindle'], true)) {
            Http::error('Hörbücher werden für EPUB- und Markdown-Bücher unterstützt.', 422);
        }

        if (empty($_FILES['audio']) || !is_uploaded_file($_FILES['audio']['tmp_name'])) {
            Http::error('Bitte eine Audiodatei auswählen.', 422);
        }

        $audioFile = $_FILES['audio'];
        $maxBytes = (int)(Bootstrap::$config['max_audio_upload_bytes'] ?? (128 * 1024 * 1024));
        if ((int)$audioFile['size'] > $maxBytes) {
            Http::error('Die Audiodatei überschreitet die maximal zulässige Größe pro Kapitel.', 413);
        }

        $chapterIndex = isset($_POST['chapter_index']) ? (int)$_POST['chapter_index'] : -1;
        if ($chapterIndex < 0) {
            Http::error('Bitte ein Zielkapitel angeben.', 422);
        }

        $srtContent = null;
        if (!empty($_FILES['srt']) && is_uploaded_file($_FILES['srt']['tmp_name'])) {
            if ((int)$_FILES['srt']['size'] > 10 * 1024 * 1024) {
                Http::error('Die SRT-Datei ist zu groß.', 413);
            }
            $srtContent = file_get_contents($_FILES['srt']['tmp_name']) ?: null;
        }

        $clientDur = isset($_POST['duration_sec']) && is_numeric($_POST['duration_sec'])
            ? (float)$_POST['duration_sec']
            : null;

        try {
            $track = AudiobookService::upsertTrack(
                $book,
                $chapterIndex,
                (string)$audioFile['tmp_name'],
                (string)$audioFile['name'],
                $srtContent,
                $clientDur
            );
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        $updated = BookController::findAuthorizedBook($bookId, $user);
        Http::json([
            'ok' => true,
            'track' => $track,
            'tracks' => AudiobookService::listTracksForBook($updated, "/api/books/{$bookId}"),
            'book' => BookController::formatBook($updated, $user),
        ], 201);
    }

    public static function uploadSrt(int $bookId, int $chapterIndex): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Verwalten des Hörbuchs.', 403);
        }

        $srtContent = '';
        if (!empty($_FILES['srt']) && is_uploaded_file($_FILES['srt']['tmp_name'])) {
            if ((int)$_FILES['srt']['size'] > 10 * 1024 * 1024) {
                Http::error('Die SRT-Datei ist zu groß.', 413);
            }
            $srtContent = (string)(file_get_contents($_FILES['srt']['tmp_name']) ?: '');
        } else {
            $body = Http::jsonBody();
            $srtContent = (string)($body['srt'] ?? '');
        }

        if (trim($srtContent) === '') {
            Http::error('Bitte eine gültige .srt- oder .vtt-Datei angeben.', 422);
        }

        try {
            $track = AudiobookService::attachSrt($book, $chapterIndex, $srtContent);
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        Http::json([
            'ok' => true,
            'track' => $track,
            'tracks' => AudiobookService::listTracksForBook($book, "/api/books/{$bookId}"),
        ]);
    }

    public static function updateTrack(int $bookId, int $trackId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Verwalten des Hörbuchs.', 403);
        }

        $body = Http::jsonBody();
        if (!isset($body['chapter_index']) || !is_numeric($body['chapter_index'])) {
            Http::error('Bitte ein Zielkapitel angeben.', 422);
        }

        try {
            $track = AudiobookService::reassignTrackChapter($book, $trackId, (int)$body['chapter_index']);
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 422);
        }

        Http::json([
            'ok' => true,
            'track' => $track,
            'tracks' => AudiobookService::listTracksForBook($book, "/api/books/{$bookId}"),
        ]);
    }

    public static function deleteTrack(int $bookId, int $trackId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Verwalten des Hörbuchs.', 403);
        }

        try {
            AudiobookService::deleteTrack($book, $trackId);
        } catch (\Throwable $e) {
            Http::error($e->getMessage(), 404);
        }

        $updated = BookController::findAuthorizedBook($bookId, $user);
        Http::json([
            'ok' => true,
            'tracks' => AudiobookService::listTracksForBook($updated, "/api/books/{$bookId}"),
            'book' => BookController::formatBook($updated, $user),
        ]);
    }

    public static function deleteAll(int $bookId): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        if (!Auth::canEditBook($user, $book)) {
            Http::error('Keine Berechtigung zum Verwalten des Hörbuchs.', 403);
        }

        AudiobookService::deleteAllTracks($book);
        $updated = BookController::findAuthorizedBook($bookId, $user);
        Http::json([
            'ok' => true,
            'tracks' => [],
            'book' => BookController::formatBook($updated, $user),
        ]);
    }

    public static function streamAudio(int $bookId, int $chapterIndex): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        self::streamTrackAudio($book, $chapterIndex);
    }

    public static function sharedStreamAudio(string $token, int $chapterIndex): never
    {
        $book = BookController::findByShareToken($token);
        self::streamTrackAudio($book, $chapterIndex);
    }

    private static function streamTrackAudio(array $book, int $chapterIndex): never
    {
        $stmt = Database::pdo()->prepare(
            'SELECT audio_path, audio_mime, storage_driver FROM audiobook_tracks WHERE book_id = ? AND chapter_index = ?'
        );
        $stmt->execute([(int)$book['id'], $chapterIndex]);
        $track = $stmt->fetch();
        if (!$track) {
            Http::error('Für dieses Kapitel ist keine Audiodatei vorhanden.', 404);
        }

        AudiobookStorage::streamAudio(
            (string)$track['audio_path'],
            (string)$track['audio_mime'],
            (string)($track['storage_driver'] ?: AudiobookStorage::DRIVER_LOCAL)
        );
    }

    public static function syncData(int $bookId, int $chapterIndex): never
    {
        $user = Auth::requireUser();
        $book = BookController::findAuthorizedBook($bookId, $user);
        self::respondSyncData($book, $chapterIndex);
    }

    public static function sharedSyncData(string $token, int $chapterIndex): never
    {
        $book = BookController::findByShareToken($token);
        self::respondSyncData($book, $chapterIndex);
    }

    private static function respondSyncData(array $book, int $chapterIndex): never
    {
        $stmt = Database::pdo()->prepare(
            'SELECT duration_sec, sync_path, sync_mode, cue_count, match_ratio
             FROM audiobook_tracks WHERE book_id = ? AND chapter_index = ?'
        );
        $stmt->execute([(int)$book['id'], $chapterIndex]);
        $track = $stmt->fetch();
        if (!$track) {
            Http::error('Für dieses Kapitel ist keine Audiodatei vorhanden.', 404);
        }

        $syncPath = (string)($track['sync_path'] ?? '');
        if ($syncPath !== '') {
            $data = AudiobookStorage::readSyncJson($syncPath);
            if ($data !== null) {
                $data['duration_sec'] = (float)$track['duration_sec'];
                Http::json($data);
            }
        }

        Http::json([
            'version' => 1,
            'mode' => 'estimated',
            'duration_sec' => (float)$track['duration_sec'],
            'cue_count' => 0,
            'match_ratio' => 0.0,
            'cues' => [],
        ]);
    }
}
