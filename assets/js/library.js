import { api, apiUrl, closeModal, esc, openModal, state, toast } from './api.js';
import { bindTopbarEvents, navigate, renderTopbar } from './app.js';
import { cacheBookForOffline, getOfflineBookIds, removeBookFromOffline } from './offline.js';
import { cacheAudiobookForOffline, getOfflineAudiobookIds, removeAudiobookFromOffline } from './audiobook-offline.js';
import { mountAudiobookManagerTab } from './audiobook-manager.js';
import { formatDurationHuman } from './audiobook-sync.js';
import { openFeedbackModal } from './feedback.js';
import { openKindleSendModal, openKindleLibrarySyncModal } from './kindle.js';

let currentFilter = 'all';
let currentSort = 'recent';
let groupMode = 'shelf'; // shelf | series | tags
let selectedTags = new Set(); // lowercase tag keys or '__untagged__'
let tagMatchMode = 'or'; // or | and
let searchQuery = '';
let offlineBookIds = new Set();
let offlineAudiobookIds = new Set();
let salonSpark = null;
let salonSparkMode = 'mixed';
let salonJournal = null;

const STANDARD_CATEGORIES = [
    'Krimi', 'Thriller', 'Roman', 'Fantasy', 'Sci-Fi', 'Historisch',
    'Biografie', 'Sachbuch', 'Geschichte', 'Philosophie', 'Psychologie',
    'Wissenschaft', 'Wirtschaft', 'Klassiker', 'Kurzgeschichten',
    'Liebesroman', 'Humor', 'Horror', 'Abenteuer', 'Reise',
    'Kinder & Jugend', 'Lyrik', 'Essay', 'Fachbuch', 'Ratgeber',
    'Amazon', 'KI-generiert',
];

function getKindleOpenUrl(b) {
    const raw = String(b.external_url || '').trim();
    const asin = String(b.external_asin || '').trim();
    if (asin && (
        !raw
        || /^https?:\/\/(?:www\.)?amazon\.[a-z.]+\/(?:dp|gp\/product)\//i.test(raw)
        || /^https?:\/\/read\.amazon\.de\/\?asin=/i.test(raw)
        || raw.includes('/kp/embed')
    )) {
        return `https://lesen.amazon.de/?asin=${encodeURIComponent(asin)}`;
    }
    if (raw) return raw;
    if (asin) return `https://lesen.amazon.de/?asin=${encodeURIComponent(asin)}`;
    return '';
}

function isAmazonBook(b) {
    return b.format === 'kindle'
        || Boolean(b.external_asin)
        || (Array.isArray(b.tags) && b.tags.some(t => String(t).trim().toLowerCase() === 'amazon'));
}

function isAiGeneratedBook(b) {
    return /\bpatrick\s+jung\b/i.test(String(b.author || ''))
        || (Array.isArray(b.tags) && b.tags.some(t => String(t).trim().toLowerCase() === 'ki-generiert'));
}

function collectLibraryTags(books) {
    const counts = new Map();
    const display = new Map();
    let untaggedCount = 0;
    for (const b of books) {
        const tags = Array.isArray(b.tags) ? b.tags.filter(t => String(t).trim() !== '') : [];
        if (tags.length === 0) {
            untaggedCount++;
            continue;
        }
        const seen = new Set();
        for (const raw of tags) {
            const name = String(raw).trim();
            const key = name.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            if (!display.has(key)) display.set(key, name);
            counts.set(key, (counts.get(key) || 0) + 1);
        }
    }
    const list = [...counts.entries()]
        .map(([key, count]) => ({ key, name: display.get(key), count }))
        .sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name, 'de'));
    return { list, display, untaggedCount };
}

function openBookWithTransition(bookId, query = '') {
    const veil = document.createElement('div');
    veil.className = 'book-open-veil';
    document.body.appendChild(veil);
    requestAnimationFrame(() => veil.classList.add('active'));
    setTimeout(() => {
        navigate(`#/read/${bookId}${query}`);
        setTimeout(() => veil.remove(), 180);
    }, 170);
}

function getTimeOfDayGreeting(name) {
    const h = new Date().getHours();
    const n = name ? `, ${name}` : '';
    if (h >= 5 && h < 11) return `Guten Morgen${n} – ein paar ruhige Seiten zum Start?`;
    if (h >= 11 && h < 17) return `Willkommen im Lesezimmer${n}.`;
    if (h >= 17 && h < 22) return `Guten Abend${n} – Zeit zum Eintauchen.`;
    return `Spätabend-Lektüre${n} – das Licht ist gedimmt.`;
}

const LANG_NAMES = {
    de: 'Deutsch', en: 'Englisch', fr: 'Französisch', es: 'Spanisch',
    it: 'Italienisch', nl: 'Niederländisch', pt: 'Portugiesisch',
};

function formatReadingTime(words, progress = 0) {
    if (!words || words <= 0) return '';
    const totalMin = Math.max(1, Math.round(words / 230));
    const fmt = (m) => {
        if (m < 60) return `${m} Min.`;
        const h = Math.floor(m / 60);
        const r = m % 60;
        return r > 0 ? `${h} Std. ${r} Min.` : `${h} Std.`;
    };
    if (progress > 0.02 && progress < 0.99) {
        const remMin = Math.max(1, Math.round(totalMin * (1 - progress)));
        return `noch ca. ${fmt(remMin)}`;
    }
    return `ca. ${fmt(totalMin)}`;
}

