<?php
declare(strict_types=1);

namespace Bookly\Services;

/**
 * Normalisiert, bereinigt und schlägt Buch-Kategorien/Tags vor.
 * 100 % lokal und deterministisch (keine externen APIs erforderlich).
 */
final class TagService
{
    /** @var string[] Kuratierte Standard-Kategorien (Deutsch) */
    public const STANDARD_CATEGORIES = [
        'Krimi',
        'Thriller',
        'Roman',
        'Fantasy',
        'Sci-Fi',
        'Historisch',
        'Biografie',
        'Sachbuch',
        'Geschichte',
        'Philosophie',
        'Psychologie',
        'Wissenschaft',
        'Wirtschaft',
        'Klassiker',
        'Kurzgeschichten',
        'Liebesroman',
        'Humor',
        'Horror',
        'Abenteuer',
        'Reise',
        'Kinder & Jugend',
        'Lyrik',
        'Essay',
        'Fachbuch',
        'Ratgeber',
        'Amazon',
        'KI-generiert',
    ];

    /** @var array<string, string> Mapping englischer/verlagsüblicher Rohtags auf saubere Kategorien */
    private const GENRE_MAP = [
        // Krimi
        'krimi' => 'Krimi',
        'krimis' => 'Krimi',
        'kriminalroman' => 'Krimi',
        'kriminalromane' => 'Krimi',
        'detektiv' => 'Krimi',
        'detektivroman' => 'Krimi',
        'mystery' => 'Krimi',
        'mysteries' => 'Krimi',
        'detective' => 'Krimi',
        'crime' => 'Krimi',
        'crime fiction' => 'Krimi',
        'mystery & detective' => 'Krimi',
        'police procedural' => 'Krimi',
        'whodunit' => 'Krimi',
        'cozy mystery' => 'Krimi',

        // Thriller
        'thriller' => 'Thriller',
        'thrillers' => 'Thriller',
        'suspense' => 'Thriller',
        'psychothriller' => 'Thriller',
        'psychological thriller' => 'Thriller',
        'espionage' => 'Thriller',
        'spionage' => 'Thriller',
        'spy' => 'Thriller',
        'action & adventure' => 'Abenteuer',

        // Roman / Belletristik
        'roman' => 'Roman',
        'romane' => 'Roman',
        'belletristik' => 'Roman',
        'literary' => 'Roman',
        'literary fiction' => 'Roman',
        'contemporary' => 'Roman',
        'contemporary fiction' => 'Roman',
        'gegenwartsliteratur' => 'Roman',
        'familienroman' => 'Roman',
        'gesellschaftsroman' => 'Roman',
        'coming of age' => 'Roman',

        // Fantasy
        'fantasy' => 'Fantasy',
        'high fantasy' => 'Fantasy',
        'urban fantasy' => 'Fantasy',
        'dark fantasy' => 'Fantasy',
        'epic fantasy' => 'Fantasy',
        'magical realism' => 'Fantasy',
        'magischer realismus' => 'Fantasy',
        'märchen' => 'Fantasy',
        'fairy tales' => 'Fantasy',

        // Sci-Fi
        'sci-fi' => 'Sci-Fi',
        'scifi' => 'Sci-Fi',
        'science fiction' => 'Sci-Fi',
        'science-fiction' => 'Sci-Fi',
        'cyberpunk' => 'Sci-Fi',
        'space opera' => 'Sci-Fi',
        'dystopia' => 'Sci-Fi',
        'dystopie' => 'Sci-Fi',
        'dystopian' => 'Sci-Fi',
        'utopie' => 'Sci-Fi',
        'steampunk' => 'Sci-Fi',
        'post-apocalyptic' => 'Sci-Fi',

        // Historisch
        'historisch' => 'Historisch',
        'historischer roman' => 'Historisch',
        'historische romane' => 'Historisch',
        'historical' => 'Historisch',
        'historical fiction' => 'Historisch',

        // Biografie
        'biografie' => 'Biografie',
        'biographie' => 'Biografie',
        'biografien' => 'Biografie',
        'autobiografie' => 'Biografie',
        'autobiographie' => 'Biografie',
        'biography' => 'Biografie',
        'biography & autobiography' => 'Biografie',
        'autobiography' => 'Biografie',
        'memoir' => 'Biografie',
        'memoirs' => 'Biografie',
        'memoiren' => 'Biografie',

        // Sachbuch
        'sachbuch' => 'Sachbuch',
        'sachbücher' => 'Sachbuch',
        'nonfiction' => 'Sachbuch',
        'non-fiction' => 'Sachbuch',
        'politik' => 'Sachbuch',
        'politics' => 'Sachbuch',
        'political science' => 'Sachbuch',
        'gesellschaft' => 'Sachbuch',
        'soziologie' => 'Sachbuch',
        'social science' => 'Sachbuch',
        'natur' => 'Sachbuch',
        'nature' => 'Sachbuch',

        // Geschichte
        'geschichte' => 'Geschichte',
        'history' => 'Geschichte',
        'zeitgeschichte' => 'Geschichte',
        'weltgeschichte' => 'Geschichte',
        'antike' => 'Geschichte',
        'mittelalter' => 'Geschichte',

        // Philosophie
        'philosophie' => 'Philosophie',
        'philosophy' => 'Philosophie',
        'ethik' => 'Philosophie',
        'ethics' => 'Philosophie',
        'stoizismus' => 'Philosophie',

        // Psychologie
        'psychologie' => 'Psychologie',
        'psychology' => 'Psychologie',
        'psychoanalyse' => 'Psychologie',

        // Wissenschaft
        'wissenschaft' => 'Wissenschaft',
        'science' => 'Wissenschaft',
        'physik' => 'Wissenschaft',
        'physics' => 'Wissenschaft',
        'biologie' => 'Wissenschaft',
        'biology' => 'Wissenschaft',
        'astronomie' => 'Wissenschaft',
        'astronomy' => 'Wissenschaft',
        'mathematik' => 'Wissenschaft',
        'mathematics' => 'Wissenschaft',
        'medizin' => 'Wissenschaft',
        'medicine' => 'Wissenschaft',

        // Wirtschaft
        'wirtschaft' => 'Wirtschaft',
        'business' => 'Wirtschaft',
        'business & economics' => 'Wirtschaft',
        'economics' => 'Wirtschaft',
        'finanzen' => 'Wirtschaft',
        'finance' => 'Wirtschaft',
        'management' => 'Wirtschaft',

        // Klassiker
        'klassiker' => 'Klassiker',
        'classics' => 'Klassiker',
        'classic' => 'Klassiker',
        'weltliteratur' => 'Klassiker',

        // Kurzgeschichten
        'kurzgeschichten' => 'Kurzgeschichten',
        'erzählungen' => 'Kurzgeschichten',
        'novelle' => 'Kurzgeschichten',
        'short stories' => 'Kurzgeschichten',
        'anthology' => 'Kurzgeschichten',
        'anthologie' => 'Kurzgeschichten',

        // Liebesroman
        'liebesroman' => 'Liebesroman',
        'liebesromane' => 'Liebesroman',
        'romance' => 'Liebesroman',
        'romantik' => 'Liebesroman',
        'love stories' => 'Liebesroman',

        // Humor
        'humor' => 'Humor',
        'humour' => 'Humor',
        'satire' => 'Humor',
        'comedy' => 'Humor',
        'komödie' => 'Humor',

        // Horror
        'horror' => 'Horror',
        'grusel' => 'Horror',
        'gothic' => 'Horror',
        'schauerroman' => 'Horror',

        // Abenteuer
        'abenteuer' => 'Abenteuer',
        'abenteuerroman' => 'Abenteuer',
        'adventure' => 'Abenteuer',
        'action' => 'Abenteuer',

        // Reise
        'reise' => 'Reise',
        'reisen' => 'Reise',
        'reisebericht' => 'Reise',
        'travel' => 'Reise',

        // Kinder & Jugend
        'kinder & jugend' => 'Kinder & Jugend',
        'kinderbuch' => 'Kinder & Jugend',
        'kinderbücher' => 'Kinder & Jugend',
        'jugendbuch' => 'Kinder & Jugend',
        'jugendbücher' => 'Kinder & Jugend',
        'young adult' => 'Kinder & Jugend',
        'young adult fiction' => 'Kinder & Jugend',
        'juvenile fiction' => 'Kinder & Jugend',
        'juvenile nonfiction' => 'Kinder & Jugend',
        'children' => 'Kinder & Jugend',
        'children\'s books' => 'Kinder & Jugend',

        // Lyrik
        'lyrik' => 'Lyrik',
        'gedichte' => 'Lyrik',
        'poetry' => 'Lyrik',

        // Essay
        'essay' => 'Essay',
        'essays' => 'Essay',
        'literatur' => 'Essay',

        // Fachbuch
        'fachbuch' => 'Fachbuch',
        'fachbücher' => 'Fachbuch',
        'computers' => 'Fachbuch',
        'informatik' => 'Fachbuch',
        'programmierung' => 'Fachbuch',
        'programming' => 'Fachbuch',
        'technology' => 'Fachbuch',
        'technik' => 'Fachbuch',
        'engineering' => 'Fachbuch',
        'education' => 'Fachbuch',

        // Ratgeber
        'ratgeber' => 'Ratgeber',
        'self-help' => 'Ratgeber',
        'selbsthilfe' => 'Ratgeber',
        'persönlichkeitsentwicklung' => 'Ratgeber',
        'health & fitness' => 'Ratgeber',
        'gesundheit' => 'Ratgeber',
        'kochen' => 'Ratgeber',
        'cooking' => 'Ratgeber',

        // Amazon & KI
        'amazon' => 'Amazon',
        'amazon kindle' => 'Amazon',
        'kindle' => 'Amazon',
        'ki' => 'KI-generiert',
        'ki-generiert' => 'KI-generiert',
        'ai' => 'KI-generiert',
        'ai-generated' => 'KI-generiert',
    ];

