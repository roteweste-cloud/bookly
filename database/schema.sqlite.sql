-- Bookly – Privates Lesezimmer (SQLite Schema)

CREATE TABLE IF NOT EXISTS settings (
    "key" TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    email TEXT UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'reader',       -- admin | reader
    status TEXT NOT NULL DEFAULT 'active',     -- active | pending | disabled
    can_upload INTEGER NOT NULL DEFAULT 1,
    upload_requested_at TEXT,
    upload_request_note TEXT NOT NULL DEFAULT '',
    preferences_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS invitations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    note TEXT NOT NULL DEFAULT '',
    can_upload INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER NOT NULL,
    used_by INTEGER,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (used_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS remember_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    selector TEXT NOT NULL UNIQUE,
    token_hash TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip_address TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    attempted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT NOT NULL UNIQUE,
    owner_id INTEGER NOT NULL,
    format TEXT NOT NULL,                      -- md | mdzip | epub | pdf | kindle
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'de',
    series_name TEXT NOT NULL DEFAULT '',
    series_index REAL,
    publisher TEXT NOT NULL DEFAULT '',
    published_year TEXT NOT NULL DEFAULT '',
    isbn TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    external_asin TEXT NOT NULL DEFAULT '',
    external_url TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'private', -- private | selected | all
    share_token TEXT,
    cover_type TEXT NOT NULL DEFAULT 'auto',    -- auto | file
    cover_path TEXT NOT NULL DEFAULT '',
    cover_preset TEXT NOT NULL DEFAULT 'classic',
    cover_color TEXT NOT NULL DEFAULT '',
    chapter_count INTEGER NOT NULL DEFAULT 0,
    word_count INTEGER NOT NULL DEFAULT 0,
    char_count INTEGER NOT NULL DEFAULT 0,
    file_size INTEGER NOT NULL DEFAULT 0,
    original_filename TEXT NOT NULL DEFAULT '',
    content_hash TEXT NOT NULL DEFAULT '',
    has_audiobook INTEGER NOT NULL DEFAULT 0,
    audio_track_count INTEGER NOT NULL DEFAULT 0,
    audio_total_duration_sec REAL NOT NULL DEFAULT 0.0,
    audio_total_size INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS book_shares (
    book_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (book_id, user_id),
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_book_state (
    user_id INTEGER NOT NULL,
    book_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'unread',     -- unread | reading | finished
    is_favorite INTEGER NOT NULL DEFAULT 0,
    chapter_index INTEGER NOT NULL DEFAULT 0,
    char_offset INTEGER NOT NULL DEFAULT 0,
    pdf_page INTEGER NOT NULL DEFAULT 1,
    progress REAL NOT NULL DEFAULT 0.0,
    max_chapter_index INTEGER NOT NULL DEFAULT 0,
    max_char_offset INTEGER NOT NULL DEFAULT 0,
    max_pdf_page INTEGER NOT NULL DEFAULT 1,
    max_progress REAL NOT NULL DEFAULT 0.0,
    audio_time_sec REAL NOT NULL DEFAULT 0.0,
    last_mode TEXT NOT NULL DEFAULT 'read',
    last_read_at TEXT,
    started_at TEXT,
    finished_at TEXT,
    reflection TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, book_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS highlights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL,
    book_id INTEGER NOT NULL,
    chapter_index INTEGER NOT NULL DEFAULT 0,
    start_offset INTEGER NOT NULL DEFAULT 0,
    end_offset INTEGER NOT NULL DEFAULT 0,
    quote_exact TEXT NOT NULL,
    quote_prefix TEXT NOT NULL DEFAULT '',
    quote_suffix TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT 'sand',        -- sand | sage | rose | mist
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_books_owner ON books(owner_id);
CREATE INDEX IF NOT EXISTS idx_books_visibility ON books(visibility);
CREATE UNIQUE INDEX IF NOT EXISTS idx_books_share_token ON books(share_token);
CREATE INDEX IF NOT EXISTS idx_books_series ON books(series_name);
CREATE INDEX IF NOT EXISTS idx_book_shares_user ON book_shares(user_id);
CREATE INDEX IF NOT EXISTS idx_user_book_state_recent ON user_book_state(user_id, last_read_at);
CREATE INDEX IF NOT EXISTS idx_highlights_user_book ON highlights(user_id, book_id, chapter_index);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts(ip_address, attempted_at);
CREATE INDEX IF NOT EXISTS idx_remember_tokens_user ON remember_tokens(user_id);

CREATE TABLE IF NOT EXISTS bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    book_id INTEGER NOT NULL,
    chapter_index INTEGER NOT NULL DEFAULT 0,
    char_offset INTEGER NOT NULL DEFAULT 0,
    label TEXT NOT NULL DEFAULT '',
    excerpt TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reading_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    book_id INTEGER NOT NULL,
    date_key TEXT NOT NULL,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    words_read INTEGER NOT NULL DEFAULT 0,
    wpm INTEGER NOT NULL DEFAULT 0,
    mode TEXT NOT NULL DEFAULT 'read',
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_user_book ON bookmarks(user_id, book_id, chapter_index);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_user_date ON reading_sessions(user_id, date_key);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_user_book ON reading_sessions(user_id, book_id);
CREATE INDEX IF NOT EXISTS idx_highlights_book_chapter ON highlights(book_id, chapter_index);

CREATE TABLE IF NOT EXISTS book_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    book_id INTEGER NOT NULL,
    overall_rating INTEGER NOT NULL DEFAULT 0,
    would_read_similar INTEGER NOT NULL DEFAULT 0,
    pacing_pref TEXT NOT NULL DEFAULT 'just_right',
    writing_style_rating INTEGER NOT NULL DEFAULT 0,
    characters_rating INTEGER NOT NULL DEFAULT 0,
    plot_rating INTEGER NOT NULL DEFAULT 0,
    atmosphere_rating INTEGER NOT NULL DEFAULT 0,
    ending_rating INTEGER NOT NULL DEFAULT 0,
    emotional_impact INTEGER NOT NULL DEFAULT 0,
    tone_tags_json TEXT NOT NULL DEFAULT '[]',
    loved_elements_json TEXT NOT NULL DEFAULT '[]',
    disliked_elements_json TEXT NOT NULL DEFAULT '[]',
    favorite_moment TEXT NOT NULL DEFAULT '',
    wish_for_next TEXT NOT NULL DEFAULT '',
    general_notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(user_id, book_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_book_feedback_user ON book_feedback(user_id, updated_at);

CREATE TABLE IF NOT EXISTS kindle_sends (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    book_id INTEGER NOT NULL,
    device_name TEXT NOT NULL DEFAULT '',
    target_email TEXT NOT NULL,
    sent_format TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'sent',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_kindle_sends_user_book ON kindle_sends(user_id, book_id, created_at);
CREATE INDEX IF NOT EXISTS idx_kindle_sends_user_rate ON kindle_sends(user_id, created_at);

CREATE TABLE IF NOT EXISTS reading_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reading_group_members (
    group_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id),
    FOREIGN KEY (group_id) REFERENCES reading_groups(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS book_group_shares (
    book_id INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (book_id, group_id),
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
    FOREIGN KEY (group_id) REFERENCES reading_groups(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_rgm_user ON reading_group_members(user_id);
CREATE INDEX IF NOT EXISTS idx_bgs_group ON book_group_shares(group_id);

CREATE TABLE IF NOT EXISTS audiobook_tracks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL,
    chapter_index INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    storage_driver TEXT NOT NULL DEFAULT 'local',
    audio_path TEXT NOT NULL,
    audio_mime TEXT NOT NULL DEFAULT 'audio/mp4',
    audio_filename TEXT NOT NULL DEFAULT '',
    file_size INTEGER NOT NULL DEFAULT 0,
    duration_sec REAL NOT NULL DEFAULT 0.0,
    srt_path TEXT NOT NULL DEFAULT '',
    sync_path TEXT NOT NULL DEFAULT '',
    sync_mode TEXT NOT NULL DEFAULT 'estimated',
    cue_count INTEGER NOT NULL DEFAULT 0,
    match_ratio REAL NOT NULL DEFAULT 0.0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(book_id, chapter_index),
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_audiobook_tracks_book ON audiobook_tracks(book_id, sort_order, chapter_index);
