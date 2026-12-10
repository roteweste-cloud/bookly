-- Bookly – Privates Lesezimmer (MySQL / MariaDB Schema)

CREATE TABLE IF NOT EXISTS settings (
    `key` VARCHAR(100) PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(80) NOT NULL UNIQUE,
    email VARCHAR(190) UNIQUE,
    display_name VARCHAR(120) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL DEFAULT 'reader',
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    can_upload TINYINT(1) NOT NULL DEFAULT 1,
    preferences_json TEXT NOT NULL,
    created_at DATETIME NOT NULL,
    last_login_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS invitations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    note VARCHAR(255) NOT NULL DEFAULT '',
    can_upload TINYINT(1) NOT NULL DEFAULT 1,
    created_by INT NOT NULL,
    used_by INT NULL,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    created_at DATETIME NOT NULL,
    CONSTRAINT fk_inv_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_inv_used_by FOREIGN KEY (used_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS remember_tokens (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    selector VARCHAR(64) NOT NULL UNIQUE,
    token_hash VARCHAR(64) NOT NULL,
    user_agent VARCHAR(255) NOT NULL DEFAULT '',
    expires_at DATETIME NOT NULL,
    created_at DATETIME NOT NULL,
    INDEX idx_remember_tokens_user (user_id),
    CONSTRAINT fk_rem_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_attempts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    ip_address VARCHAR(64) NOT NULL,
    username VARCHAR(80) NOT NULL DEFAULT '',
    attempted_at DATETIME NOT NULL,
    INDEX idx_login_attempts_ip (ip_address, attempted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS books (
    id INT AUTO_INCREMENT PRIMARY KEY,
    uuid VARCHAR(36) NOT NULL UNIQUE,
    owner_id INT NOT NULL,
    format VARCHAR(16) NOT NULL,
    title VARCHAR(255) NOT NULL,
    subtitle VARCHAR(255) NOT NULL DEFAULT '',
    author VARCHAR(255) NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    language VARCHAR(16) NOT NULL DEFAULT 'de',
    series_name VARCHAR(180) NOT NULL DEFAULT '',
    series_index DOUBLE NULL,
    publisher VARCHAR(180) NOT NULL DEFAULT '',
    published_year VARCHAR(16) NOT NULL DEFAULT '',
    isbn VARCHAR(32) NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL,
    visibility VARCHAR(20) NOT NULL DEFAULT 'private',
    share_token VARCHAR(64) NULL UNIQUE,
    cover_type VARCHAR(16) NOT NULL DEFAULT 'auto',
    cover_path VARCHAR(255) NOT NULL DEFAULT '',
    cover_preset VARCHAR(32) NOT NULL DEFAULT 'classic',
    cover_color VARCHAR(32) NOT NULL DEFAULT '',
    chapter_count INT NOT NULL DEFAULT 0,
    word_count INT NOT NULL DEFAULT 0,
    char_count INT NOT NULL DEFAULT 0,
    file_size BIGINT NOT NULL DEFAULT 0,
    original_filename VARCHAR(255) NOT NULL DEFAULT '',
    content_hash VARCHAR(64) NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    INDEX idx_books_owner (owner_id),
    INDEX idx_books_visibility (visibility),
    INDEX idx_books_series (series_name),
    CONSTRAINT fk_books_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS book_shares (
    book_id INT NOT NULL,
    user_id INT NOT NULL,
    created_at DATETIME NOT NULL,
    PRIMARY KEY (book_id, user_id),
    INDEX idx_book_shares_user (user_id),
    CONSTRAINT fk_shares_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE,
    CONSTRAINT fk_shares_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_book_state (
    user_id INT NOT NULL,
    book_id INT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'unread',
    is_favorite TINYINT(1) NOT NULL DEFAULT 0,
    chapter_index INT NOT NULL DEFAULT 0,
    char_offset INT NOT NULL DEFAULT 0,
    pdf_page INT NOT NULL DEFAULT 1,
    progress DOUBLE NOT NULL DEFAULT 0.0,
    last_read_at DATETIME NULL,
    started_at DATETIME NULL,
    finished_at DATETIME NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (user_id, book_id),
    INDEX idx_user_book_state_recent (user_id, last_read_at),
    CONSTRAINT fk_ubs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_ubs_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS highlights (
    id INT AUTO_INCREMENT PRIMARY KEY,
    uuid VARCHAR(36) NOT NULL UNIQUE,
    user_id INT NOT NULL,
    book_id INT NOT NULL,
    chapter_index INT NOT NULL DEFAULT 0,
    start_offset INT NOT NULL DEFAULT 0,
    end_offset INT NOT NULL DEFAULT 0,
    quote_exact TEXT NOT NULL,
    quote_prefix VARCHAR(120) NOT NULL DEFAULT '',
    quote_suffix VARCHAR(120) NOT NULL DEFAULT '',
    color VARCHAR(20) NOT NULL DEFAULT 'sand',
    note TEXT NOT NULL,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    INDEX idx_highlights_user_book (user_id, book_id, chapter_index),
    CONSTRAINT fk_hl_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_hl_book FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