    /** @var string[] Generische Rausch-Tags, die entfernt werden */
    private const IGNORE_TAGS = [
        'general', 'fiction', 'books', 'buch', 'bücher', 'ebook', 'e-book', 'e-books',
        'ebooks', 'german', 'deutsch', 'english', 'englisch', 'non-classifiable',
        'miscellaneous', 'other', 'sonstiges', 'literatur & fiktion', 'literature',
        'bestseller', 'neuerscheinung', 'epub', 'pdf', 'reading',
    ];

    /** @var array<string, string[]> Stichwörter für automatische Vorschläge aus Titel/Beschreibung */
    private const KEYWORD_RULES = [
        'Krimi' => ['kommissar', 'ermittler', 'ermittlerin', 'mord', 'mörder', 'leiche', 'tatort', 'detektiv', 'krimi', 'kriminal', 'inspektor', 'verbrechen', 'spurensuche', 'polizist'],
        'Thriller' => ['thriller', 'serienmörder', 'entführung', 'verschwörung', 'geheimdienst', 'agent', 'attentat', 'psychopath', 'jagd auf', 'atemlos'],
        'Fantasy' => ['drache', 'drachen', 'magie', 'magier', 'zauberer', 'elfen', 'zwerge', 'königreich', 'prophezeiung', 'schwert', 'dämon', 'hexer', 'fantasy', 'fabelwesen'],
        'Sci-Fi' => ['raumschiff', 'galaxis', 'galaxie', 'planet', 'mars', 'cyborg', 'android', 'künstliche intelligenz', 'zeitreise', 'dystopie', 'zukunft', 'alien', 'extraterrestrisch', 'weltraum', 'kolonie'],
        'Historisch' => ['jahrhundert', 'mittelalter', 'kaiser', 'königin', 'weltkrieg', 'renaissance', 'ritter', 'antike', 'historisch'],
        'Liebesroman' => ['liebesgeschichte', 'verliebt', 'herzklopfen', 'romantik', 'große liebe', 'liebesroman', 'hochzeit'],
        'Horror' => ['vampir', 'geist', 'geister', 'spuk', 'albtraum', 'alptraum', 'horror', 'untote', 'zombie', 'fluch', 'grusel'],
        'Biografie' => ['biografie', 'biographie', 'autobiografie', 'lebensgeschichte', 'memoiren', 'mein leben'],
        'Philosophie' => ['philosophie', 'philosoph', 'stoizismus', 'ethik', 'erkenntnis', 'bewusstsein', 'existenz', 'sinn des lebens'],
        'Psychologie' => ['psychologie', 'psyche', 'therapie', 'verhalten', 'gehirn', 'achtsamkeit', 'resilienz', 'trauma'],
        'Wissenschaft' => ['physik', 'quanten', 'evolution', 'kosmos', 'universum', 'biologie', 'mathematik', 'forschung', 'wissenschaft'],
        'Wirtschaft' => ['wirtschaft', 'unternehmen', 'aktien', 'finanzen', 'kapitalismus', 'führung', 'startup', 'management'],
        'Geschichte' => ['geschichte', 'weltgeschichte', 'chronik', 'epoche', 'revolution', 'römisches reich'],
        'Reise' => ['reisebericht', 'weltreise', 'expedition', 'unterwegs', 'pilgerreise', 'wanderung'],
        'Ratgeber' => ['ratgeber', 'praxisbuch', 'anleitung', 'schritt für schritt', 'gewohnheiten', 'produktivität', 'ernährung'],
        'Fachbuch' => ['programmierung', 'software', 'algorithmus', 'architektur', 'datenbank', 'handbuch', 'kompendium', 'lehrbuch'],
        'Humor' => ['humor', 'satire', 'komisch', 'zum lachen', 'witzig', 'ironisch'],
        'Kurzgeschichten' => ['kurzgeschichten', 'erzählungen', 'novellen', 'geschichten aus'],
        'Lyrik' => ['gedichte', 'lyrik', 'verse', 'poesie'],
    ];