function formatFileSize(bytes) {
    if (!bytes || bytes <= 0) return '–';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateDe(iso) {
    if (!iso) return '–';
    const d = new Date(iso.replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatLanguage(code) {
    const k = String(code || '').toLowerCase().slice(0, 2);
    return LANG_NAMES[k] || (code ? String(code).toUpperCase() : '–');
}

function formatVisibility(b) {
    if (b.has_share_link) return 'Öffentlicher Link aktiv';
    if (b.visibility === 'all') return 'Alle Mitglieder';
    if (b.visibility === 'selected') {
        const parts = [];
        if (b.share_group_names && b.share_group_names.length) {
            parts.push(b.share_group_names.join(', '));
        }
        if (b.share_user_count > 0) {
            parts.push(`${b.share_user_count} ${b.share_user_count === 1 ? 'Person' : 'Personen'}`);
        }
        return parts.length ? `Geteilt (${parts.join(' · ')})` : 'Ausgewählte Mitglieder';
    }
    return 'Privat';
}

const COVER_COLORS = [
    { key: 'terracotta', hex: '#8C4A32' },
    { key: 'sage', hex: '#496354' },
    { key: 'navy', hex: '#27384C' },
    { key: 'ochre', hex: '#9B6E35' },
    { key: 'burgundy', hex: '#5C2C35' },
    { key: 'slate', hex: '#3E4752' },
    { key: 'olive', hex: '#585B3C' },
    { key: 'plum', hex: '#4B3A52' },
];

export async function renderLibrary(container) {
    container.innerHTML = renderTopbar({
        active: 'library',
        searchValue: searchQuery,
        onSearch: (val) => { searchQuery = val; paintLibraryBody(container); },
        onAddBook: () => openAddBookModal(container),
    }) + `<main class="page-container" id="library-main"><div style="color:var(--ink-muted)">Bibliothek wird geladen…</div></main>`;

    bindTopbarEvents({
        active: 'library',
        onSearch: (val) => { searchQuery = val; paintLibraryBody(container); },
        onAddBook: () => openAddBookModal(container),
    });

    salonSparkMode = state.user?.preferences?.spark_mode || 'mixed';
    try {
        const [res, offIds, offAudioIds, sparkRes, jData] = await Promise.all([
            api('/api/books'),
            getOfflineBookIds().catch(() => new Set()),
            getOfflineAudiobookIds().catch(() => new Set()),
            api(`/api/spark?mode=${encodeURIComponent(salonSparkMode)}`).catch(() => ({ spark: null })),
            api('/api/journal').catch(() => null),
        ]);
        state.books = res.books || [];
        offlineBookIds = offIds;
        offlineAudiobookIds = offAudioIds;
        salonSpark = sparkRes?.spark || null;
        salonJournal = jData;
    } catch (err) {
        toast(err.message);
        return;
    }

    paintLibraryBody(container);
}

function getFilteredBooks() {
    const q = searchQuery.trim().toLowerCase();
    let list = state.books.filter(b => {
        if (currentFilter === 'reading' && b.state.status !== 'reading') return false;
        if (currentFilter === 'unread' && b.state.status !== 'unread') return false;
        if (currentFilter === 'finished' && b.state.status !== 'finished') return false;
        if (currentFilter === 'favorites' && !b.state.is_favorite) return false;
        if (currentFilter === 'audiobooks' && !b.has_audiobook) return false;
        if (currentFilter === 'private' && (b.visibility !== 'private' || b.has_share_link)) return false;
        if (currentFilter === 'shared' && b.visibility === 'private' && !b.has_share_link) return false;
        if (selectedTags.size > 0) {
            const bookTagKeys = new Set((b.tags || []).map(t => String(t).trim().toLowerCase()).filter(Boolean));
            const wantsUntagged = selectedTags.has('__untagged__');
            const concreteTags = [...selectedTags].filter(k => k !== '__untagged__');
            if (tagMatchMode === 'and') {
                if (wantsUntagged && bookTagKeys.size > 0) return false;
                for (const tk of concreteTags) {
                    if (!bookTagKeys.has(tk)) return false;
                }
            } else {
                const matchUntagged = wantsUntagged && bookTagKeys.size === 0;
                const matchTag = concreteTags.some(tk => bookTagKeys.has(tk));
                if (!matchUntagged && !matchTag) return false;
            }
        }
        if (q) {
            const hay = `${b.title} ${b.author} ${b.series_name} ${(b.tags || []).join(' ')}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });

    list.sort((a, b) => {
        if (currentSort === 'title') return a.title.localeCompare(b.title, 'de');
        if (currentSort === 'author') return (a.author || 'zzz').localeCompare(b.author || 'zzz', 'de');
        if (currentSort === 'newest') return b.created_at.localeCompare(a.created_at);
        const ra = a.state.last_read_at || a.created_at;
        const rb = b.state.last_read_at || b.created_at;
        return rb.localeCompare(ra);
    });
    return list;
}

function paintLibraryBody(container) {
    const main = container.querySelector('#library-main');
    if (!main) return;

    // „Gerade aufgeschlagen“-Buch bestimmen
    const readingBooks = state.books
        .filter(b => b.state.status === 'reading' || b.state.last_read_at)
        .sort((a, b) => (b.state.last_read_at || '').localeCompare(a.state.last_read_at || ''));
    const heroBook = (!searchQuery && currentFilter === 'all' && selectedTags.size === 0) ? (readingBooks[0] || state.books[0] || null) : null;

    const books = getFilteredBooks();
    const tagInfo = collectLibraryTags(state.books);

    let heroHtml = '';
    if (heroBook) {
        const pct = Math.round((heroBook.state.progress || 0) * 100);
        const maxPct = Math.round(Math.max(heroBook.state.max_progress || 0, heroBook.state.progress || 0) * 100);
        const isStarted = heroBook.state.last_read_at || pct > 0 || maxPct > 0;
        const readTime = formatReadingTime(heroBook.word_count, heroBook.state.progress || 0);
        heroHtml = `
            <section class="hero-stage">
                <div class="hero-cover-wrap book-3d" data-book-dossier="${heroBook.id}" title="Buchdetails anzeigen">
                    <span class="hero-ribbon" aria-hidden="true"></span>
                    <div class="book-cover-frame">
                        <img src="${esc(heroBook.cover_url)}" alt="${esc(heroBook.title)}">
                    </div>
                </div>
                <div class="hero-body">
                    <div class="hero-eyebrow">${isStarted ? 'Gerade aufgeschlagen' : 'Bereit zum Lesen'}</div>
                    <h1 class="hero-title">${esc(heroBook.title)}</h1>
                    <p class="hero-author">
                        ${esc(heroBook.author || 'Unbekannter Autor')}
                        ${heroBook.series_name ? ` · ${esc(heroBook.series_name)}${heroBook.series_index ? ' #' + heroBook.series_index : ''}` : ''}
                    </p>
                    <div class="hero-progress-wrap">
                        <div class="hero-progress-meta">
                            <span>${heroBook.format === 'pdf' ? `PDF · Seite ${heroBook.state.pdf_page}` : (heroBook.chapter_count ? `Kapitel ${(heroBook.state.chapter_index || 0) + 1} von ${heroBook.chapter_count}` : 'Bereit')}${readTime ? ` · ${readTime}` : ''}</span>
                            <span>${pct} %${maxPct > pct + 1 ? ` · Max ${maxPct} %` : ''}</span>
                        </div>
                        <div class="progress-track">
                            ${maxPct > pct + 1 ? `<div class="progress-fill-max" style="width:${maxPct}%"></div>` : ''}
                            <div class="progress-fill" style="width:${pct}%"></div>
                        </div>
                    </div>
                    <div class="hero-actions">
                        ${heroBook.format === 'kindle' ? `
                            ${getKindleOpenUrl(heroBook) ? `<a class="btn btn-primary" href="${esc(getKindleOpenUrl(heroBook))}" target="_blank" rel="noopener">${isStarted ? 'Weiterlesen (Amazon ↗)' : 'Jetzt aufschlagen (Amazon ↗)'}</a>` : `<button class="btn btn-primary" data-book-dossier="${heroBook.id}">Details &amp; Link</button>`}
                        ` : (heroBook.has_audiobook ? `
                            <button class="btn ${heroBook.state.last_mode === 'listen' ? '' : 'btn-primary'}" data-open-book="${heroBook.id}">
                                📖 ${isStarted ? 'Weiterlesen' : 'Lesen'}
                            </button>
                            <button class="btn ${heroBook.state.last_mode === 'listen' ? 'btn-primary' : ''}" data-open-audio="${heroBook.id}">
                                🎧 ${isStarted ? 'Weiterhören' : 'Hörbuch'}
                            </button>
                        ` : `
                            <button class="btn btn-primary" data-open-book="${heroBook.id}">
                                ${isStarted ? 'Weiterlesen' : 'Jetzt aufschlagen'}
                            </button>
                        `)}
                        <button class="btn" data-book-dossier="${heroBook.id}">Details</button>
                        ${heroBook.can_edit ? `<button class="btn btn-ghost hero-share-btn" data-share-book="${heroBook.id}">Teilen</button>` : ''}
                    </div>
                </div>
            </section>
        `;
    }

    const filters = [
        ['all', 'Alle'],
        ['reading', 'Lese ich'],
        ['unread', 'Ungelesen'],
        ['finished', 'Beendet'],
        ['favorites', '★ Favoriten'],
        ['audiobooks', '🎧 Hörbücher'],
        ['private', 'Privat'],
        ['shared', 'Geteilt'],
    ];

    let contentHtml = '';
    if (books.length === 0) {
        contentHtml = `
            <div class="empty-state">
                <h2>${state.books.length === 0 ? 'Dein privates Lesezimmer ist noch leer' : 'Keine Bücher für diesen Filter'}</h2>
                <p>${state.books.length === 0 ? 'Lade dein erstes EPUB, Markdown-Buch, MD-ZIP oder PDF hoch – oder füge direkt einen Text ein.' : 'Passe Filter oder Suche an.'}</p>
                ${state.books.length === 0 && (state.user.can_upload || state.user.role === 'admin') ? `
                    <button class="btn btn-primary" id="empty-add-book" style="margin-top:12px">+ Erstes Buch hinzufügen</button>
                ` : ''}
            </div>
        `;
    } else if (groupMode === 'series') {
        const groups = new Map();
        for (const b of books) {
            const key = b.series_name ? b.series_name : 'Einzeltitel';
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(b);
        }
        for (const [series, items] of groups.entries()) {
            if (series !== 'Einzeltitel') {
                items.sort((a, b) => (a.series_index ?? 9999) - (b.series_index ?? 9999));
            }
            contentHtml += `
                <section class="series-section">
                    <h2 class="series-heading">${esc(series)} <span>${items.length} ${items.length === 1 ? 'Band' : 'Bände'}</span></h2>
                    <div class="books-grid">${items.map(renderBookCard).join('')}</div>
                </section>
            `;
        }
    } else if (groupMode === 'tags') {
        const groups = new Map();
        const untagged = [];
        for (const b of books) {
            const bTags = (b.tags || []).map(t => String(t).trim()).filter(Boolean);
            if (bTags.length === 0) {
                untagged.push(b);
            } else {
                const seen = new Set();
                for (const t of bTags) {
                    const key = t.toLowerCase();
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const label = tagInfo.display.get(key) || t;
                    if (!groups.has(label)) groups.set(label, []);
                    groups.get(label).push(b);
                }
            }
        }
        const sortedGroups = [...groups.entries()].sort((a, b) => (b[1].length - a[1].length) || a[0].localeCompare(b[0], 'de'));
        for (const [cat, items] of sortedGroups) {
            contentHtml += `
                <section class="series-section">
                    <h2 class="series-heading">${esc(cat)} <span>${items.length} ${items.length === 1 ? 'Buch' : 'Bücher'}</span></h2>
                    <div class="books-grid">${items.map(renderBookCard).join('')}</div>
                </section>
            `;
        }
        if (untagged.length > 0) {
            contentHtml += `
                <section class="series-section">
                    <h2 class="series-heading">Ohne Kategorie <span>${untagged.length} ${untagged.length === 1 ? 'Buch' : 'Bücher'}</span></h2>
                    <div class="books-grid">${untagged.map(renderBookCard).join('')}</div>
                </section>
            `;
        }
    } else {
        contentHtml = `<div class="books-grid">${books.map(renderBookCard).join('')}</div>`;
    }

    let greetingHtml = '';
    if (!searchQuery && currentFilter === 'all' && selectedTags.size === 0 && state.user) {
        const todayMin = salonJournal?.today_minutes ?? 0;
        const goalMin = salonJournal?.daily_goal_min ?? 15;
        greetingHtml = `
            <div class="salon-greeting-bar">
                <span class="salon-greeting-text">${esc(getTimeOfDayGreeting(state.user.display_name))}</span>
                <a class="salon-goal-pill" href="#/journal" title="Lese-Tagebuch öffnen">
                    <span>Heute: <strong>${todayMin} / ${goalMin} Min.</strong></span>
                </a>
            </div>
        `;
    }

    let sparkHtml = '';
    if (!searchQuery && currentFilter === 'all' && selectedTags.size === 0 && salonSpark) {
        const isTeaser = salonSpark.kind === 'teaser';
        const eyebrow = isTeaser
            ? 'Ausblick · Kommendes Kapitel'
            : 'Funken aus deiner Bibliothek';
        const openQuery = (!isTeaser && salonSpark.chapter_index !== undefined)
            ? `?ch=${salonSpark.chapter_index}&off=${salonSpark.start_offset || 0}`
            : '';
        sparkHtml = `
            <section class="spark-card ${isTeaser ? 'is-teaser' : ''}" id="salon-spark">
                <div class="spark-header">
                    <div class="hero-eyebrow" style="margin:0">${eyebrow}</div>
                    <div class="spark-mode-pills" role="group" aria-label="Funken-Modus">
                        <button class="spark-mode-btn ${salonSparkMode === 'highlights' ? 'active' : ''}" data-spark-mode="highlights" type="button">Zitate</button>
                        <button class="spark-mode-btn ${salonSparkMode === 'teaser' ? 'active' : ''}" data-spark-mode="teaser" type="button">Ausblick</button>
                        <button class="spark-mode-btn ${salonSparkMode === 'mixed' ? 'active' : ''}" data-spark-mode="mixed" type="button">Mix</button>
                    </div>
                </div>
                <p class="spark-quote">„${esc(salonSpark.quote_exact)}“</p>
                <div class="spark-footer">
                    <div class="spark-meta">
                        <strong>${esc(salonSpark.book_title)}</strong>${salonSpark.book_author ? ` · ${esc(salonSpark.book_author)}` : ''}${salonSpark.chapter_title ? ` · <span>${esc(salonSpark.chapter_title)}${isTeaser ? ' (kommt als Nächstes)' : ''}</span>` : ''}
                    </div>
                    <div class="spark-actions">
                        <button class="btn btn-ghost btn-sm" id="btn-next-spark" type="button" title="Neuen Funken ziehen">↻ Neuer Funke</button>
                        <button class="btn btn-sm" data-open-spark-book="${salonSpark.book_id}" data-open-spark-q="${esc(openQuery)}" type="button">${isTeaser ? 'Weiterlesen →' : 'Öffnen'}</button>
                    </div>
                </div>
            </section>
        `;
    }

    const canManageTags = state.user && (state.user.role === 'admin' || state.user.can_upload);
    const activeTagChipsHtml = selectedTags.size > 0 ? `
        <div class="active-tag-bar">
            <span style="font-size:12px;color:var(--ink-muted)">Aktive Kategorien${selectedTags.size >= 2 ? ` (${tagMatchMode === 'and' ? 'UND' : 'ODER'})` : ''}:</span>
            ${[...selectedTags].map(k => {
                const label = k === '__untagged__' ? 'Ohne Kategorie' : (tagInfo.display.get(k) || k);
                return `<button class="active-tag-chip" data-remove-tag="${esc(k)}" type="button">${esc(label)} ✕</button>`;
            }).join('')}
            <button class="btn btn-ghost btn-sm" id="btn-clear-tags-bar" type="button" style="font-size:12px">Zurücksetzen</button>
        </div>
    ` : '';

    main.innerHTML = `
        ${greetingHtml}
        ${heroHtml}
        ${sparkHtml}
        <div class="library-toolbar">
            <div class="filter-pills">
                ${filters.map(([k, label]) => `
                    <button class="pill ${currentFilter === k ? 'active' : ''}" data-filter="${k}">${label}</button>
                `).join('')}
            </div>
            <div class="toolbar-right">
                <div class="tag-filter-wrap">
                    <button class="pill ${selectedTags.size > 0 ? 'active' : ''}" id="btn-tag-filter-toggle" type="button">
                        Kategorien${selectedTags.size > 0 ? ` (${selectedTags.size})` : ''} ▾
                    </button>
                    <div class="tag-popover" id="tag-filter-popover" hidden>
                        <div class="tag-popover-head">
                            <strong style="font-size:13px">Nach Kategorie / Tag filtern</strong>
                            ${selectedTags.size >= 2 ? `
                                <div class="tag-popover-mode">
                                    <button class="tag-quick-chip ${tagMatchMode === 'or' ? 'active' : ''}" data-tag-mode="or" type="button" title="Mindestens ein gewähltes Tag">ODER</button>
                                    <button class="tag-quick-chip ${tagMatchMode === 'and' ? 'active' : ''}" data-tag-mode="and" type="button" title="Alle gewählten Tags gleichzeitig">UND</button>
                                </div>
                            ` : ''}
                        </div>
                        <input class="input" id="tag-popover-search" placeholder="Kategorie suchen…" style="padding:6px 10px;font-size:13px">
                        <div class="tag-popover-list" id="tag-popover-list">
                            ${tagInfo.list.length === 0 && tagInfo.untaggedCount === 0
                                ? '<div style="font-size:12.5px;color:var(--ink-muted);padding:6px">Noch keine Tags vorhanden.</div>'
                                : tagInfo.list.map(t => `
                                    <div class="tag-popover-item" data-tag-row="${esc(t.key)}">
                                        <label>
                                            <input type="checkbox" data-toggle-tag="${esc(t.key)}" ${selectedTags.has(t.key) ? 'checked' : ''}>
                                            <span>${esc(t.name)}</span>
                                        </label>
                                        <span class="tag-popover-count">${t.count}</span>
                                    </div>
                                `).join('')}
                            ${tagInfo.untaggedCount > 0 ? `
                                <div class="tag-popover-item" data-tag-row="__untagged__" style="border-top:1px solid var(--border);margin-top:4px;padding-top:8px">
                                    <label>
                                        <input type="checkbox" data-toggle-tag="__untagged__" ${selectedTags.has('__untagged__') ? 'checked' : ''}>
                                        <span style="color:var(--ink-muted)">Ohne Kategorie</span>
                                    </label>
                                    <span class="tag-popover-count">${tagInfo.untaggedCount}</span>
                                </div>
                            ` : ''}
                        </div>
                        <div class="tag-popover-footer">
                            <button class="btn btn-ghost btn-sm" id="btn-clear-tags-pop" type="button" ${selectedTags.size === 0 ? 'disabled' : ''}>Zurücksetzen</button>
                            ${canManageTags ? `<button class="btn btn-sm" id="btn-open-autocat" type="button">Auto-Kategorisieren</button>` : ''}
                        </div>
                    </div>
                </div>
                <select class="select" id="lib-group-select" aria-label="Ansicht gruppieren">
                    <option value="shelf" ${groupMode === 'shelf' ? 'selected' : ''}>Ansicht: Regal</option>
                    <option value="series" ${groupMode === 'series' ? 'selected' : ''}>Nach Reihen</option>
                    <option value="tags" ${groupMode === 'tags' ? 'selected' : ''}>Nach Kategorien</option>
                </select>
                <select class="select" id="lib-sort-select" aria-label="Sortierung">
                    <option value="recent" ${currentSort === 'recent' ? 'selected' : ''}>Zuletzt gelesen</option>
                    <option value="newest" ${currentSort === 'newest' ? 'selected' : ''}>Zuletzt hinzugefügt</option>
                    <option value="title" ${currentSort === 'title' ? 'selected' : ''}>Titel (A–Z)</option>
                    <option value="author" ${currentSort === 'author' ? 'selected' : ''}>Autor (A–Z)</option>
                </select>
            </div>
        </div>
        ${activeTagChipsHtml}
        ${contentHtml}
    `;

    main.querySelectorAll('[data-filter]').forEach(btn => btn.addEventListener('click', () => {
        currentFilter = btn.dataset.filter;
        paintLibraryBody(container);
    }));
    main.querySelector('#lib-group-select')?.addEventListener('change', (e) => {
        groupMode = e.target.value;
        paintLibraryBody(container);
    });
    main.querySelector('#lib-sort-select')?.addEventListener('change', (e) => {
        currentSort = e.target.value;
        paintLibraryBody(container);
    });

    // Kategorien-Popover steuern
    const tagBtn = main.querySelector('#btn-tag-filter-toggle');
    const tagPop = main.querySelector('#tag-filter-popover');
    if (tagBtn && tagPop) {
        tagBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            tagPop.hidden = !tagPop.hidden;
            if (!tagPop.hidden) {
                main.querySelector('#tag-popover-search')?.focus();
            }
        });
        tagPop.addEventListener('click', (e) => e.stopPropagation());
        const closeTagPop = (e) => {
            if (!e.target.closest('.tag-filter-wrap')) {
                const p = document.getElementById('tag-filter-popover');
                if (p) p.hidden = true;
            }
        };
        if (window.__booklyCloseTagPop) {
            document.removeEventListener('click', window.__booklyCloseTagPop);
        }
        window.__booklyCloseTagPop = closeTagPop;
        document.addEventListener('click', closeTagPop);

        main.querySelector('#tag-popover-search')?.addEventListener('input', (e) => {
            const q = e.target.value.trim().toLowerCase();
            tagPop.querySelectorAll('[data-tag-row]').forEach(row => {
                const text = row.textContent.toLowerCase();
                row.style.display = (!q || text.includes(q)) ? 'flex' : 'none';
            });
        });

        tagPop.querySelectorAll('[data-toggle-tag]').forEach(cb => cb.addEventListener('change', () => {
            const key = cb.dataset.toggleTag;
            if (cb.checked) selectedTags.add(key);
            else selectedTags.delete(key);
            paintLibraryBody(container);
            // Popover nach Mehrfachauswahl offen halten
            const nextPop = container.querySelector('#tag-filter-popover');
            if (nextPop) nextPop.hidden = false;
        }));

        tagPop.querySelectorAll('[data-tag-mode]').forEach(btn => btn.addEventListener('click', () => {
            tagMatchMode = btn.dataset.tagMode;
            paintLibraryBody(container);
            const nextPop = container.querySelector('#tag-filter-popover');
            if (nextPop) nextPop.hidden = false;
        }));

        tagPop.querySelector('#btn-clear-tags-pop')?.addEventListener('click', () => {
            selectedTags.clear();
            paintLibraryBody(container);
        });

        tagPop.querySelector('#btn-open-autocat')?.addEventListener('click', () => {
            tagPop.hidden = true;
            openAutoCategorizeModal(container);
        });
    }

    main.querySelectorAll('[data-remove-tag]').forEach(btn => btn.addEventListener('click', () => {
        selectedTags.delete(btn.dataset.removeTag);
        paintLibraryBody(container);
    }));
    main.querySelector('#btn-clear-tags-bar')?.addEventListener('click', () => {
        selectedTags.clear();
        paintLibraryBody(container);
    });
    main.querySelector('#empty-add-book')?.addEventListener('click', () => openAddBookModal(container));

    const fetchFreshSpark = async (mode = salonSparkMode) => {
        try {
            const ex = salonSpark?.spark_key ? `&exclude=${encodeURIComponent(salonSpark.spark_key)}` : '';
            const res = await api(`/api/spark?mode=${encodeURIComponent(mode)}${ex}`);
            if (res?.spark) {
                salonSpark = res.spark;
                paintLibraryBody(container);
            } else {
                toast('Noch keine passenden Zitate oder Kapitel gefunden.');
            }
        } catch { /* silent */ }
    };

    main.querySelector('#btn-next-spark')?.addEventListener('click', () => fetchFreshSpark(salonSparkMode));
    main.querySelectorAll('[data-spark-mode]').forEach(btn => btn.addEventListener('click', async () => {
        const nextMode = btn.dataset.sparkMode;
        salonSparkMode = nextMode;
        if (state.user) {
            state.user.preferences = { ...(state.user.preferences || {}), spark_mode: nextMode };
            api('/api/user/preferences', { method: 'PUT', body: { spark_mode: nextMode } }).catch(() => {});
        }
        await fetchFreshSpark(nextMode);
    }));
    main.querySelectorAll('[data-open-spark-book]').forEach(el => el.addEventListener('click', () => {
        openBookWithTransition(el.dataset.openSparkBook, el.dataset.openSparkQ || '');
    }));

    main.querySelectorAll('[data-open-book]').forEach(el => el.addEventListener('click', (e) => {
        e.stopPropagation();
        openBookWithTransition(el.dataset.openBook);
    }));
    main.querySelectorAll('[data-open-audio]').forEach(el => el.addEventListener('click', (e) => {
        e.stopPropagation();
        openBookWithTransition(el.dataset.openAudio, '?mode=listen');
    }));
    main.querySelectorAll('[data-book-dossier]').forEach(el => el.addEventListener('click', (e) => {
        e.stopPropagation();
        const book = state.books.find(b => b.id === parseInt(el.dataset.bookDossier, 10));
        if (book) openBookDetailsModal(book, container, 'overview');
    }));
    main.querySelectorAll('[data-edit-book]').forEach(el => el.addEventListener('click', (e) => {
        e.stopPropagation();
        const book = state.books.find(b => b.id === parseInt(el.dataset.editBook, 10));
        if (book) openBookDetailsModal(book, container, 'overview');
    }));
    main.querySelectorAll('[data-share-book]').forEach(el => el.addEventListener('click', (e) => {
        e.stopPropagation();
        const book = state.books.find(b => b.id === parseInt(el.dataset.shareBook, 10));
        if (book) openBookDetailsModal(book, container, 'share');
    }));
}

function renderBookCard(b) {
    const pct = Math.round((b.state.progress || 0) * 100);
    const maxPct = Math.round(Math.max(b.state.max_progress || 0, b.state.progress || 0) * 100);
    const fmtLabel = b.format === 'mdzip' ? 'MD·ZIP' : (b.format === 'kindle' ? 'AMAZON' : b.format.toUpperCase());
    const isFinished = b.state.status === 'finished';
    const timeShort = b.word_count ? formatReadingTime(b.word_count, 0) : '';
    const isAmazon = isAmazonBook(b);
    const isAi = isAiGeneratedBook(b);

    return `
        <article class="book-card">
            <div class="book-card-stage" data-book-dossier="${b.id}">
                <div class="book-card-cover-wrap book-3d">
                    <div class="book-cover-frame">
                        <img src="${esc(b.cover_url)}" alt="${esc(b.title)}" loading="lazy">
                    </div>
                    <div class="book-card-badges">
                        ${b.state.is_favorite ? '<span class="mini-badge" title="Favorit">★</span>' : ''}
                        ${isFinished ? '<span class="mini-badge mini-badge-done" title="Beendet">✓</span>' : ''}
                        ${b.has_audiobook ? `<span class="mini-badge mini-badge-audio" title="Hörbuch verfügbar${b.audio_total_duration_sec ? ' (' + formatDurationHuman(b.audio_total_duration_sec) + ')' : ''}">🎧</span>` : ''}
                        ${isAmazon ? '<span class="mini-badge mini-badge-amazon" title="Amazon Kindle-Buch">Amazon</span>' : ''}
                        ${isAi ? '<span class="mini-badge mini-badge-ai" title="KI-generierter Inhalt">KI</span>' : ''}
                    </div>
                </div>
                <div class="book-shelf-ledge" aria-hidden="true"></div>
            </div>
            <div class="book-card-progress">
                ${maxPct > pct + 1 ? `<span class="book-card-progress-max" style="width:${maxPct}%"></span>` : ''}
                <span style="width:${pct}%"></span>
            </div>
            <h3 class="book-card-title" data-book-dossier="${b.id}" title="${esc(b.title)}">${esc(b.title)}</h3>
            <p class="book-card-author">${esc(b.author || 'Unbekannter Autor')}</p>
            ${b.has_audiobook ? `
                <div class="book-card-mode-bar">
                    <button class="book-card-mode-btn" data-open-book="${b.id}" type="button" title="Normal lesen">📖 Lesen</button>
                    <button class="book-card-mode-btn is-audio" data-open-audio="${b.id}" type="button" title="Als Hörbuch hören">🎧 Hören</button>
                </div>
            ` : ''}
            <div class="book-card-meta">
                <span>${fmtLabel}${b.has_audiobook && b.audio_total_duration_sec ? ` · 🎧 ${formatDurationHuman(b.audio_total_duration_sec)}` : (pct > 0 ? ` · ${pct}%` : (timeShort ? ` · ${timeShort}` : ''))}</span>
                <button class="book-card-menu-btn" data-edit-book="${b.id}" title="Buchdetails, Cover & Teilen">•••</button>
            </div>
        </article>
    `;
}

/* ==========================================================================
   Modal: Buch hinzufügen (Upload, Markdown, Kindle-Katalog & My Clippings)
   ========================================================================== */
function openAddBookModal(container) {
    const defVis = state.defaultUploadVisibility || 'private';
    const quickGenres = STANDARD_CATEGORIES.slice(0, 12);

    openModal(`
        <div class="modal-header">
            <h2 class="modal-title">Buch hinzufügen</h2>
            <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
        </div>
        <div class="modal-tabs">
            <button class="modal-tab active" data-tab="upload">Datei hochladen</button>
            <button class="modal-tab" data-tab="paste">Markdown einfügen</button>
            <button class="modal-tab" data-tab="kindle">Kindle / Extern</button>
            <button class="modal-tab" data-tab="clippings">Kindle-Markierungen</button>
        </div>

        <div id="shared-upload-options" class="upload-options-box">
            <div class="field-row" style="margin-bottom:8px">
                <div class="field" style="margin:0">
                    <label>Sichtbarkeit</label>
                    <select class="select" id="add-visibility">
                        <option value="private" ${defVis === 'private' ? 'selected' : ''}>Privat (nur ich)</option>
                        <option value="selected">Ausgewählte Personen / Lesekreise</option>
                        <option value="all" ${defVis === 'all' ? 'selected' : ''}>Alle Mitglieder</option>
                    </select>
                </div>
                <div class="field" style="margin:0">
                    <label>Kategorien / Tags (kommagetrennt)</label>
                    <input class="input" id="add-tags-input" placeholder="z. B. Krimi, Thriller">
                </div>
            </div>
            <div class="tag-quick-chips" id="add-quick-genres">
                ${quickGenres.map(g => `<button type="button" class="tag-quick-chip" data-quick-genre="${esc(g)}">+ ${esc(g)}</button>`).join('')}
            </div>
            <div id="add-selected-targets" style="display:none;margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">
                <div style="font-size:12.5px;color:var(--ink-muted)">Freigabe-Ziele werden geladen…</div>
            </div>
        </div>

        <div id="tab-upload" style="margin-top:14px">
            <div class="dropzone" id="book-dropzone">
                <p style="margin:0 0 6px;font-weight:500">DRM-freies EPUB, Markdown (.md), MD-ZIP (.zip) oder PDF hier ablegen</p>
                <p style="margin:0;font-size:13px;color:var(--ink-muted)">oder klicken, um eine Datei auszuwählen</p>
                <input type="file" id="book-file-input" accept=".epub,.md,.markdown,.txt,.zip,.pdf" hidden>
            </div>
            <p id="upload-status" style="font-size:13px;color:var(--ink-muted);margin-top:12px"></p>
        </div>

        <div id="tab-paste" style="display:none;margin-top:14px">
            <form id="paste-md-form">
                <div class="field">
                    <label>Titel (optional, wird sonst aus Frontmatter / # Überschrift gelesen)</label>
                    <input class="input" name="title" placeholder="z. B. Die Kunst des langsamen Lesens">
                </div>
                <div class="field">
                    <label>Markdown-Inhalt (inkl. optionalem YAML-Frontmatter)</label>
                    <textarea class="textarea" name="markdown" style="min-height:200px;font-family:var(--font-mono);font-size:13px" placeholder="---\ntitle: Mein Buch\nauthor: Autor\n---\n\n# Kapitel 1\n\nEs war einmal..." required></textarea>
                </div>
                <div class="modal-footer">
                    <button class="btn btn-primary" type="submit">Buch erstellen</button>
                </div>
            </form>
        </div>

        <div id="tab-kindle" style="display:none;margin-top:14px">
            <div class="kindle-warn" style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
                <div>
                    <strong>Ganze Amazon-Kindle-Bibliothek verknüpfen</strong><br>
                    Übernehme alle deine gekauften Kindle-Bücher (inkl. Cover &amp; ASIN) direkt aus <code>lesen.amazon.de</code> – ohne Lesezeichen oder Konsole.
                </div>
                <button class="btn btn-primary btn-sm" id="btn-open-amazon-sync" type="button">Amazon-Bibliothek synchronisieren</button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
                <input class="input" id="kindle-search-q" style="flex:1;min-width:160px" placeholder="Buchtitel oder ISBN suchen…">
                <input class="input" id="kindle-search-author" style="width:150px" placeholder="Autor (optional)">
                <button class="btn btn-sm" id="btn-kindle-search" type="button">Suchen</button>
            </div>
            <div id="kindle-search-results" class="meta-results" style="margin-bottom:12px"></div>
            <form id="kindle-catalog-form">
                <input type="hidden" name="cover_url" id="kc-cover-url">
                <input type="hidden" name="publisher" id="kc-publisher">
                <input type="hidden" name="published_year" id="kc-year">
                <input type="hidden" name="isbn" id="kc-isbn">
                <input type="hidden" name="language" id="kc-lang" value="de">
                <div class="field-row">
                    <div class="field"><label>Titel *</label><input class="input" name="title" id="kc-title" required></div>
                    <div class="field"><label>Autor</label><input class="input" name="author" id="kc-author"></div>
                </div>
                <div class="field-row">
                    <div class="field"><label>Amazon ASIN oder Produkt-URL (optional)</label><input class="input" name="external_asin" id="kc-asin" placeholder="z. B. B08XYZ1234 oder https://amazon.de/dp/…"></div>
                    <div class="field"><label>Direkter Kindle-/Web-Link (optional)</label><input class="input" name="external_url" id="kc-url" placeholder="Wird aus ASIN automatisch erzeugt"></div>
                </div>
                <div class="field"><label>Beschreibung (optional)</label><textarea class="textarea" name="description" id="kc-desc" style="min-height:70px"></textarea></div>
                <div class="modal-footer">
                    <button class="btn btn-primary" type="submit">Als Kindle-Buch ins Regal stellen</button>
                </div>
            </form>
        </div>

        <div id="tab-clippings" style="display:none;margin-top:14px">
            <p style="font-size:13.5px;color:var(--ink-muted);margin-top:0">
                Lade deine unverschlüsselte <code>My Clippings.txt</code> vom Kindle hoch (liegt im Ordner <code>documents/</code> auf dem Kindle). Markierungen &amp; Notizen werden zugeordnet; fehlende Bücher können direkt als Kindle-Katalog-Einträge angelegt werden.
            </p>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <input type="file" id="clippings-file-inp" accept=".txt" class="input" style="flex:1">
                <button class="btn btn-sm" id="btn-clippings-preview" type="button">Vorschau laden</button>
            </div>
            <div id="clippings-preview-area"></div>
        </div>
    `, {
        wide: true,
        async onMount(modal) {
            modal.querySelector('#m-close').onclick = closeModal;

            const visEl = modal.querySelector('#add-visibility');
            const tagsEl = modal.querySelector('#add-tags-input');
            const targetsBox = modal.querySelector('#add-selected-targets');
            const sharedOptBox = modal.querySelector('#shared-upload-options');

            const getSelectedTagArray = () => String(tagsEl.value || '').split(',').map(s => s.trim()).filter(Boolean);
            const syncQuickChips = () => {
                const cur = new Set(getSelectedTagArray().map(t => t.toLowerCase()));
                modal.querySelectorAll('[data-quick-genre]').forEach(btn => {
                    btn.classList.toggle('active', cur.has(btn.dataset.quickGenre.toLowerCase()));
                });
            };
            tagsEl.addEventListener('input', syncQuickChips);
            modal.querySelectorAll('[data-quick-genre]').forEach(btn => btn.addEventListener('click', () => {
                const g = btn.dataset.quickGenre;
                const list = getSelectedTagArray();
                const idx = list.findIndex(x => x.toLowerCase() === g.toLowerCase());
                if (idx >= 0) list.splice(idx, 1);
                else list.push(g);
                tagsEl.value = list.join(', ');
                syncQuickChips();
            }));

            const getSharePayload = () => ({
                visibility: visEl.value,
                tags: getSelectedTagArray(),
                share_user_ids: [...modal.querySelectorAll('input[name="add_share_uid"]:checked')].map(i => parseInt(i.value, 10)),
                share_group_ids: [...modal.querySelectorAll('input[name="add_share_gid"]:checked')].map(i => parseInt(i.value, 10)),
            });

            visEl.addEventListener('change', () => {
                targetsBox.style.display = visEl.value === 'selected' ? 'block' : 'none';
            });

            // Freigabe-Ziele (Lesekreise + Mitglieder) vorladen
            api('/api/users/share-targets').then(res => {
                const groups = res.groups || [];
                const users = res.users || [];
                if (groups.length === 0 && users.length === 0) {
                    targetsBox.innerHTML = '<div style="font-size:12.5px;color:var(--ink-muted)">Noch keine weiteren Mitglieder oder Lesekreise vorhanden.</div>';
                    return;
                }
                targetsBox.innerHTML = `
                    ${groups.length > 0 ? `
                        <div style="font-size:12px;font-weight:600;margin-bottom:6px;color:var(--ink-muted)">Lesekreise</div>
                        <div style="display:flex;flex-wrap:wrap;gap:8px 14px;margin-bottom:10px">
                            ${groups.map(g => `
                                <label class="checkbox-row" style="font-size:13px">
                                    <input type="checkbox" name="add_share_gid" value="${g.id}">
                                    ${esc(g.name)} <span style="font-size:11.5px;color:var(--ink-faint)">(${g.member_count})</span>
                                </label>
                            `).join('')}
                        </div>
                    ` : ''}
                    ${users.length > 0 ? `
                        <div style="font-size:12px;font-weight:600;margin-bottom:6px;color:var(--ink-muted)">Einzelpersonen</div>
                        <div style="display:flex;flex-wrap:wrap;gap:8px 14px">
                            ${users.map(u => `
                                <label class="checkbox-row" style="font-size:13px">
                                    <input type="checkbox" name="add_share_uid" value="${u.id}">
                                    ${esc(u.display_name)} <span style="font-size:11.5px;color:var(--ink-faint)">(@${esc(u.username)})</span>
                                </label>
                            `).join('')}
                        </div>
                    ` : ''}
                `;
            }).catch(() => {
                targetsBox.innerHTML = '<div style="font-size:12.5px;color:var(--ink-muted)">Freigabe-Ziele konnten nicht geladen werden.</div>';
            });

            modal.querySelectorAll('.modal-tab').forEach(tab => tab.addEventListener('click', () => {
                modal.querySelectorAll('.modal-tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                const active = tab.dataset.tab;
                ['upload', 'paste', 'kindle', 'clippings'].forEach(name => {
                    const el = modal.querySelector(`#tab-${name}`);
                    if (el) el.style.display = active === name ? 'block' : 'none';
                });
                sharedOptBox.style.display = active === 'clippings' ? 'none' : 'block';
            }));

            // Tab 1: Datei-Upload
            const dz = modal.querySelector('#book-dropzone');
            const inp = modal.querySelector('#book-file-input');
            const status = modal.querySelector('#upload-status');

            async function doUpload(file) {
                if (!file) return;
                status.textContent = `„${file.name}“ wird verarbeitet…`;
                const sh = getSharePayload();
                const fd = new FormData();
                fd.append('file', file);
                fd.append('visibility', sh.visibility);
                fd.append('tags', JSON.stringify(sh.tags));
                fd.append('share_user_ids', JSON.stringify(sh.share_user_ids));
                fd.append('share_group_ids', JSON.stringify(sh.share_group_ids));
                try {
                    const res = await api('/api/books/upload', { method: 'POST', body: fd, isFormData: true });
                    toast(`„${res.book.title}“ hinzugefügt.`);
                    closeModal();
                    await renderLibrary(container);
                } catch (err) {
                    status.textContent = err.message;
                    toast(err.message, 6000);
                }
            }

            dz.addEventListener('click', () => inp.click());
            inp.addEventListener('change', () => doUpload(inp.files[0]));
            dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
            dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
            dz.addEventListener('drop', (e) => {
                e.preventDefault();
                dz.classList.remove('dragover');
                doUpload(e.dataTransfer.files[0]);
            });

            // Tab 2: Markdown einfügen
            modal.querySelector('#paste-md-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                const sh = getSharePayload();
                try {
                    const res = await api('/api/books/paste', {
                        method: 'POST',
                        body: { title: fd.get('title'), markdown: fd.get('markdown'), ...sh },
                    });
                    toast(`„${res.book.title}“ erstellt.`);
                    closeModal();
                    await renderLibrary(container);
                } catch (err) { toast(err.message); }
            });

            // Tab 3: Kindle / Externes Buch
            modal.querySelector('#btn-open-amazon-sync')?.addEventListener('click', () => {
                openKindleLibrarySyncModal(() => renderLibrary(container));
            });
            const doKindleSearch = async () => {
                const q = modal.querySelector('#kindle-search-q').value.trim();
                const author = modal.querySelector('#kindle-search-author').value.trim();
                const resBox = modal.querySelector('#kindle-search-results');
                if (!q) { toast('Bitte Titel oder ISBN eingeben.'); return; }
                resBox.innerHTML = '<div style="font-size:13px;color:var(--ink-muted)">Suche in Apple Books, Google Books &amp; Open Library…</div>';
                try {
                    const data = await api(`/api/metadata/search?q=${encodeURIComponent(q)}&author=${encodeURIComponent(author)}`);
                    const items = data.results || [];
                    if (items.length === 0) {
                        resBox.innerHTML = '<div style="font-size:13px;color:var(--ink-muted)">Keine Treffer gefunden – du kannst die Felder auch direkt ausfüllen.</div>';
                        return;
                    }
                    resBox.innerHTML = items.slice(0, 6).map((it, idx) => `
                        <div class="meta-result-card">
                            <img src="${esc(it.cover_url || '')}" alt="" onerror="this.style.visibility='hidden'">
                            <div>
                                <div style="font-weight:600;font-size:14px">${esc(it.title)}</div>
                                <div style="font-size:12px;color:var(--ink-muted)">${esc(it.author || '–')} · ${esc(it.published_year || '')} · <strong>${esc(it.source)}</strong></div>
                            </div>
                            <button class="btn btn-primary btn-sm" data-pick-kc="${idx}" type="button">Übernehmen</button>
                        </div>
                    `).join('');
                    resBox.querySelectorAll('[data-pick-kc]').forEach(btn => btn.addEventListener('click', () => {
                        const it = items[parseInt(btn.dataset.pickKc, 10)];
                        modal.querySelector('#kc-title').value = it.title || '';
                        modal.querySelector('#kc-author').value = it.author || '';
                        modal.querySelector('#kc-desc').value = it.description || '';
                        modal.querySelector('#kc-cover-url').value = it.cover_url || '';
                        modal.querySelector('#kc-publisher').value = it.publisher || '';
                        modal.querySelector('#kc-year').value = it.published_year || '';
                        modal.querySelector('#kc-isbn').value = it.isbn || '';
                        modal.querySelector('#kc-lang').value = it.language || 'de';
                        if (it.tags && it.tags.length) {
                            const merged = [...new Set([...getSelectedTagArray(), ...it.tags])];
                            tagsEl.value = merged.join(', ');
                            syncQuickChips();
                        }
                        resBox.innerHTML = `<div style="font-size:12.5px;color:var(--sage)">✓ „${esc(it.title)}“ übernommen (inkl. Cover &amp; Tags). Optional noch ASIN ergänzen und speichern.</div>`;
                    }));
                } catch (err) {
                    resBox.innerHTML = `<div style="color:var(--danger);font-size:13px">${esc(err.message)}</div>`;
                }
            };
            modal.querySelector('#btn-kindle-search')?.addEventListener('click', doKindleSearch);
            modal.querySelector('#kindle-search-q')?.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); doKindleSearch(); }
            });

            modal.querySelector('#kindle-catalog-form')?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                const payload = { ...Object.fromEntries(fd.entries()), ...getSharePayload() };
                try {
                    const res = await api('/api/books/kindle', { method: 'POST', body: payload });
                    toast(`„${res.book.title}“ als Kindle-Buch hinzugefügt.`);
                    closeModal();
                    await renderLibrary(container);
                } catch (err) { toast(err.message); }
            });

            // Tab 4: My Clippings.txt Import
            modal.querySelector('#btn-clippings-preview')?.addEventListener('click', async () => {
                const file = modal.querySelector('#clippings-file-inp')?.files[0];
                const area = modal.querySelector('#clippings-preview-area');
                if (!file) { toast('Bitte zuerst deine My Clippings.txt auswählen.'); return; }
                area.innerHTML = '<div style="font-size:13px;color:var(--ink-muted);margin-top:10px">Markierungen werden analysiert…</div>';
                const fd = new FormData();
                fd.append('file', file);
                try {
                    const res = await api('/api/kindle/clippings/preview', { method: 'POST', body: fd, isFormData: true });
                    const list = res.books || [];
                    area.innerHTML = `
                        <div style="font-size:13px;margin-top:10px;color:var(--ink-muted)">
                            <strong>${list.length}</strong> ${list.length === 1 ? 'Buch' : 'Bücher'} mit Markierungen erkannt. Wähle aus, was importiert werden soll:
                        </div>
                        <div class="clipping-preview-list">
                            ${list.map((b, idx) => `
                                <label class="clipping-preview-item">
                                    <input type="checkbox" name="clip_idx" value="${idx}" ${b.new_highlights > 0 ? 'checked' : ''}>
                                    <div style="flex:1;min-width:0">
                                        <div style="font-weight:600;font-size:13.5px">${esc(b.title)}</div>
                                        <div style="font-size:12px;color:var(--ink-muted)">
                                            ${esc(b.author || 'Unbekannter Autor')} ·
                                            <strong>${b.new_highlights} neue</strong> / ${b.total_highlights} Markierungen ·
                                            ${b.matched_book_id ? `<span style="color:var(--sage)">Verknüpft mit „${esc(b.matched_book_title)}“</span>` : '<span>Neuer Kindle-Katalog-Eintrag</span>'}
                                        </div>
                                    </div>
                                </label>
                            `).join('')}
                        </div>
                        <div class="modal-footer">
                            <button class="btn btn-primary" id="btn-clippings-import" type="button">Auswahl importieren</button>
                        </div>
                    `;
                    area.querySelector('#btn-clippings-import')?.addEventListener('click', async (ev) => {
                        const chosen = [...area.querySelectorAll('input[name="clip_idx"]:checked')]
                            .map(cb => list[parseInt(cb.value, 10)]);
                        if (chosen.length === 0) { toast('Bitte mindestens ein Buch auswählen.'); return; }
                        ev.currentTarget.disabled = true;
                        ev.currentTarget.textContent = 'Importiere…';
                        try {
                            const imp = await api('/api/kindle/clippings/import', {
                                method: 'POST',
                                body: { books: chosen, visibility: visEl.value },
                            });
                            toast(`${imp.imported_highlights} Markierungen importiert (${imp.created_books} neue Bücher angelegt).`, 5000);
                            closeModal();
                            await renderLibrary(container);
                        } catch (err) {
                            toast(err.message);
                            ev.currentTarget.disabled = false;
                            ev.currentTarget.textContent = 'Auswahl importieren';
                        }
                    });
                } catch (err) {
                    area.innerHTML = `<div style="color:var(--danger);font-size:13px;margin-top:10px">${esc(err.message)}</div>`;
                }
            });
        },
    });
}

/* ==========================================================================
   Modal: Buch-Details, Metadaten, Cover-Studio, API-Fetcher, Teilen & Re-Upload
   ========================================================================== */
function openBookDetailsModal(book, container, initialTab = 'overview') {
    const canEdit = book.can_edit;
    const canHaveAudiobook = !['pdf', 'kindle'].includes(book.format);
    const startTab = (canEdit && ['overview', 'meta', 'cover', 'share', 'audiobook', 'reupload', 'attach'].includes(initialTab)) ? initialTab : 'overview';
    openModal(`
        <div class="modal-header">
            <h2 class="modal-title">${esc(book.title)}</h2>
            <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
        </div>
        <div class="modal-tabs">
            <button class="modal-tab active" data-tab="overview">Übersicht & Status</button>
            ${canEdit ? `
                <button class="modal-tab" data-tab="meta">Metadaten</button>
                <button class="modal-tab" data-tab="cover">Cover & API-Suche</button>
                <button class="modal-tab" data-tab="share">Teilen</button>
                ${canHaveAudiobook ? `<button class="modal-tab" data-tab="audiobook">🎧 Hörbuch${book.has_audiobook ? ` (${book.audio_track_count})` : ''}</button>` : ''}
                ${(book.format === 'md' || book.format === 'mdzip') ? '<button class="modal-tab" data-tab="reupload">Aktualisieren</button>' : ''}
                ${book.format === 'kindle' ? '<button class="modal-tab" data-tab="attach">E-Book hochladen</button>' : ''}
            ` : ''}
        </div>

        <div id="tab-overview">
            ${(() => {
                const pct = Math.round((book.state.progress || 0) * 100);
                const maxPct = Math.round(Math.max(book.state.max_progress || 0, book.state.progress || 0) * 100);
                const maxCh = book.state.max_chapter_index ?? (book.state.chapter_index || 0);
                const curCh = book.state.chapter_index || 0;
                const hasFurthestAhead = book.format !== 'pdf' && (maxCh > curCh || maxPct > pct + 1);
                const isStarted = book.state.last_read_at || pct > 0 || maxPct > 0;
                const readTime = formatReadingTime(book.word_count, book.state.progress || 0);
                const fmtLabel = book.format === 'mdzip' ? 'MD·ZIP' : book.format.toUpperCase();
                const wordsStr = book.word_count ? book.word_count.toLocaleString('de-DE') : '–';
                const isKindle = book.format === 'kindle';
                const kindleUrl = getKindleOpenUrl(book);
                const facts = [
                    ['Format', isKindle ? 'Kindle-Katalog (extern)' : `${fmtLabel} (${formatFileSize(book.file_size)})`],
                    !isKindle ? ['Umfang', book.format === 'pdf' ? `PDF · Seite ${book.state.pdf_page}` : `${book.chapter_count || 0} Kapitel · ${wordsStr} Wörter`] : (book.external_asin ? ['ASIN', book.external_asin] : null),
                    book.has_audiobook ? ['Hörbuch', `${book.audio_track_count} Kapitel · ${formatDurationHuman(book.audio_total_duration_sec)} (${formatFileSize(book.audio_total_size)})`] : null,
                    ['Sprache', formatLanguage(book.language)],
                    book.publisher ? ['Verlag', book.publisher] : null,
                    book.published_year ? ['Erschienen', book.published_year] : null,
                    book.isbn ? ['ISBN', book.isbn] : null,
                    ['Hinzugefügt', formatDateDe(book.created_at)],
                    ['Zuletzt gelesen', formatDateDe(book.state.last_read_at)],
                    ['Markierungen', `${book.highlights_count || 0} Notizen`],
                    ['Freigabe', formatVisibility(book)],
                    book.owner_name ? ['Bibliothek', book.owner_name] : null,
                ].filter(Boolean);

                return `
                    <div class="dossier-grid">
                        <div class="dossier-cover-col">
                            <div class="book-3d dossier-cover-3d">
                                <div class="book-cover-frame"><img src="${esc(book.cover_url)}" alt="${esc(book.title)}"></div>
                            </div>
                            <div class="dossier-cover-cta">
                                ${isKindle ? (kindleUrl ? `
                                    <a class="btn btn-primary" href="${esc(kindleUrl)}" target="_blank" rel="noopener" style="width:100%;text-align:center">
                                        ${isStarted ? 'Weiterlesen (Amazon ↗)' : 'Jetzt aufschlagen (Amazon ↗)'}
                                    </a>
                                    ${book.external_asin ? `<a class="btn btn-ghost btn-sm" href="kindle://book?action=open&amp;asin=${encodeURIComponent(book.external_asin)}" style="width:100%;text-align:center">In Kindle-App öffnen</a>` : ''}
                                ` : `
                                    <button class="btn btn-primary" id="btn-kindle-add-link" type="button" style="width:100%">
                                        Amazon ASIN / Link ergänzen
                                    </button>
                                `) + (canEdit ? `<button class="btn btn-sm" id="btn-jump-attach" type="button" style="width:100%">+ E-Book für Bookly hochladen</button>` : '') : `
                                    <button class="btn ${book.has_audiobook && book.state.last_mode === 'listen' ? '' : 'btn-primary'}" id="btn-open-now" style="width:100%">
                                        ${book.has_audiobook ? '📖 ' : ''}${isStarted ? 'Weiterlesen' : 'Jetzt aufschlagen'}
                                    </button>
                                    ${book.has_audiobook ? `
                                        <button class="btn ${book.state.last_mode === 'listen' ? 'btn-primary' : ''}" id="btn-open-audio-now" style="width:100%">
                                            🎧 ${isStarted ? 'Weiterhören' : 'Als Hörbuch hören'}
                                        </button>
                                    ` : ''}
                                    ${hasFurthestAhead ? `
                                        <button class="btn btn-sm" id="btn-open-max" style="width:100%">
                                            » Weitester Stand (${maxPct} %)
                                        </button>
                                    ` : ''}
                                    ${kindleUrl ? `<a class="btn btn-ghost btn-sm" href="${esc(kindleUrl)}" target="_blank" rel="noopener" style="width:100%;text-align:center">Bei Amazon öffnen ↗</a>` : ''}
                                `}
                            </div>
                        </div>
                        <div class="dossier-body-col">
                            ${book.subtitle ? `<p class="dossier-subtitle">${esc(book.subtitle)}</p>` : ''}
                            <div class="dossier-author-row">
                                <strong>${esc(book.author || 'Unbekannter Autor')}</strong>
                                ${book.series_name ? `<span class="dossier-series-pill">${esc(book.series_name)}${book.series_index ? ' · Band ' + esc(book.series_index) : ''}</span>` : ''}
                            </div>

                            <div class="dossier-progress-box">
                                <div class="hero-progress-meta">
                                    <span>${isKindle ? 'Kindle-Lesefortschritt' : (book.format === 'pdf' ? `PDF · Seite ${book.state.pdf_page}` : (book.chapter_count ? `Aktuell: Kap. ${curCh + 1} von ${book.chapter_count}` : 'Bereit'))}${readTime ? ` · ${readTime}` : ''}</span>
                                    <strong id="dossier-pct-label">${pct} %</strong>
                                </div>
                                <div class="progress-track">
                                    ${!isKindle && hasFurthestAhead ? `<div class="progress-fill-max" style="width:${maxPct}%"></div>` : ''}
                                    <div class="progress-fill" id="dossier-pct-bar" style="width:${pct}%"></div>
                                </div>
                                ${isKindle ? `
                                    <div class="kindle-progress-row">
                                        <input type="range" id="kindle-progress-slider" min="0" max="100" step="1" value="${pct}">
                                        <button class="btn btn-sm" id="btn-save-kindle-progress" type="button">Stand speichern</button>
                                    </div>
                                ` : (hasFurthestAhead ? `
                                    <div class="dossier-furthest-note">
                                        Weitester Lesestand: Kap. ${maxCh + 1} (${maxPct} %)
                                    </div>
                                ` : '')}
                            </div>

                            ${book.description ? `<p class="dossier-desc">${esc(book.description)}</p>` : ''}

                            ${(book.tags && book.tags.length > 0) ? `
                                <div class="dossier-tags">
                                    ${book.tags.map(t => `<button type="button" class="dossier-tag dossier-tag-btn" data-filter-by-tag="${esc(t)}" title="Bibliothek nach „${esc(t)}“ filtern">${esc(t)}</button>`).join('')}
                                </div>
                            ` : ''}

                            <div class="dossier-facts">
                                ${facts.map(([k, v]) => `
                                    <div>
                                        <span class="dossier-fact-label">${esc(k)}</span>
                                        <span class="dossier-fact-val" title="${esc(v)}">${esc(v)}</span>
                                    </div>
                                `).join('')}
                            </div>

                            <div class="dossier-controls">
                                <div class="field" style="margin:0">
                                    <label>Mein Lesestatus</label>
                                    <select class="select" id="state-status">
                                        <option value="unread" ${book.state.status === 'unread' ? 'selected' : ''}>Ungelesen</option>
                                        <option value="reading" ${book.state.status === 'reading' ? 'selected' : ''}>Lese ich</option>
                                        <option value="finished" ${book.state.status === 'finished' ? 'selected' : ''}>Beendet</option>
                                    </select>
                                </div>
                                <label class="checkbox-row" style="padding-bottom:8px">
                                    <input type="checkbox" id="state-fav" ${book.state.is_favorite ? 'checked' : ''}>
                                    Favorit ★
                                </label>
                            </div>

                            ${book.state?.reflection ? `
                                <div class="cp-note" style="margin:10px 0">
                                    <strong style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:var(--accent)">Mein Abschlussgedanke</strong><br>
                                    ${esc(book.state.reflection)}
                                </div>
                            ` : ''}

                            <div class="dossier-actions">
                                <button class="btn btn-sm" id="btn-book-feedback" type="button">${book.has_feedback ? `★ Feedback (${book.user_rating}/5)` : '★ Roman-Feedback'}</button>
                                ${book.format !== 'pdf' && book.format !== 'kindle' ? `<button class="btn btn-sm" id="btn-toggle-offline" type="button">${offlineBookIds.has(book.id) ? 'Text offline ✓ (entfernen)' : 'Text offline sichern'}</button>` : ''}
                                ${book.has_audiobook ? `<button class="btn btn-sm" id="btn-toggle-audio-offline" type="button">${offlineAudiobookIds.has(book.id) ? '🎧 Hörbuch offline ✓ (entfernen)' : `🎧 Hörbuch offline sichern (${formatFileSize(book.audio_total_size)})`}</button>` : ''}
                                ${canEdit ? `<button class="btn btn-sm" id="btn-jump-share" type="button">Teilen</button>` : ''}
                                ${book.format !== 'kindle' ? `<a class="btn btn-sm" href="${apiUrl(`/api/books/${book.id}/file?download=1`)}" target="_blank">Original laden</a>` : ''}
                                ${book.format !== 'kindle' ? `<button class="btn btn-sm" id="btn-send-kindle" type="button">An Kindle senden</button>` : ''}
                                ${canEdit ? `<button class="btn btn-danger btn-sm" id="btn-delete-book" style="margin-left:auto">Löschen</button>` : ''}
                            </div>
                        </div>
                    </div>
                `;
            })()}
        </div>

        ${canEdit ? `
        <div id="tab-meta" style="display:none">
            <form id="meta-form">
                <div class="field"><label>Titel</label><input class="input" name="title" value="${esc(book.title)}" required></div>
                <div class="field-row">
                    <div class="field"><label>Autor</label><input class="input" name="author" value="${esc(book.author)}"></div>
                    <div class="field"><label>Sprache (für Silbentrennung, z. B. de, en)</label><input class="input" name="language" value="${esc(book.language || 'de')}"></div>
                </div>
                <div class="field-row">
                    <div class="field"><label>Reihe</label><input class="input" name="series_name" value="${esc(book.series_name)}"></div>
                    <div class="field"><label>Band-Nr.</label><input class="input" type="number" step="0.5" name="series_index" value="${book.series_index ?? ''}"></div>
                </div>
                <div class="field-row">
                    <div class="field"><label>Verlag</label><input class="input" name="publisher" value="${esc(book.publisher)}"></div>
                    <div class="field"><label>Erscheinungsjahr / ISBN</label>
                        <div style="display:grid;grid-template-columns:1fr 1.4fr;gap:6px">
                            <input class="input" name="published_year" placeholder="Jahr" value="${esc(book.published_year)}">
                            <input class="input" name="isbn" placeholder="ISBN" value="${esc(book.isbn)}">
                        </div>
                    </div>
                </div>
                ${book.format === 'kindle' ? `
                <div class="field-row">
                    <div class="field"><label>Amazon ASIN</label><input class="input" name="external_asin" value="${esc(book.external_asin || '')}" placeholder="z. B. B08XYZ1234"></div>
                    <div class="field"><label>Kindle-/Externer Link</label><input class="input" name="external_url" value="${esc(book.external_url || '')}" placeholder="https://read.amazon.de/?asin=…"></div>
                </div>
                ` : ''}
                <div class="field">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px">
                        <label style="margin:0">Kategorien / Tags (kommagetrennt)</label>
                        <button class="btn btn-ghost btn-sm" id="btn-suggest-book-tags" type="button" style="font-size:12px">✨ Tags vorschlagen</button>
                    </div>
                    <input class="input" name="tags" id="meta-tags-input" value="${esc((book.tags || []).join(', '))}" list="bookly-known-tags">
                    <datalist id="bookly-known-tags">
                        ${[...new Set([...STANDARD_CATEGORIES, ...collectLibraryTags(state.books).list.map(t => t.name)])].map(t => `<option value="${esc(t)}">`).join('')}
                    </datalist>
                    <div class="tag-quick-chips" id="meta-quick-genres">
                        ${STANDARD_CATEGORIES.slice(0, 14).map(g => {
                            const active = (book.tags || []).some(t => t.toLowerCase() === g.toLowerCase());
                            return `<button type="button" class="tag-quick-chip ${active ? 'active' : ''}" data-meta-genre="${esc(g)}">${esc(g)}</button>`;
                        }).join('')}
                    </div>
                </div>
                <div class="field"><label>Beschreibung</label><textarea class="textarea" name="description">${esc(book.description)}</textarea></div>
                <div class="modal-footer"><button class="btn btn-primary" type="submit">Metadaten speichern</button></div>
            </form>
        </div>

        <div id="tab-cover" style="display:none">
            <div style="margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--border)">
                <div style="font-weight:600;margin-bottom:8px">Metadaten & Cover abrufen (Apple Books, Google Books, Open Library)</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                    <input class="input" id="fetch-q" style="flex:1;min-width:160px" placeholder="Titel oder ISBN" value="${esc(book.isbn || book.title)}">
                    <input class="input" id="fetch-author" style="width:160px" placeholder="Autor (optional)" value="${esc(book.author)}">
                    <button class="btn btn-primary btn-sm" id="btn-fetch-meta" type="button">Suchen</button>
                </div>
                <div id="fetch-results" class="meta-results"></div>
            </div>

            <div class="field-row" style="margin-bottom:16px">
                <div>
                    <div style="font-weight:600;margin-bottom:8px">Eigenes Cover (Upload / URL / Strg+V)</div>
                    <div style="display:flex;gap:8px;margin-bottom:8px">
                        <input type="file" id="cover-file-inp" accept="image/*" hidden>
                        <button class="btn btn-sm" id="btn-cover-file" type="button">Bild hochladen</button>
                        <span style="font-size:12px;color:var(--ink-muted);align-self:center">oder Bild mit Strg+V einfügen</span>
                    </div>
                    <div style="display:flex;gap:6px">
                        <input class="input" id="cover-url-inp" placeholder="https://… Bild-URL">
                        <button class="btn btn-sm" id="btn-cover-url" type="button">Laden</button>
                    </div>
                </div>
                <div>
                    <div style="font-weight:600;margin-bottom:8px">Verlags-Auto-Cover (SVG)</div>
                    <div class="preset-grid">
                        ${['classic', 'editorial', 'linen', 'minimal'].map(p => `
                            <button class="btn btn-sm ${book.cover_preset === p ? 'btn-primary' : ''}" data-preset="${p}" type="button">${p}</button>
                        `).join('')}
                    </div>
                    <div class="swatch-row">
                        ${COVER_COLORS.map(c => `
                            <button class="swatch ${book.cover_color === c.key ? 'active' : ''}" data-color="${c.key}" style="background:${c.hex}" type="button" title="${c.key}"></button>
                        `).join('')}
                    </div>
                </div>
            </div>
        </div>

        <div id="tab-share" style="display:none">
            <div style="padding:14px 16px;border-radius:12px;border:1px solid var(--border);background:var(--bg-elevated, var(--surface));margin-bottom:18px">
                <div style="font-weight:600;margin-bottom:4px">Öffentlicher Lese-Link</div>
                <p style="font-size:13px;color:var(--ink-muted);margin:0 0 12px">
                    Jeder, der diesen Link hat, kann das Buch direkt im Browser öffnen und lesen – auch ohne Anmeldung.
                </p>
                <div id="public-link-area"></div>
            </div>

            <form id="share-form">
                <div class="field">
                    <label>Sichtbarkeit für Mitglieder im Lesezimmer</label>
                    <select class="select" name="visibility" id="share-vis">
                        <option value="private" ${book.visibility === 'private' ? 'selected' : ''}>Privat (nur ich)</option>
                        <option value="selected" ${book.visibility === 'selected' ? 'selected' : ''}>Mit ausgewählten Mitgliedern teilen</option>
                        <option value="all" ${book.visibility === 'all' ? 'selected' : ''}>Für alle freigeschalteten Mitglieder sichtbar</option>
                    </select>
                </div>
                <div id="share-users-list" style="display:${book.visibility === 'selected' ? 'block' : 'none'};margin-bottom:14px">
                    <div style="font-size:13px;color:var(--ink-muted)">Mitglieder werden geladen…</div>
                </div>
                <p style="font-size:12px;color:var(--ink-muted)">Hinweis: Dein Lesefortschritt bleibt immer privat. Markierungen & Notizen können von geteilten Mitgliedern dezent mitgelesen (und in den Leseoptionen ausgeblendet) werden.</p>
                <div class="modal-footer"><button class="btn btn-primary" type="submit">Freigabe speichern</button></div>
            </form>
        </div>

        <div id="tab-audiobook" style="display:none"></div>

        <div id="tab-reupload" style="display:none">
            <p style="font-size:14px;color:var(--ink-muted);margin-top:0">
                Lade eine überarbeitete <code>.md</code>- oder <code>.zip</code>-Version hoch. Metadaten, Cover, Freigaben und bestehende Markierungen bleiben erhalten und werden automatisch neu verankert.
            </p>
            <input type="file" id="reupload-file" accept=".md,.markdown,.txt,.zip" class="input" style="margin-bottom:12px">
            <button class="btn btn-primary btn-sm" id="btn-do-reupload" type="button">Datei aktualisieren</button>
        </div>

        <div id="tab-attach" style="display:none">
            <p style="font-size:14px;color:var(--ink-muted);margin-top:0">
                Ergänze dieses Amazon-Buch um eine eigene E-Book-Datei (<code>.epub</code>, <code>.md</code>, <code>.zip</code> oder <code>.pdf</code>), um es direkt im Bookly-Reader zu lesen. Alle Metadaten, Cover, Tags, Markierungen und dein Amazon-Link bleiben erhalten.
            </p>
            <input type="file" id="attach-book-file" accept=".epub,.md,.markdown,.txt,.zip,.pdf" class="input" style="margin-bottom:12px">
            <button class="btn btn-primary btn-sm" id="btn-do-attach" type="button">E-Book-Datei hochladen &amp; verknüpfen</button>
            <p id="attach-status" class="kindle-muted" style="margin-top:10px"></p>
        </div>
        ` : ''}
    `, {
        wide: true,
        async onMount(modal) {
            modal.querySelector('#m-close').onclick = closeModal;

            // Tabs umschalten
            let audiobookTabMounted = false;
            const switchTab = (tabName) => {
                modal.querySelectorAll('.modal-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));
                ['overview', 'meta', 'cover', 'share', 'audiobook', 'reupload', 'attach'].forEach(name => {
                    const el = modal.querySelector(`#tab-${name}`);
                    if (el) el.style.display = tabName === name ? 'block' : 'none';
                });
                if (tabName === 'audiobook' && !audiobookTabMounted) {
                    audiobookTabMounted = true;
                    const host = modal.querySelector('#tab-audiobook');
                    if (host) {
                        mountAudiobookManagerTab(host, book, {
                            onChanged: () => renderLibrary(container),
                        });
                    }
                }
            };
            modal.querySelectorAll('.modal-tab').forEach(tab => tab.addEventListener('click', () => switchTab(tab.dataset.tab)));
            if (startTab !== 'overview') {
                switchTab(startTab);
            }

            modal.querySelector('#btn-jump-share')?.addEventListener('click', () => switchTab('share'));
            modal.querySelector('#btn-jump-attach')?.addEventListener('click', () => switchTab('attach'));
            modal.querySelector('#btn-do-attach')?.addEventListener('click', async (e) => {
                const f = modal.querySelector('#attach-book-file')?.files?.[0];
                if (!f) { toast('Bitte zuerst eine E-Book-Datei auswählen.'); return; }
                const btn = e.currentTarget;
                const st = modal.querySelector('#attach-status');
                btn.disabled = true;
                if (st) st.textContent = `„${f.name}“ wird verarbeitet…`;
                const fd = new FormData();
                fd.append('file', f);
                try {
                    const res = await api(`/api/books/${book.id}/attach-file`, { method: 'POST', body: fd, isFormData: true });
                    toast(`E-Book verknüpft – „${res.book.title}“ ist jetzt direkt in Bookly lesbar.`);
                    closeModal();
                    await renderLibrary(container);
                } catch (err) {
                    if (st) st.textContent = err.message;
                    toast(err.message, 5000);
                    btn.disabled = false;
                }
            });
            modal.querySelector('#btn-send-kindle')?.addEventListener('click', () => openKindleSendModal(book));
            modal.querySelector('#btn-book-feedback')?.addEventListener('click', () => {
                closeModal();
                openFeedbackModal(book, { onSaved: () => renderLibrary(container) });
            });

            modal.querySelector('#btn-open-now')?.addEventListener('click', () => {
                closeModal();
                openBookWithTransition(book.id);
            });
            modal.querySelector('#btn-open-audio-now')?.addEventListener('click', () => {
                closeModal();
                openBookWithTransition(book.id, '?mode=listen');
            });
            modal.querySelector('#btn-kindle-add-link')?.addEventListener('click', () => switchTab('meta'));
            modal.querySelector('#btn-open-max')?.addEventListener('click', () => {
                closeModal();
                openBookWithTransition(book.id, '?pos=max');
            });

            // Klick auf Tag im Dossier filtert direkt die Bibliothek
            modal.querySelectorAll('[data-filter-by-tag]').forEach(btn => btn.addEventListener('click', () => {
                selectedTags = new Set([btn.dataset.filterByTag.toLowerCase()]);
                closeModal();
                paintLibraryBody(container);
            }));

            // Manueller Fortschritt für Kindle-Katalog-Bücher
            const kSlider = modal.querySelector('#kindle-progress-slider');
            if (kSlider) {
                kSlider.addEventListener('input', () => {
                    const v = parseInt(kSlider.value, 10);
                    const lbl = modal.querySelector('#dossier-pct-label');
                    const bar = modal.querySelector('#dossier-pct-bar');
                    if (lbl) lbl.textContent = `${v} %`;
                    if (bar) bar.style.width = `${v}%`;
                });
                modal.querySelector('#btn-save-kindle-progress')?.addEventListener('click', async () => {
                    const p = Math.max(0, Math.min(1, parseInt(kSlider.value, 10) / 100));
                    await api(`/api/books/${book.id}/state`, { method: 'PUT', body: { progress: p } });
                    toast(`Lesestand (${Math.round(p * 100)} %) gespeichert.`);
                    renderLibrary(container);
                });
            }
            modal.querySelector('#btn-toggle-offline')?.addEventListener('click', async (e) => {
                const btn = e.currentTarget;
                if (offlineBookIds.has(book.id)) {
                    await removeBookFromOffline(book.id);
                    offlineBookIds.delete(book.id);
                    btn.textContent = 'Für Reise offline sichern';
                    toast('Offline-Kopie entfernt.');
                } else {
                    btn.disabled = true;
                    btn.textContent = 'Wird gesichert…';
                    try {
                        const n = await cacheBookForOffline(book.id, (cur, tot) => {
                            btn.textContent = `Sichere ${cur}/${tot}…`;
                        });
                        offlineBookIds.add(book.id);
                        btn.textContent = 'Offline ✓ (entfernen)';
                        toast(`„${book.title}“ (${n} Kapitel) offline bereit.`);
                    } catch {
                        btn.textContent = 'Für Reise offline sichern';
                        toast('Offline-Sicherung fehlgeschlagen.');
                    } finally {
                        btn.disabled = false;
                    }
                }
            });

            modal.querySelector('#btn-toggle-audio-offline')?.addEventListener('click', async (e) => {
                const btn = e.currentTarget;
                if (offlineAudiobookIds.has(book.id)) {
                    await removeAudiobookFromOffline(book.id);
                    offlineAudiobookIds.delete(book.id);
                    btn.textContent = `🎧 Hörbuch offline sichern (${formatFileSize(book.audio_total_size)})`;
                    toast('Offline-Hörbuch entfernt.');
                } else {
                    btn.disabled = true;
                    btn.textContent = 'Lade Hörbuch…';
                    try {
                        const res = await cacheAudiobookForOffline(book.id, (cur, tot) => {
                            btn.textContent = `🎧 Sichere Kap. ${cur}/${tot}…`;
                        });
                        offlineAudiobookIds.add(book.id);
                        btn.textContent = '🎧 Hörbuch offline ✓ (entfernen)';
                        toast(`Hörbuch (${res.count} Kapitel) offline bereit.`);
                    } catch (err) {
                        btn.textContent = `🎧 Hörbuch offline sichern (${formatFileSize(book.audio_total_size)})`;
                        toast(err.message || 'Offline-Sicherung fehlgeschlagen.');
                    } finally {
                        btn.disabled = false;
                    }
                }
            });

            const saveUserState = async () => {
                await api(`/api/books/${book.id}/state`, {
                    method: 'PUT',
                    body: {
                        status: modal.querySelector('#state-status').value,
                        is_favorite: modal.querySelector('#state-fav').checked,
                    },
                });
                toast('Lesestatus gespeichert.');
                renderLibrary(container);
            };
            modal.querySelector('#state-status').onchange = saveUserState;
            modal.querySelector('#state-fav').onchange = saveUserState;

            if (!canEdit) return;

            modal.querySelector('#btn-delete-book')?.addEventListener('click', async () => {
                if (!confirm(`„${book.title}“ wirklich dauerhaft löschen?`)) return;
                await api(`/api/books/${book.id}`, { method: 'DELETE' });
                toast('Buch gelöscht.');
                closeModal();
                renderLibrary(container);
            });

            // Tag-Editor Chips & Auto-Vorschlag im Metadaten-Tab
            const metaTagsInp = modal.querySelector('#meta-tags-input');
            const syncMetaChips = () => {
                if (!metaTagsInp) return;
                const cur = new Set(String(metaTagsInp.value || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
                modal.querySelectorAll('[data-meta-genre]').forEach(b => b.classList.toggle('active', cur.has(b.dataset.metaGenre.toLowerCase())));
            };
            metaTagsInp?.addEventListener('input', syncMetaChips);
            modal.querySelectorAll('[data-meta-genre]').forEach(btn => btn.addEventListener('click', () => {
                const g = btn.dataset.metaGenre;
                const list = String(metaTagsInp.value || '').split(',').map(s => s.trim()).filter(Boolean);
                const idx = list.findIndex(x => x.toLowerCase() === g.toLowerCase());
                if (idx >= 0) list.splice(idx, 1);
                else list.push(g);
                metaTagsInp.value = list.join(', ');
                syncMetaChips();
            }));
            modal.querySelector('#btn-suggest-book-tags')?.addEventListener('click', async () => {
                try {
                    const res = await api('/api/books/auto-categorize', { method: 'POST', body: { dry_run: true, book_id: book.id } });
                    const sug = res.suggestions?.[0]?.suggested_tags || [];
                    if (sug.length === 0) {
                        toast('Keine eindeutigen Genre-Vorschläge gefunden – wähle einfach unten ein Tag aus.');
                        return;
                    }
                    const cur = String(metaTagsInp.value || '').split(',').map(s => s.trim()).filter(Boolean);
                    const merged = [...cur];
                    for (const t of sug) {
                        if (!merged.some(x => x.toLowerCase() === t.toLowerCase())) merged.push(t);
                    }
                    metaTagsInp.value = merged.join(', ');
                    syncMetaChips();
                    toast(`Vorschläge ergänzt: ${sug.join(', ')}`);
                } catch (err) { toast(err.message); }
            });

            // Metadaten speichern
            modal.querySelector('#meta-form')?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                const payload = Object.fromEntries(fd.entries());
                payload.tags = String(payload.tags || '').split(',').map(s => s.trim()).filter(Boolean);
                await api(`/api/books/${book.id}`, { method: 'PUT', body: payload });
                toast('Metadaten gespeichert.');
                closeModal();
                renderLibrary(container);
            });

            // Cover Upload / URL / Paste / Auto-Cover
            const coverInp = modal.querySelector('#cover-file-inp');
            modal.querySelector('#btn-cover-file')?.addEventListener('click', () => coverInp.click());
            coverInp?.addEventListener('change', async () => {
                if (!coverInp.files[0]) return;
                const fd = new FormData();
                fd.append('cover', coverInp.files[0]);
                await api(`/api/books/${book.id}/cover`, { method: 'POST', body: fd, isFormData: true });
                toast('Cover aktualisiert.');
                closeModal();
                renderLibrary(container);
            });

            modal.querySelector('#btn-cover-url')?.addEventListener('click', async () => {
                const url = modal.querySelector('#cover-url-inp').value.trim();
                if (!url) return;
                try {
                    await api(`/api/books/${book.id}/cover`, { method: 'POST', body: { url } });
                    toast('Cover lokal gespeichert.');
                    closeModal();
                    renderLibrary(container);
                } catch (err) { toast(err.message); }
            });

            const pasteHandler = async (e) => {
                const items = e.clipboardData?.items || [];
                for (const item of items) {
                    if (item.type.startsWith('image/')) {
                        const file = item.getAsFile();
                        const reader = new FileReader();
                        reader.onload = async () => {
                            try {
                                await api(`/api/books/${book.id}/cover`, { method: 'POST', body: { data_url: reader.result } });
                                toast('Cover aus Zwischenablage gespeichert.');
                                closeModal();
                                renderLibrary(container);
                            } catch (err) { toast(err.message); }
                        };
                        reader.readAsDataURL(file);
                        break;
                    }
                }
            };
            modal.addEventListener('paste', pasteHandler);

            let selPreset = book.cover_preset || 'classic';
            let selColor = book.cover_color || 'terracotta';
            const applyAuto = async () => {
                await api(`/api/books/${book.id}/cover`, { method: 'POST', body: { mode: 'auto', preset: selPreset, color: selColor } });
                toast('Auto-Cover aktualisiert.');
                renderLibrary(container);
            };
            modal.querySelectorAll('[data-preset]').forEach(btn => btn.addEventListener('click', () => {
                selPreset = btn.dataset.preset;
                modal.querySelectorAll('[data-preset]').forEach(b => b.classList.remove('btn-primary'));
                btn.classList.add('btn-primary');
                applyAuto();
            }));
            modal.querySelectorAll('[data-color]').forEach(btn => btn.addEventListener('click', () => {
                selColor = btn.dataset.color;
                modal.querySelectorAll('[data-color]').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                applyAuto();
            }));

            // API-Metadaten- & Cover-Suche
            modal.querySelector('#btn-fetch-meta')?.addEventListener('click', async () => {
                const q = modal.querySelector('#fetch-q').value.trim();
                const author = modal.querySelector('#fetch-author').value.trim();
                const resBox = modal.querySelector('#fetch-results');
                resBox.innerHTML = '<div style="font-size:13px;color:var(--ink-muted)">Suche in Apple Books, Google Books & Open Library…</div>';
                try {
                    const data = await api(`/api/metadata/search?q=${encodeURIComponent(q)}&author=${encodeURIComponent(author)}`);
                    const items = data.results || [];
                    if (items.length === 0) {
                        resBox.innerHTML = '<div style="font-size:13px;color:var(--ink-muted)">Keine Treffer gefunden.</div>';
                        return;
                    }
                    resBox.innerHTML = items.map((it, idx) => `
                        <div class="meta-result-card">
                            <img src="${esc(it.cover_url || '')}" alt="" onerror="this.style.visibility='hidden'">
                            <div>
                                <div style="font-weight:600;font-size:14px">${esc(it.title)}</div>
                                <div style="font-size:12px;color:var(--ink-muted)">${esc(it.author || '–')} · ${esc(it.published_year || '')} · <strong>${esc(it.source)}</strong></div>
                            </div>
                            <div style="display:flex;flex-direction:column;gap:4px">
                                ${it.cover_url ? `<button class="btn btn-sm" data-use-cover="${idx}" type="button">Nur Cover</button>` : ''}
                                <button class="btn btn-primary btn-sm" data-use-all="${idx}" type="button">Übernehmen</button>
                            </div>
                        </div>
                    `).join('');

                    resBox.querySelectorAll('[data-use-cover]').forEach(b => b.addEventListener('click', async () => {
                        const it = items[parseInt(b.dataset.useCover, 10)];
                        await api(`/api/books/${book.id}/cover`, { method: 'POST', body: { url: it.cover_url } });
                        toast('Cover lokal gespeichert.');
                        closeModal();
                        renderLibrary(container);
                    }));
                    resBox.querySelectorAll('[data-use-all]').forEach(b => b.addEventListener('click', async () => {
                        const it = items[parseInt(b.dataset.useAll, 10)];
                        await api(`/api/books/${book.id}`, {
                            method: 'PUT',
                            body: {
                                title: it.title || book.title,
                                subtitle: it.subtitle || '',
                                author: it.author || book.author,
                                description: it.description || book.description,
                                publisher: it.publisher || book.publisher,
                                published_year: it.published_year || book.published_year,
                                isbn: it.isbn || book.isbn,
                                language: it.language || book.language,
                                tags: it.tags && it.tags.length ? it.tags : book.tags,
                            },
                        });
                        if (it.cover_url) {
                            try { await api(`/api/books/${book.id}/cover`, { method: 'POST', body: { url: it.cover_url } }); } catch { /* ignore */ }
                        }
                        toast('Metadaten & Cover übernommen.');
                        closeModal();
                        renderLibrary(container);
                    }));
                } catch (err) {
                    resBox.innerHTML = `<div style="color:var(--danger);font-size:13px">${esc(err.message)}</div>`;
                }
            });

            // Teilen laden & speichern (inkl. Öffentlicher Lese-Link)
            const publicLinkArea = modal.querySelector('#public-link-area');
            let currentShareToken = book.share_token || null;

            const copyText = async (text, inputEl = null) => {
                try {
                    if (navigator.clipboard && window.isSecureContext) {
                        await navigator.clipboard.writeText(text);
                        return true;
                    }
                } catch { /* fallback below */ }
                if (inputEl) {
                    inputEl.focus();
                    inputEl.select();
                    try { return document.execCommand('copy'); } catch { return false; }
                }
                return false;
            };

            const renderPublicLinkArea = () => {
                if (!publicLinkArea) return;
                if (!currentShareToken) {
                    publicLinkArea.innerHTML = `
                        <button class="btn btn-primary btn-sm" id="btn-create-share-link" type="button">Öffentlichen Link erstellen</button>
                    `;
                    publicLinkArea.querySelector('#btn-create-share-link').onclick = async () => {
                        try {
                            const res = await api(`/api/books/${book.id}/share-link`, { method: 'POST' });
                            currentShareToken = res.share_token;
                            book.share_token = currentShareToken;
                            book.has_share_link = true;
                            renderPublicLinkArea();
                            paintLibraryBody(container);
                            const inp = publicLinkArea.querySelector('#public-share-url');
                            const copied = await copyText(inp.value, inp);
                            toast(copied ? 'Öffentlicher Link erstellt & kopiert.' : 'Öffentlicher Link erstellt.');
                        } catch (err) { toast(err.message); }
                    };
                    return;
                }

                const shareUrl = `${window.location.origin}${state.basePath}/#/share/${currentShareToken}`;
                publicLinkArea.innerHTML = `
                    <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
                        <input class="input" id="public-share-url" readonly value="${esc(shareUrl)}" style="flex:1;min-width:220px;font-size:13px">
                        <button class="btn btn-primary btn-sm" id="btn-copy-share-link" type="button">Kopieren</button>
                        <a class="btn btn-sm" href="${esc(shareUrl)}" target="_blank" rel="noopener">Öffnen</a>
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap">
                        <button class="btn btn-ghost btn-sm" id="btn-regen-share-link" type="button">Neuen Link erzeugen</button>
                        <button class="btn btn-danger btn-sm" id="btn-revoke-share-link" type="button">Link deaktivieren</button>
                    </div>
                `;

                const urlInput = publicLinkArea.querySelector('#public-share-url');
                urlInput.addEventListener('focus', () => urlInput.select());

                publicLinkArea.querySelector('#btn-copy-share-link').onclick = async () => {
                    const copied = await copyText(shareUrl, urlInput);
                    toast(copied ? 'Link in die Zwischenablage kopiert.' : 'Link ausgewählt – bitte mit Strg+C kopieren.');
                };

                publicLinkArea.querySelector('#btn-regen-share-link').onclick = async () => {
                    if (!confirm('Neuen Link erzeugen? Der bisherige Link funktioniert danach nicht mehr.')) return;
                    try {
                        const res = await api(`/api/books/${book.id}/share-link`, { method: 'POST' });
                        currentShareToken = res.share_token;
                        book.share_token = currentShareToken;
                        book.has_share_link = true;
                        renderPublicLinkArea();
                        const newInp = publicLinkArea.querySelector('#public-share-url');
                        const copied = await copyText(newInp.value, newInp);
                        toast(copied ? 'Neuer Link erstellt & kopiert.' : 'Neuer Link erstellt.');
                    } catch (err) { toast(err.message); }
                };

                publicLinkArea.querySelector('#btn-revoke-share-link').onclick = async () => {
                    try {
                        await api(`/api/books/${book.id}/share-link`, { method: 'DELETE' });
                        currentShareToken = null;
                        book.share_token = null;
                        book.has_share_link = false;
                        renderPublicLinkArea();
                        paintLibraryBody(container);
                        toast('Öffentlicher Link deaktiviert.');
                    } catch (err) { toast(err.message); }
                };
            };

            renderPublicLinkArea();

            const visSel = modal.querySelector('#share-vis');
            const usersBox = modal.querySelector('#share-users-list');
            visSel?.addEventListener('change', () => {
                usersBox.style.display = visSel.value === 'selected' ? 'block' : 'none';
            });
            try {
                const [targetsRes, sharesRes] = await Promise.all([
                    api('/api/users/share-targets'),
                    api(`/api/books/${book.id}/shares`),
                ]);
                if (sharesRes.share_token !== undefined) {
                    currentShareToken = sharesRes.share_token;
                    book.share_token = currentShareToken;
                    book.has_share_link = Boolean(currentShareToken);
                    renderPublicLinkArea();
                }
                const selectedSet = new Set(sharesRes.user_ids || []);
                const selectedGroupSet = new Set(sharesRes.group_ids || []);
                const users = targetsRes.users || [];
                const groups = targetsRes.groups || [];
                if (groups.length === 0 && users.length === 0) {
                    usersBox.innerHTML = '<div style="font-size:13px;color:var(--ink-muted)">Noch keine weiteren Mitglieder oder Lesekreise vorhanden.</div>';
                } else {
                    usersBox.innerHTML = `
                        ${groups.length > 0 ? `
                            <div style="font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:6px">Lesekreise</div>
                            <div style="margin-bottom:12px">
                                ${groups.map(g => `
                                    <label class="checkbox-row" style="margin-bottom:6px">
                                        <input type="checkbox" name="share_gid" value="${g.id}" ${selectedGroupSet.has(g.id) ? 'checked' : ''}>
                                        <strong>${esc(g.name)}</strong> <span style="font-size:12px;color:var(--ink-faint)">(${g.member_count} ${g.member_count === 1 ? 'Mitglied' : 'Mitglieder'})</span>
                                    </label>
                                `).join('')}
                            </div>
                        ` : ''}
                        ${users.length > 0 ? `
                            <div style="font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:6px">Einzelpersonen</div>
                            ${users.map(u => `
                                <label class="checkbox-row" style="margin-bottom:6px">
                                    <input type="checkbox" name="share_uid" value="${u.id}" ${selectedSet.has(u.id) ? 'checked' : ''}>
                                    ${esc(u.display_name)} <span style="font-size:12px;color:var(--ink-faint)">(@${esc(u.username)})</span>
                                </label>
                            `).join('')}
                        ` : ''}
                    `;
                }
            } catch { /* ignore */ }

            modal.querySelector('#share-form')?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const ids = [...modal.querySelectorAll('input[name="share_uid"]:checked')].map(i => parseInt(i.value, 10));
                const gids = [...modal.querySelectorAll('input[name="share_gid"]:checked')].map(i => parseInt(i.value, 10));
                await api(`/api/books/${book.id}/shares`, {
                    method: 'PUT',
                    body: { visibility: visSel.value, user_ids: ids, group_ids: gids },
                });
                toast('Freigabe gespeichert.');
                closeModal();
                renderLibrary(container);
            });

            // Re-Upload für Markdown
            modal.querySelector('#btn-do-reupload')?.addEventListener('click', async () => {
                const file = modal.querySelector('#reupload-file')?.files[0];
                if (!file) { toast('Bitte eine Datei auswählen.'); return; }
                const fd = new FormData();
                fd.append('file', file);
                try {
                    const res = await api(`/api/books/${book.id}/reupload`, { method: 'POST', body: fd, isFormData: true });
                    toast(`Aktualisiert (${res.result.reanchored_highlights} Markierungen neu verankert).`);
                    closeModal();
                    renderLibrary(container);
                } catch (err) { toast(err.message); }
            });
        },
    });
}