    /**
     * Normalisiert eine Liste roher Tags (z. B. aus EPUB, APIs oder Nutzereingabe).
     * @param array<int, mixed> $rawTags
     * @param bool $keepCustom Wenn true, bleiben nicht-gemappte sinnvolle Tags erhalten.
     * @return string[]
     */
    public static function normalizeTags(array $rawTags, bool $keepCustom = true): array
    {
        $result = [];
        $seenLower = [];

        foreach ($rawTags as $entry) {
            $str = trim((string)$entry);
            if ($str === '') {
                continue;
            }

            // Zusammengesetzte Pfade aufspalten (z. B. "Fiction / Mystery & Detective / General")
            $parts = preg_split('/\s*[\/|>;]+\s*/u', $str) ?: [$str];
            foreach ($parts as $part) {
                $part = trim($part, " \t\n\r\0\x0B,-–—");
                if ($part === '') {
                    continue;
                }

                // Erst ganzen Teil prüfen (z. B. "Mystery & Detective" oder "Kinder & Jugend")
                $mapped = self::mapSingleToken($part);
                if ($mapped !== null) {
                    foreach ($mapped as $m) {
                        $low = mb_strtolower($m);
                        if (!isset($seenLower[$low])) {
                            $seenLower[$low] = true;
                            $result[] = $m;
                        }
                    }
                    continue;
                }

                // Falls "&" oder "und" enthalten ist (z. B. "Krimis & Thriller" oder "Sci-Fi & Fantasy")
                if (preg_match('/\s+(?:&|und|and)\s+/iu', $part)) {
                    $subParts = preg_split('/\s+(?:&|und|and)\s+/iu', $part) ?: [];
                    $anySubMapped = false;
                    foreach ($subParts as $sp) {
                        $sp = trim($sp);
                        $subMapped = self::mapSingleToken($sp);
                        if ($subMapped !== null) {
                            $anySubMapped = true;
                            foreach ($subMapped as $m) {
                                $low = mb_strtolower($m);
                                if (!isset($seenLower[$low])) {
                                    $seenLower[$low] = true;
                                    $result[] = $m;
                                }
                            }
                        }
                    }
                    if ($anySubMapped) {
                        continue;
                    }
                }

                if (!$keepCustom) {
                    continue;
                }

                $lower = mb_strtolower($part);
                if (in_array($lower, self::IGNORE_TAGS, true)) {
                    continue;
                }
                // BISAC-Codes / reine Zahlen / zu kurze oder zu lange Fragmente verwerfen
                if (mb_strlen($part) < 2 || mb_strlen($part) > 40 || preg_match('/^[A-Z]{3}\d{6}$/', $part) || preg_match('/^\d+$/', $part)) {
                    continue;
                }

                if (!isset($seenLower[$lower])) {
                    $seenLower[$lower] = true;
                    $result[] = $part;
                }
            }
        }

        return array_slice($result, 0, 12);
    }