/* ==========================================================================
   Modal: Stapel-Auto-Kategorisierung (Vorschau & Übernehmen)
   ========================================================================== */
function openAutoCategorizeModal(container) {
    let scope = 'untagged';

    openModal(`
        <div class="modal-header">
            <h2 class="modal-title">Bücher automatisch kategorisieren</h2>
            <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
        </div>
        <p style="font-size:13.5px;color:var(--ink-muted);margin-top:0">
            Normalisiert vorhandene Genres (z. B. englische Verlags-Tags) und schlägt passende deutsche Kategorien anhand von Titel &amp; Beschreibung vor. Du kannst jeden Vorschlag vor dem Speichern anpassen.
        </p>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
            <button class="pill active" id="ac-scope-untagged" type="button">Nur ungetaggte Bücher</button>
            <button class="pill" id="ac-scope-all" type="button">Alle bearbeitbaren Bücher</button>
        </div>
        <div id="ac-body"><div style="font-size:13px;color:var(--ink-muted)">Analysiere Bücher…</div></div>
    `, {
        wide: true,
        async onMount(modal) {
            modal.querySelector('#m-close').onclick = closeModal;
            const bodyEl = modal.querySelector('#ac-body');
            const btnUntagged = modal.querySelector('#ac-scope-untagged');
            const btnAll = modal.querySelector('#ac-scope-all');

            const loadPreview = async () => {
                bodyEl.innerHTML = '<div style="font-size:13px;color:var(--ink-muted)">Analysiere Bücher…</div>';
                try {
                    const res = await api('/api/books/auto-categorize', { method: 'POST', body: { dry_run: true, scope } });
                    const items = res.suggestions || [];
                    if (items.length === 0) {
                        bodyEl.innerHTML = '<div style="font-size:13px;color:var(--ink-muted);padding:12px 0">Alle Bücher in diesem Bereich sind bereits kategorisiert.</div>';
                        return;
                    }
                    bodyEl.innerHTML = `
                        <div class="autocat-list">
                            ${items.map((it, idx) => `
                                <div class="autocat-row">
                                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
                                        <input type="checkbox" name="ac_pick" value="${idx}" ${it.suggested_tags.length > 0 ? 'checked' : ''}>
                                        <strong>${esc(it.title)}</strong>
                                        <span style="font-size:12px;color:var(--ink-muted)">${esc(it.author || '')}</span>
                                    </div>
                                    <input class="input" data-ac-tags="${idx}" value="${esc(it.suggested_tags.join(', '))}" placeholder="Tags kommagetrennt (z. B. Krimi, Thriller)" style="font-size:13px;padding:6px 10px">
                                </div>
                            `).join('')}
                        </div>
                        <div class="modal-footer">
                            <button class="btn btn-ghost" type="button" id="ac-cancel">Abbrechen</button>
                            <button class="btn btn-primary" type="button" id="ac-save">Auswahl speichern</button>
                        </div>
                    `;
                    bodyEl.querySelector('#ac-cancel').onclick = closeModal;
                    bodyEl.querySelector('#ac-save').onclick = async (e) => {
                        const assignments = [];
                        bodyEl.querySelectorAll('input[name="ac_pick"]:checked').forEach(cb => {
                            const idx = parseInt(cb.value, 10);
                            const raw = bodyEl.querySelector(`[data-ac-tags="${idx}"]`)?.value || '';
                            const tags = raw.split(',').map(s => s.trim()).filter(Boolean);
                            assignments.push({ book_id: items[idx].book_id, tags });
                        });
                        if (assignments.length === 0) { toast('Bitte mindestens ein Buch auswählen.'); return; }
                        e.currentTarget.disabled = true;
                        try {
                            const saved = await api('/api/books/auto-categorize', {
                                method: 'POST',
                                body: { dry_run: false, assignments },
                            });
                            toast(`${saved.updated} Buch/Bücher kategorisiert.`);
                            closeModal();
                            await renderLibrary(container);
                        } catch (err) {
                            toast(err.message);
                            e.currentTarget.disabled = false;
                        }
                    };
                } catch (err) {
                    bodyEl.innerHTML = `<div style="color:var(--danger);font-size:13px">${esc(err.message)}</div>`;
                }
            };

            btnUntagged.onclick = () => {
                scope = 'untagged';
                btnUntagged.classList.add('active');
                btnAll.classList.remove('active');
                loadPreview();
            };
            btnAll.onclick = () => {
                scope = 'all';
                btnAll.classList.add('active');
                btnUntagged.classList.remove('active');
                loadPreview();
            };

            await loadPreview();
        },
    });
}