    /**
     * Schlägt passende Kategorien für ein Buch vor (aus bestehenden Rohtags + Titel/Beschreibung).
     * @param array<string, mixed> $book
     * @return string[]
     */
    public static function suggestTagsForBook(array $book): array
    {
        $existingRaw = [];
        if (isset($book['tags']) && is_array($book['tags'])) {
            $existingRaw = $book['tags'];
        } elseif (!empty($book['tags_json'])) {
            $decoded = json_decode((string)$book['tags_json'], true);
            if (is_array($decoded)) {
                $existingRaw = $decoded;
            }
        }

        // 1. Bestehende Tags normalisieren (dabei bekannte Genres zuerst)
        $normalized = self::normalizeTags($existingRaw, true);

        // 2. Stichwort-Analyse auf Titel, Untertitel, Reihe und Beschreibung
        $haystack = mb_strtolower(implode(' ', [
            (string)($book['title'] ?? ''),
            (string)($book['subtitle'] ?? ''),
            (string)($book['series_name'] ?? ''),
            (string)($book['description'] ?? ''),
        ]));

        $scores = [];
        if (trim($haystack) !== '') {
            foreach (self::KEYWORD_RULES as $category => $keywords) {
                $hits = 0;
                foreach ($keywords as $kw) {
                    if (str_contains($haystack, $kw)) {
                        $hits++;
                    }
                }
                if ($hits > 0) {
                    $scores[$category] = $hits;
                }
            }
        }
        arsort($scores);

        $seen = [];
        $out = [];
        foreach ($normalized as $t) {
            $low = mb_strtolower($t);
            if (!isset($seen[$low])) {
                $seen[$low] = true;
                $out[] = $t;
            }
        }

        $added = 0;
        foreach (array_keys($scores) as $cat) {
            $low = mb_strtolower($cat);
            if (!isset($seen[$low])) {
                $seen[$low] = true;
                $out[] = $cat;
                $added++;
                if ($added >= 3) {
                    break;
                }
            }
        }

        $out = self::applySystemTags($out, $book);
        return array_slice($out, 0, 10);
    }

    /**
     * Prüft, ob der Autor als KI-Inhalt-Autor gilt (z. B. Patrick Jung).
     */
    public static function isAiAuthor(string $author): bool
    {
        return (bool)preg_match('/\bpatrick\s+jung\b/iu', $author);
    }

    /**
     * Ergänzt automatische System-Tags:
     * - 'Amazon' für Kindle-Katalog-Bücher oder Bücher mit Amazon-ASIN
     * - 'KI-generiert' für Bücher von Patrick Jung
     * @param string[] $tags
     * @param array<string, mixed> $bookContext
     * @return string[]
     */
    public static function applySystemTags(array $tags, array $bookContext): array
    {
        $out = [];
        $seen = [];
        foreach ($tags as $t) {
            $s = trim((string)$t);
            if ($s === '') {
                continue;
            }
            $low = mb_strtolower($s);
            if (!isset($seen[$low])) {
                $seen[$low] = true;
                $out[] = $s;
            }
        }

        $isAmazon = (($bookContext['format'] ?? '') === 'kindle')
            || trim((string)($bookContext['external_asin'] ?? '')) !== ''
            || (bool)preg_match('/amazon\.[a-z.]+\//i', (string)($bookContext['external_url'] ?? ''));
        if ($isAmazon && !isset($seen['amazon'])) {
            $seen['amazon'] = true;
            $out[] = 'Amazon';
        }

        if (self::isAiAuthor((string)($bookContext['author'] ?? '')) && !isset($seen['ki-generiert'])) {
            $seen['ki-generiert'] = true;
            $out[] = 'KI-generiert';
        }

        return array_slice($out, 0, 15);
    }

    /**
     * @return string[]|null
     */
    private static function mapSingleToken(string $token): ?array
    {
        $lower = mb_strtolower(trim($token));
        if ($lower === '' || in_array($lower, self::IGNORE_TAGS, true)) {
            return [];
        }
        if (isset(self::GENRE_MAP[$lower])) {
            return [self::GENRE_MAP[$lower]];
        }
        // Teilwort-Treffer für typische zusammengesetzte deutsche Begriffe
        if (str_contains($lower, 'krimi')) {
            return ['Krimi'];
        }
        if (str_contains($lower, 'thriller')) {
            return ['Thriller'];
        }
        if (str_contains($lower, 'science fiction') || str_contains($lower, 'sci-fi')) {
            return ['Sci-Fi'];
        }
        if (str_contains($lower, 'fantasy')) {
            return ['Fantasy'];
        }
        if (str_contains($lower, 'biograf') || str_contains($lower, 'biograph')) {
            return ['Biografie'];
        }
        if (str_contains($lower, 'liebesroman')) {
            return ['Liebesroman'];
        }
        return null;
    }
}
