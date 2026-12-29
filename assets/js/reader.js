import { api, apiUrl, esc, state, toast } from './api.js';
import { navigate } from './app.js';
import { anchorFromCharRange, applyHighlightsToDom, charOffsetFromPoint, collectTextNodes, expandOffsetToWord, findFirstVisibleCharOffset, findVisiblePageCharBounds, getClientRectsForCharRange, getRectForCharOffset, resolveSearchMatchInDom, selectionToAnchor, snapRangeToPunctuation, unwrapMarks, wrapTextRange } from './highlights.js';
import { extractCoverAura, migrateReaderPrefs, READING_PRESETS, resolveReaderProfile, resolveReaderSlot, themeBarMeta, themeForSlot } from './typography.js';
import { getEffectiveUiTheme, getUiMode, setUiMode, UI_BAR_COLORS, UI_MODE_META, UI_MODES } from './theme.js';
import { AMBIENT_GROUPS, AMBIENT_PRESETS, getAmbientPreset, getAmbientState, onAmbientStateChange, playPageTurnSound, setAmbientVolume, setScreenKeepAwake, startAmbient, stopAmbient, triggerHaptic } from './ambient.js';
import { cacheBookForOffline, enqueueOfflineSync, fetchChapterCached, fetchManifestCached, prefetchAdjacentChapters } from './offline.js';
import { createSessionTracker, maybeShowContextBridge, openAusklangOverlay, openLookupPopover, wireFootnotesAndLightbox } from './reader-extras.js';
import { createAudiobookController } from './audiobook.js';
import { fetchAudiobookInfoCached } from './audiobook-offline.js';
import { formatDurationHuman } from './audiobook-sync.js';
import { openFeedbackModal } from './feedback.js';
import { mountPageOverview } from './page-overview.js';

const DEFAULT_PREFS = {
    reader_theme_day: 'paper',  // paper | warm | night | oled
    reader_theme_night: 'night', // night | oled
    ink_color_day: 'ink',       // ink | sepia | graphite | midnight | forest
    ink_color_night: 'ink',
    font_family: 'literata',    // literata | garamond | sourceserif | inter
    font_size: 19,              // 15..28
    line_height: 1.68,          // 1.45..2.0
    margin_size: 'balanced',    // narrow | balanced | wide
    text_align: 'justify',      // justify | left
    first_line_indent: true,
    paper_grain: true,
    paper_grain_level: 'subtle', // off | subtle | strong
    show_shared_highlights: true,
    reading_mode: 'paged',      // paged | scroll
    spread_mode: 'auto',        // auto | single
    page_turn_anim: 'flip',     // flip | fade | none
    auto_zen: true,
    drop_caps: true,
    cover_aura: true,
    book_edge_indicator: true,
    focus_mode: 'off',          // off | paragraph | line
    letter_spacing: 0,          // -0.01..0.06
    font_weight: 400,           // 400 | 500
    measure_ch: 64,             // 52..74
    dimmer_level: 0,            // 0..0.65
    auto_brightness: false,     // Opt-in: Android Lichtsensor-Abdunklung
    haptic_turn: true,
    turn_sound: false,
    volume_keys_turn: true,
    ambient_sound: 'off',
    ambient_volume: 0.35,
    footer_metric: 'chapter_time', // chapter_time | chapter_pages | book_pct
    personal_wpm: 230,
};

const INK_OPTIONS = [
    { key: 'ink', label: 'Tinte', swatch: '#26231E' },
    { key: 'sepia', label: 'Sepia', swatch: '#5A3E28' },
    { key: 'graphite', label: 'Graphit', swatch: '#4B4F54' },
    { key: 'midnight', label: 'Blau', swatch: '#1E3A5F' },
    { key: 'forest', label: 'Wald', swatch: '#264736' },
];

const FONT_MAP = {
    literata: "'Literata', Georgia, serif",
    garamond: "'EB Garamond', Georgia, serif",
    sourceserif: "'Source Serif 4', Georgia, serif",
    inter: "'Inter', system-ui, sans-serif",
};

let activeCleanup = null;
let renderReaderSeq = 0;

export function destroyReader() {
    renderReaderSeq++;
    if (activeCleanup) {
        activeCleanup();
        activeCleanup = null;
    }
}

export async function renderReader(container, bookId, { shareToken = null, startAtMax = false, startChapter = null, startOffset = null, initialMode = 'read' } = {}) {
    destroyReader();
    const myRenderSeq = ++renderReaderSeq;

    const isShared = Boolean(shareToken);
    const apiPrefix = isShared ? `/api/share/${encodeURIComponent(shareToken)}` : `/api/books/${bookId}`;

    container.innerHTML = `<div class="boot-screen"><img class="boot-mark" src="${apiUrl('/assets/icons/bookly-icon.svg')}" alt=""><p>Buch wird aufgeschlagen…</p></div>`;

    let manifestRes, hlRes = { highlights: [] }, bmRes = { bookmarks: [] }, abRes = { has_audiobook: false, tracks: [] };
    try {
        if (isShared) {
            [manifestRes, abRes] = await Promise.all([
                fetchManifestCached(apiPrefix, null),
                fetchAudiobookInfoCached(apiPrefix, null).catch(() => ({ has_audiobook: false, tracks: [] })),
            ]);
        } else {
            [manifestRes, hlRes, bmRes, abRes] = await Promise.all([
                fetchManifestCached(apiPrefix, bookId),
                api(`${apiPrefix}/highlights`).catch(() => ({ highlights: [] })),
                api(`${apiPrefix}/bookmarks`).catch(() => ({ bookmarks: [] })),
                fetchAudiobookInfoCached(apiPrefix, bookId).catch(() => ({ has_audiobook: false, tracks: [] })),
            ]);
        }
    } catch (err) {
        if (isShared) {
            container.innerHTML = `
                <div class="auth-shell">
                    <div class="auth-card">
                        <div class="auth-brand">
                            <span class="brand-emblem brand-emblem-lg"><img src="${apiUrl('/assets/icons/bookly-icon.svg')}" alt="Bookly"></span>
                            <h1 class="auth-brand-title">Buch nicht verfügbar</h1>
                        </div>
                        <p class="auth-subtitle">${esc(err.message || 'Dieser Freigabe-Link ist ungültig oder wurde deaktiviert.')}</p>
                        <a class="btn btn-primary" href="#/">${state.user ? '← Zur Bibliothek' : 'Zur Anmeldung'}</a>
                    </div>
                </div>
            `;
            return;
        }
        toast(err.message);
        navigate('#/');
        return;
    }
    if (myRenderSeq !== renderReaderSeq) return;

    const book = manifestRes.book;
    const manifest = manifestRes.manifest || { chapters: [], total_chars: 0 };
    const audioTracks = Array.isArray(abRes?.tracks) ? abRes.tracks : [];
    const hasAudiobook = audioTracks.length > 0;
    let highlights = hlRes.highlights || [];
    let bookmarks = bmRes.bookmarks || [];

    let savedGuestPrefs = {};
    if (!state.user) {
        try { savedGuestPrefs = JSON.parse(localStorage.getItem('bookly_guest_prefs') || '{}') || {}; } catch { /* ignore */ }
    }
    const prefs = { ...DEFAULT_PREFS, ...migrateReaderPrefs(state.user?.preferences || savedGuestPrefs) };

    const shareProgressKey = isShared ? `bookly_share_progress_${shareToken}` : null;
    if (isShared) {
        try {
            const saved = JSON.parse(localStorage.getItem(shareProgressKey) || 'null');
            if (saved && typeof saved === 'object') {
                book.state = { ...book.state, ...saved };
            }
        } catch { /* ignore */ }
    }

    const prevTitle = document.title;
    document.title = `${book.title} – ${state.siteName}`;

    // PDF-Fallback-Modus
    if (book.format === 'pdf') {
        renderPdfReader(container, book, prefs, { isShared, shareToken, apiPrefix, shareProgressKey, prevTitle });
        return;
    }

    // Kindle-Katalog-Modus (externes Buch ohne lokale Datei)
    if (book.format === 'kindle') {
        const kindleUrl = book.external_url || (book.external_asin ? `https://read.amazon.de/?asin=${encodeURIComponent(book.external_asin)}` : '');
        container.innerHTML = `
            <div class="auth-shell">
                <div class="auth-card" style="max-width:560px">
                    <div style="display:flex;gap:20px;align-items:flex-start;margin-bottom:18px;flex-wrap:wrap">
                        <div class="book-3d" style="width:110px;flex-shrink:0">
                            <div class="book-cover-frame"><img src="${esc(book.cover_url)}" alt="${esc(book.title)}"></div>
                        </div>
                        <div style="flex:1;min-width:200px">
                            <div class="hero-eyebrow" style="margin-bottom:6px">Kindle-Katalog</div>
                            <h1 class="auth-brand-title" style="margin:0 0 6px;text-align:left">${esc(book.title)}</h1>
                            <p style="margin:0 0 12px;color:var(--ink-muted);font-size:14px">${esc(book.author || 'Unbekannter Autor')}</p>
                            <div style="display:flex;gap:8px;flex-wrap:wrap">
                                ${kindleUrl ? `<a class="btn btn-primary btn-sm" href="${esc(kindleUrl)}" target="_blank" rel="noopener">Im Kindle öffnen ↗</a>` : ''}
                                <a class="btn btn-sm" href="#/">← Zur Bibliothek</a>
                            </div>
                        </div>
                    </div>
                    ${highlights.length > 0 ? `
                        <div style="border-top:1px solid var(--border);padding-top:14px;margin-top:6px">
                            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);margin-bottom:10px">Deine Markierungen (${highlights.length})</div>
                            <div style="display:flex;flex-direction:column;gap:10px;max-height:300px;overflow:auto">
                                ${highlights.map(h => `
                                    <blockquote style="margin:0;padding:10px 12px;border-left:3px solid var(--accent);background:var(--bg-subtle);border-radius:0 8px 8px 0;font-size:13.5px">
                                        „${esc(h.quote_exact)}“
                                        ${h.note ? `<div style="margin-top:6px;font-size:12px;color:var(--ink-muted)">Notiz: ${esc(h.note)}</div>` : ''}
                                    </blockquote>
                                `).join('')}
                            </div>
                        </div>
                    ` : '<p style="font-size:13px;color:var(--ink-muted);margin:0">Dieses Buch ist als Kindle-Katalog-Eintrag verknüpft und wird im Amazon Kindle Cloud Reader oder deiner Kindle-App gelesen.</p>'}
                </div>
            </div>
        `;
        activeCleanup = () => { document.title = prevTitle; };
        return;
    }

    const chapters = manifest.chapters || [];
    const localProgressKey = (!isShared && state.user) ? `bookly_progress_u${state.user.id}_b${bookId}` : null;
    if (localProgressKey) {
        try {
            const cached = JSON.parse(localStorage.getItem(localProgressKey) || 'null');
            if (cached && typeof cached === 'object') {
                const serverTs = book.state.last_read_at ? Date.parse(String(book.state.last_read_at).replace(' ', 'T')) : 0;
                if (cached.ts && cached.ts > (Number.isNaN(serverTs) ? 0 : serverTs) + 1500) {
                    book.state.chapter_index = cached.chapter_index ?? book.state.chapter_index;
                    book.state.char_offset = cached.char_offset ?? book.state.char_offset;
                    book.state.progress = cached.progress ?? book.state.progress;
                }
                if ((cached.max_progress || 0) > (book.state.max_progress || 0)) {
                    book.state.max_chapter_index = cached.max_chapter_index ?? book.state.max_chapter_index;
                    book.state.max_char_offset = cached.max_char_offset ?? book.state.max_char_offset;
                    book.state.max_progress = cached.max_progress;
                }
            }
        } catch { /* ignore */ }
    }

    const maxState = {
        chapter_index: Math.min(Math.max(0, book.state.max_chapter_index ?? book.state.chapter_index ?? 0), Math.max(0, chapters.length - 1)),
        char_offset: Math.max(0, book.state.max_char_offset ?? book.state.char_offset ?? 0),
        progress: Math.max(book.state.max_progress || 0, book.state.progress || 0),
    };

    let currentChapter = Math.min(
        Math.max(0, startChapter !== null ? startChapter : (startAtMax ? maxState.chapter_index : (book.state.chapter_index || 0))),
        Math.max(0, chapters.length - 1)
    );
    let currentPage = 0;
    let totalPages = 1;
    let pageStepPx = 0;
    let lastInnerW = 0;
    let lastInnerH = 0;
    let lastColGap = 48;
    let lastColW = 0;
    let lastIsSpread = false;
    let zenMode = false;
    let zenPeek = false;
    let zenPillTimer = null;
    let zenLayoutTimer = null;
    let flipCancel = null;
    let turnSeq = 0;
    let drawerOpen = false;
    let drawerTab = 'toc'; // toc | pages | bookmarks | highlights | search
    let drawerHlScope = 'own'; // own | shared
    let overviewChapter = currentChapter;
    let overviewController = null;
    let drawerWasDesktop = false;
    let settingsOpen = false;
    let ambientOpen = false;
    let pendingTargetOffset = startOffset !== null ? Math.max(0, startOffset) : (startAtMax ? maxState.char_offset : (book.state.char_offset || 0));
    let saveTimer = null;
    let chapterReady = false;
    let isLoadingChapter = false;
    let chapterLoadSeq = 0;
    let lastPageTurnMs = 0;
    let reachedBookEndAtMs = 0;
    let lastBookEndToastMs = 0;
    let isDestroyed = false;
    let activeHlPopover = null; // { anchor, existingHl }
    let selectionTimer = null;
    let didSwipeRecently = false;
    let autoZenTurnCount = 0;
    let initialLoadDone = false;
    let thumbAnchor = null; // { chapter_index, char_offset, label }
    let thumbAnchorTimer = null;
    let thumbFadeTimer = null;
    let sleepTimerId = null;
    let sleepEndMs = 0;
    let sleepAtChapterEnd = false;
    let sleepTickId = null;
    let wakeInactivityTimer = null;

    const sessionTracker = createSessionTracker({
        bookId,
        isShared,
        initialWpm: prefs.personal_wpm || 230,
        onWpmUpdate: (wpm) => { prefs.personal_wpm = wpm; },
    });

    const resolvePaperGrainLevel = () => {
        if (prefs.paper_grain_level === 'off' || prefs.paper_grain_level === 'subtle' || prefs.paper_grain_level === 'strong') {
            return prefs.paper_grain_level;
        }
        return prefs.paper_grain === false ? 'off' : 'subtle';
    };

    const getVisibleHighlights = () => highlights.filter(h => (
        prefs.show_shared_highlights !== false || h.is_own !== false
    ));

    function applyVisibleHighlights() {
        const chMarks = getVisibleHighlights().filter(h => Number(h.chapter_index) === Number(currentChapter));
        applyHighlightsToDom(contentEl, chMarks);
    }

    const initialProfile = resolveReaderProfile(prefs);
    const initialGrainLevel = resolvePaperGrainLevel();

    container.innerHTML = `
        <div class="reader-shell" id="reader-shell" data-reader-theme="${esc(initialProfile.theme)}" data-reader-ink="${esc(initialProfile.ink)}" data-paper-grain="${initialGrainLevel === 'off' ? '0' : initialGrainLevel}" data-book-edge="${prefs.book_edge_indicator !== false ? '1' : '0'}">
            <div class="reader-paper-grain"></div>
            <div class="reader-dimmer-overlay" id="r-dimmer-overlay"></div>
            <div class="reader-dimmer-hud" id="r-dimmer-hud"></div>
            <div class="reader-zen-top-sensor" id="r-zen-sensor" aria-hidden="true"></div>
            <button class="reader-zen-pill" id="r-zen-exit-pill" type="button" title="Vollbild verlassen (Esc)">✕ Vollbild verlassen</button>

            <header class="reader-chrome-top" id="r-chrome-top">
                <div class="reader-chrome-actions reader-chrome-left">
                    <button class="reader-icon-btn reader-icon-btn-labeled" id="r-back" aria-label="${state.user ? 'Zurück zur Bibliothek' : 'Zur Anmeldung'}" title="${state.user ? 'Zurück zur Bibliothek' : 'Zur Anmeldung'}">
                        <svg class="reader-svg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
                        <span class="reader-btn-label">${state.user ? 'Bibliothek' : 'Anmelden'}</span>
                    </button>
                    <button class="reader-icon-btn reader-icon-btn-labeled" id="r-drawer-btn" aria-label="${isShared ? 'Inhalt & Suche' : 'Inhalt, Lesezeichen, Markierungen & Suche'}" title="${isShared ? 'Inhalt & Suche' : 'Inhalt, Lesezeichen, Markierungen & Suche'}">
                        <svg class="reader-svg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h12"/></svg>
                        <span class="reader-btn-label">Inhalt</span>
                    </button>
                </div>
                <div class="reader-title-bar">
                    <span class="reader-book-title">${esc(book.title)}</span>
                    <span class="reader-chapter-name" id="r-chapter-label"></span>
                </div>
                <div class="reader-chrome-actions reader-chrome-right">
                    ${hasAudiobook ? `<button class="reader-icon-btn" id="r-audio-btn" aria-label="Ab hier vorlesen / Hörbuch" title="Ab hier vorlesen / Hörbuch"><svg class="reader-svg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4" height="7" rx="2"/><rect x="17" y="13" width="4" height="7" rx="2"/></svg></button>` : ''}
                    <button class="reader-icon-btn" id="r-ambient-btn" aria-label="Klangwelten & Einschlaftimer" title="Klangwelten & Einschlaftimer"><svg class="reader-svg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.2 8.7 4.2 4.2 0 0 0 7 18z"/></svg></button>
                    <button class="reader-icon-btn" id="r-search-btn" aria-label="Im Buch suchen" title="Im Buch suchen"><svg class="reader-svg-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg></button>
                    <button class="reader-icon-btn reader-icon-btn-aa" id="r-settings-btn" aria-label="Typografie & Ansicht" title="Typografie & Ansicht"><span class="reader-aa-icon">Aa</span></button>
                    <button class="reader-icon-btn" id="r-zen-btn" aria-label="Zen- / Vollbildmodus (Z)" title="Zen- / Vollbildmodus (Z)"><svg class="reader-svg-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/></svg></button>
                </div>
            </header>

            <div class="reader-stage" id="r-stage">
                <div class="book-edge-stack book-edge-left" id="r-edge-left" aria-hidden="true"></div>
                <div class="book-edge-stack book-edge-right" id="r-edge-right" aria-hidden="true"></div>
                <div class="reader-focus-line-band" id="r-focus-line" aria-hidden="true"></div>
                ${!isShared ? `<button class="silk-bookmark-btn" id="r-silk-bookmark" type="button" title="Seiden-Lesezeichen setzen"><span class="silk-bookmark-ribbon"></span></button>` : ''}
                <div class="reader-gutter"></div>
                <div class="reader-tap-zone reader-tap-prev" id="r-prev" title="Vorherige Seite">‹</div>
                <div class="reader-viewport" id="r-viewport">
                    <div class="reader-columns-clip" id="r-columns-clip">
                        <div class="reader-columns" id="r-columns">
                            <article class="book-content" id="r-content" lang="${esc(book.language || 'de')}"></article>
                            <div class="scroll-chapter-nav" id="r-scroll-nav" style="display:none">
                                <button class="btn btn-sm" id="r-scroll-prev">← Vorheriges Kapitel</button>
                                <button class="btn btn-primary btn-sm" id="r-scroll-next">Nächstes Kapitel →</button>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="reader-audio-hl-overlay" id="r-audio-hl-overlay" aria-hidden="true"></div>
                <div class="reader-sel-overlay" id="r-sel-overlay">
                    <div class="sel-rects-layer" id="r-sel-rects"></div>
                    <div class="sel-handle sel-handle-start" id="r-sel-handle-start" hidden></div>
                    <div class="sel-handle sel-handle-end" id="r-sel-handle-end" hidden></div>
                    <div class="sel-edge-hint sel-edge-prev" id="r-sel-edge-prev" aria-hidden="true">‹</div>
                    <div class="sel-edge-hint sel-edge-next" id="r-sel-edge-next" aria-hidden="true">›</div>
                </div>
                <div class="reader-flip-layer" id="r-flip-layer" aria-hidden="true"></div>
                <div class="reader-tap-zone reader-tap-next" id="r-next" title="Nächste Seite">›</div>
            </div>

            <div id="r-audio-bar-slot"></div>

            <div class="chapter-comb-zen" id="r-comb-zen" aria-hidden="true">
                <div class="chapter-comb-fill" id="r-comb-zen-fill" style="width:0%"></div>
            </div>

            <footer class="reader-chrome-bottom" id="r-chrome-bottom">
                <span id="r-page-info" style="cursor:pointer" title="Tippen zum Wechseln (Kapitel-Restzeit / Seiten / %)">Seite 1 / 1</span>
                <div class="reader-scrubber-wrap" id="r-scrubber" title="Über den Buchschnitt ziehen">
                    <div class="reader-scrubber-track" id="r-scrubber-track">
                        <div class="reader-scrubber-fill" id="r-scrubber-fill" style="width:0%"></div>
                    </div>
                </div>
                <div class="reader-footer-right">
                    <span id="r-sleep-badge" class="sleep-badge" hidden></span>
                    <button class="reader-furthest-pill" id="r-jump-furthest" type="button" hidden title="Zum weitesten gelesenen Stand springen"></button>
                    <span id="r-book-pct">0 %</span>
                </div>
            </footer>

            <div id="r-settings-slot"></div>
            <div id="r-ambient-slot"></div>
            <div id="r-drawer-slot"></div>
            <div id="r-hl-pop-slot"></div>
            <div id="r-hl-tip-slot"></div>
            <div id="r-extras-slot"></div>
            <div id="r-thumb-slot"></div>
            <div id="r-audio-return-slot"></div>
            <div id="r-audio-full-slot"></div>
            <div id="r-scrubber-preview-slot"></div>
        </div>
    `;

    const shell = document.getElementById('reader-shell');
    const viewport = document.getElementById('r-viewport');
    const columnsEl = document.getElementById('r-columns');
    const contentEl = document.getElementById('r-content');
    const scrollNavEl = document.getElementById('r-scroll-nav');
    const flipLayer = document.getElementById('r-flip-layer');
    let audiobook = null;

    function syncAndroidReaderTheme(effectiveTheme) {
        const [color, isDark] = themeBarMeta(effectiveTheme);
        try { window.BooklyAndroid?.setSystemBars?.(color, isDark); } catch { /* silent */ }
    }

    function applyDimmer() {
        const overlay = document.getElementById('r-dimmer-overlay');
        if (!overlay) return;
        const lvl = Math.max(0, Math.min(0.65, Number(prefs.dimmer_level) || 0));
        overlay.style.background = lvl > 0.01 ? `rgba(14, 10, 6, ${lvl.toFixed(3)})` : 'rgba(14, 10, 6, 0)';
    }

    function applyCoverAura(isDark) {
        if (prefs.cover_aura === false) {
            shell.style.removeProperty('--r-aura');
            return;
        }
        extractCoverAura(book.cover_url, isDark).then((color) => {
            if (!isDestroyed && color && prefs.cover_aura !== false) {
                shell.style.setProperty('--r-aura', color);
            }
        });
    }

    function applyTypography() {
        const { theme: effectiveTheme, ink } = resolveReaderProfile(prefs);
        const isDark = effectiveTheme === 'night' || effectiveTheme === 'oled';
        shell.setAttribute('data-reader-theme', effectiveTheme);
        syncAndroidReaderTheme(effectiveTheme);
        applyCoverAura(isDark);
        shell.setAttribute('data-reader-ink', ink);
        const grainLvl = resolvePaperGrainLevel();
        shell.setAttribute('data-paper-grain', grainLvl === 'off' ? '0' : grainLvl);
        shell.setAttribute('data-book-edge', prefs.book_edge_indicator !== false ? '1' : '0');
        shell.classList.toggle('mode-scroll', prefs.reading_mode === 'scroll');
        shell.classList.toggle('focus-mode-line', prefs.focus_mode === 'line');
        contentEl.classList.toggle('has-dropcaps', prefs.drop_caps !== false);
        contentEl.classList.toggle('focus-mode-paragraph', prefs.focus_mode === 'paragraph');

        const marginMap = { narrow: '28px', balanced: '56px', wide: '96px' };
        shell.style.setProperty('--r-font', FONT_MAP[prefs.font_family] || FONT_MAP.literata);
        shell.style.setProperty('--r-size', `${prefs.font_size}px`);
        shell.style.setProperty('--r-lh', String(prefs.line_height));
        shell.style.setProperty('--r-ls', `${prefs.letter_spacing || 0}em`);
        shell.style.setProperty('--r-fw', String(prefs.font_weight || 400));
        shell.style.setProperty('--r-measure-ch', `${prefs.measure_ch || 64}ch`);
        shell.style.setProperty('--r-margin-x', window.innerWidth < 720 ? '20px' : (marginMap[prefs.margin_size] || '56px'));
        shell.style.setProperty('--r-align', prefs.text_align === 'left' ? 'left' : 'justify');
        shell.style.setProperty('--r-indent', prefs.first_line_indent ? '1.4em' : '0');
        shell.style.setProperty('--r-p-gap', prefs.first_line_indent ? '0.18em' : '0.85em');

        applyDimmer();
        scrollNavEl.style.display = prefs.reading_mode === 'scroll' ? 'flex' : 'none';
        layoutPagination();
    }

    function layoutPagination(keepOffset = null) {
        if (prefs.reading_mode === 'scroll') {
            shell.classList.remove('is-spread');
            columnsEl.style.width = '';
            columnsEl.style.height = '';
            columnsEl.style.columnCount = '';
            columnsEl.style.columnWidth = '';
            columnsEl.style.columnGap = '';
            columnsEl.style.transform = '';
            updateFooterInfo();
            return;
        }

        const stageRect = document.getElementById('r-stage')?.getBoundingClientRect();
        const availableW = stageRect ? stageRect.width : window.innerWidth;
        const isSpread = (prefs.spread_mode !== 'single') && (availableW >= 1080);

        // Klasse vor der Viewport-Messung setzen, da :not(.is-spread) die max-width des Viewports begrenzt
        shell.classList.toggle('is-spread', isSpread);

        const vpRect = viewport.getBoundingClientRect();
        const style = getComputedStyle(viewport);
        const padL = parseFloat(style.paddingLeft) || 0;
        const padR = parseFloat(style.paddingRight) || 0;
        const padT = parseFloat(style.paddingTop) || 0;
        const padB = parseFloat(style.paddingBottom) || 0;

        const innerW = Math.max(240, Math.floor(vpRect.width - padL - padR));
        const innerH = Math.max(200, Math.floor(vpRect.height - padT - padB));
        const gap = isSpread ? 72 : 48;
        const colW = isSpread ? (innerW - gap) / 2 : innerW;
        lastInnerW = innerW;
        lastInnerH = innerH;
        lastColGap = gap;
        lastColW = colW;
        lastIsSpread = isSpread;

        columnsEl.style.width = `${innerW}px`;
        columnsEl.style.height = `${innerH}px`;
        columnsEl.style.columnCount = isSpread ? '2' : '1';
        columnsEl.style.columnWidth = `${colW}px`;
        columnsEl.style.columnGap = `${gap}px`;
        columnsEl.style.columnFill = 'auto';

        // Gesamtbreite der erzeugten Spalten messen
        columnsEl.style.transform = 'translateX(0px)';
        const scrollW = columnsEl.scrollWidth;
        pageStepPx = innerW + gap;
        totalPages = Math.max(1, Math.ceil((scrollW + gap - 4) / pageStepPx));

        if (keepOffset !== null && keepOffset > 0) {
            jumpToCharOffsetInCurrentChapter(keepOffset);
        } else {
            currentPage = Math.min(currentPage, totalPages - 1);
            columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
        }
        updateFooterInfo();
        audiobook?.onLayoutChanged();
    }

    function jumpToCharOffsetInCurrentChapter(charOffset) {
        if (prefs.reading_mode === 'scroll') {
            const rect = getRectForCharOffset(contentEl, charOffset);
            if (rect) {
                viewport.scrollTop += rect.top - viewport.getBoundingClientRect().top - 40;
            }
            return;
        }
        columnsEl.style.transform = 'translateX(0px)';
        const rect = getRectForCharOffset(contentEl, charOffset);
        if (rect && pageStepPx > 0) {
            const vpLeft = viewport.getBoundingClientRect().left + (parseFloat(getComputedStyle(viewport).paddingLeft) || 0);
            const relX = rect.left - vpLeft;
            currentPage = Math.max(0, Math.min(totalPages - 1, Math.floor((relX + 4) / pageStepPx)));
            columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
        }
    }

    function estimateCurrentCharOffset() {
        const vpRect = viewport.getBoundingClientRect();
        const exact = findFirstVisibleCharOffset(contentEl, vpRect, prefs.reading_mode);
        if (exact !== null) return exact;

        const ch = chapters[currentChapter];
        const chChars = ch ? (ch.char_count || 0) : 0;
        if (prefs.reading_mode === 'scroll') {
            const maxScroll = Math.max(1, viewport.scrollHeight - viewport.clientHeight);
            const frac = Math.max(0, Math.min(1, viewport.scrollTop / maxScroll));
            return Math.round(chChars * frac);
        }
        if (totalPages <= 1) return 0;
        return Math.round(chChars * (currentPage / totalPages));
    }

    function computeBookProgress() {
        const total = Math.max(1, manifest.total_chars || 1);
        let before = 0;
        for (let i = 0; i < currentChapter; i++) {
            before += chapters[i]?.char_count || 0;
        }
        const chChars = chapters[currentChapter]?.char_count || 0;
        const fracInCh = prefs.reading_mode === 'scroll'
            ? Math.max(0, Math.min(1, viewport.scrollTop / Math.max(1, viewport.scrollHeight - viewport.clientHeight)))
            : (totalPages <= 1 ? 1 : (currentPage + 1) / totalPages);
        return Math.max(0, Math.min(1, (before + chChars * fracInCh) / total));
    }

    function isFurthestAhead(curProgress = computeBookProgress()) {
        if (maxState.chapter_index > currentChapter) return true;
        if (maxState.chapter_index === currentChapter && maxState.progress - curProgress >= 0.015) return true;
        return false;
    }

    function updateFooterInfo() {
        if (isDestroyed) return;
        const chLabel = document.getElementById('r-chapter-label');
        const pctEl = document.getElementById('r-book-pct');
        const pageEl = document.getElementById('r-page-info');
        if (!chLabel || !pctEl || !pageEl) return;

        const ch = chapters[currentChapter];
        const curProgress = computeBookProgress();
        if (chapterReady) {
            const curOff = estimateCurrentCharOffset();
            if (
                currentChapter > maxState.chapter_index
                || (currentChapter === maxState.chapter_index && curOff > maxState.char_offset)
                || curProgress > maxState.progress + 0.0005
            ) {
                maxState.chapter_index = currentChapter;
                maxState.char_offset = curOff;
                maxState.progress = Math.max(maxState.progress, curProgress);
            }
        }
        chLabel.textContent = ch ? ch.title : '';
        const pct = Math.round(curProgress * 100);
        const maxPct = Math.round(maxState.progress * 100);
        pctEl.textContent = `${pct} %`;

        // Persönliche Kapitel-Restzeit / Seiten / Prozent (#3)
        const chChars = ch?.char_count || 0;
        const fracInCh = prefs.reading_mode === 'scroll'
            ? Math.max(0, Math.min(1, viewport.scrollTop / Math.max(1, viewport.scrollHeight - viewport.clientHeight)))
            : (totalPages <= 1 ? 1 : (currentPage + 1) / totalPages);
        const remWordsInCh = Math.max(0, Math.round((chChars * (1 - fracInCh)) / 5.5));
        const wpm = sessionTracker.getWpm() || 230;
        const remMinInCh = Math.max(1, Math.round(remWordsInCh / wpm));
        const remPagesInCh = Math.max(0, totalPages - (currentPage + 1));

        if (prefs.reading_mode === 'scroll') {
            pageEl.textContent = `Kap. ${currentChapter + 1}/${chapters.length} · noch ~${remMinInCh} Min.`;
        } else if (prefs.footer_metric === 'chapter_time') {
            pageEl.textContent = remPagesInCh === 0
                ? `Kapitelende · S. ${currentPage + 1}/${totalPages}`
                : `Noch ~${remMinInCh} Min. im Kapitel · S. ${currentPage + 1}/${totalPages}`;
        } else if (prefs.footer_metric === 'chapter_pages') {
            pageEl.textContent = remPagesInCh === 0
                ? `Letzte Seite im Kapitel`
                : `Noch ${remPagesInCh} ${remPagesInCh === 1 ? 'Seite' : 'Seiten'} im Kapitel`;
        } else {
            pageEl.textContent = `Seite ${currentPage + 1} / ${totalPages} · Kap. ${currentChapter + 1}/${chapters.length}`;
        }

        // Physischer Buchschnitt / Seitenstapel (#6) & Kapitel-Kamm (#9)
        const edgeL = document.getElementById('r-edge-left');
        const edgeR = document.getElementById('r-edge-right');
        if (edgeL && edgeR) {
            const maxEdgePx = window.innerWidth < 720 ? 7 : 12;
            edgeL.style.width = `${Math.round(curProgress * maxEdgePx)}px`;
            edgeR.style.width = `${Math.round((1 - curProgress) * maxEdgePx)}px`;
            edgeL.classList.toggle('has-width', Math.round(curProgress * maxEdgePx) > 0);
            edgeR.classList.toggle('has-width', Math.round((1 - curProgress) * maxEdgePx) > 0);
        }
        const combFill = document.getElementById('r-comb-zen-fill');
        if (combFill) combFill.style.width = `${(curProgress * 100).toFixed(2)}%`;
        const scrubFill = document.getElementById('r-scrubber-fill');
        if (scrubFill) scrubFill.style.width = `${(curProgress * 100).toFixed(2)}%`;

        // Seiden-Lesezeichen Status für aktuelle Stelle (#8)
        const silkBtn = document.getElementById('r-silk-bookmark');
        if (silkBtn && chapterReady) {
            const curOff = estimateCurrentCharOffset();
            const hasHere = bookmarks.some(b => b.chapter_index === currentChapter && Math.abs(b.char_offset - curOff) < 350);
            silkBtn.classList.toggle('is-active', hasHere);
        }

        const jumpBtn = document.getElementById('r-jump-furthest');
        if (jumpBtn) {
            if (isFurthestAhead(curProgress)) {
                jumpBtn.hidden = false;
                jumpBtn.textContent = `» Max ${maxPct} %`;
            } else {
                jumpBtn.hidden = true;
            }
        }
    }

    function scheduleProgressSave() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => saveProgressNow({ keepalive: false }), 700);
    }

    async function saveProgressNow({ keepalive = false, resetMax = false, override = null } = {}) {
        if (!chapterReady && !override) return;
        clearTimeout(saveTimer);
        saveTimer = null;

        const effCh = override?.chapter_index ?? currentChapter;
        const charOffset = override?.char_offset ?? estimateCurrentCharOffset();
        const progress = override?.progress ?? computeBookProgress();
        const audioState = audiobook ? audiobook.getCurrentAudioState() : null;
        const audioTimeSec = override?.audio_time_sec ?? (audioState?.audio_time_sec ?? book.state.audio_time_sec ?? 0);
        const lastMode = override?.last_mode ?? (audioState?.last_mode ?? 'read');
        if (resetMax) {
            maxState.chapter_index = effCh;
            maxState.char_offset = charOffset;
            maxState.progress = progress;
        } else if (
            effCh > maxState.chapter_index
            || (effCh === maxState.chapter_index && charOffset > maxState.char_offset)
            || progress > maxState.progress + 0.0005
        ) {
            maxState.chapter_index = effCh;
            maxState.char_offset = charOffset;
            maxState.progress = Math.max(maxState.progress, progress);
        }

        const payload = {
            chapter_index: effCh,
            char_offset: charOffset,
            progress,
            audio_time_sec: audioTimeSec,
            last_mode: lastMode,
            ...(resetMax ? { reset_max: true } : {}),
        };

        if (isShared) {
            try {
                localStorage.setItem(shareProgressKey, JSON.stringify({
                    ...payload,
                    max_chapter_index: maxState.chapter_index,
                    max_char_offset: maxState.char_offset,
                    max_progress: maxState.progress,
                }));
            } catch { /* silent */ }
            return;
        }

        if (localProgressKey) {
            try {
                localStorage.setItem(localProgressKey, JSON.stringify({
                    ...payload,
                    max_chapter_index: maxState.chapter_index,
                    max_char_offset: maxState.char_offset,
                    max_progress: maxState.progress,
                    ts: Date.now(),
                }));
            } catch { /* silent */ }
        }

        if (keepalive) {
            try {
                fetch(apiUrl(`/api/books/${bookId}/progress`), {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-CSRF-Token': state.csrfToken,
                    },
                    body: JSON.stringify(payload),
                    credentials: 'same-origin',
                    keepalive: true,
                }).catch(() => {});
            } catch { /* silent */ }
            return;
        }

        try {
            const res = await api(`/api/books/${bookId}/progress`, { method: 'PUT', body: payload });
            if (res && typeof res.max_progress === 'number') {
                maxState.chapter_index = res.max_chapter_index ?? maxState.chapter_index;
                maxState.char_offset = res.max_char_offset ?? maxState.char_offset;
                maxState.progress = res.max_progress;
            }
        } catch {
            enqueueOfflineSync(`/api/books/${bookId}/progress`, 'PUT', payload).catch(() => {});
        }
    }

    function jumpToFurthest() {
        if (maxState.chapter_index !== currentChapter) {
            loadChapter(maxState.chapter_index, maxState.char_offset, false);
        } else {
            layoutPagination(maxState.char_offset);
            updateFooterInfo();
            scheduleProgressSave();
        }
    }

    function clearThumbAnchorTimers() {
        clearTimeout(thumbAnchorTimer);
        clearTimeout(thumbFadeTimer);
        thumbAnchorTimer = null;
        thumbFadeTimer = null;
    }

    function scheduleThumbAnchorAutoHide(delayMs = 5500) {
        clearThumbAnchorTimers();
        thumbAnchorTimer = setTimeout(() => {
            const pill = document.getElementById('r-thumb-return');
            if (pill) pill.classList.add('is-fading');
            thumbFadeTimer = setTimeout(() => {
                thumbAnchor = null;
                const slot = document.getElementById('r-thumb-slot');
                if (slot) slot.innerHTML = '';
            }, 260);
        }, delayMs);
    }

    function pushThumbAnchor() {
        if (!chapterReady) return;
        const chTitle = chapters[currentChapter]?.title || `Kap. ${currentChapter + 1}`;
        thumbAnchor = {
            chapter_index: currentChapter,
            char_offset: estimateCurrentCharOffset(),
            label: `${chTitle} · S. ${currentPage + 1}`,
        };
        renderThumbReturnPill();
    }

    function renderThumbReturnPill() {
        clearThumbAnchorTimers();
        const slot = document.getElementById('r-thumb-slot');
        if (!slot) return;
        if (!thumbAnchor) { slot.innerHTML = ''; return; }
        slot.innerHTML = `
            <button class="thumb-return-pill" id="r-thumb-return" type="button">
                <span>← Zurück zu ${esc(thumbAnchor.label)}</span>
                <span id="r-thumb-dismiss" style="opacity:0.65;padding-left:6px">✕</span>
            </button>
        `;
        const pillEl = slot.querySelector('#r-thumb-return');
        pillEl?.addEventListener('mouseenter', () => clearThumbAnchorTimers());
        pillEl?.addEventListener('mouseleave', () => {
            if (thumbAnchor) scheduleThumbAnchorAutoHide(3500);
        });
        slot.querySelector('#r-thumb-dismiss')?.addEventListener('click', (e) => {
            e.stopPropagation();
            clearThumbAnchorTimers();
            thumbAnchor = null;
            renderThumbReturnPill();
        });
        pillEl?.addEventListener('click', async () => {
            clearThumbAnchorTimers();
            const target = thumbAnchor;
            thumbAnchor = null;
            renderThumbReturnPill();
            if (!target) return;
            if (target.chapter_index !== currentChapter) {
                await loadChapter(target.chapter_index, target.char_offset, false);
            } else {
                layoutPagination(target.char_offset);
                updateFooterInfo();
                scheduleProgressSave();
            }
        });
        scheduleThumbAnchorAutoHide(5500);
    }

    function renderChapterCombTicks() {
        const total = Math.max(1, manifest.total_chars || 1);
        const combZen = document.getElementById('r-comb-zen');
        const scrubTrack = document.getElementById('r-scrubber-track');
        if (combZen) {
            combZen.querySelectorAll('.chapter-comb-tick').forEach(n => n.remove());
        }
        if (scrubTrack) {
            scrubTrack.querySelectorAll('.reader-scrubber-tick, .reader-scrubber-hl').forEach(n => n.remove());
        }
        let acc = 0;
        for (let i = 0; i < chapters.length; i++) {
            if (i > 0) {
                const pct = (acc / total) * 100;
                if (combZen) {
                    const t = document.createElement('span');
                    t.className = 'chapter-comb-tick';
                    t.style.left = `${pct.toFixed(2)}%`;
                    combZen.appendChild(t);
                }
                if (scrubTrack) {
                    const t2 = document.createElement('span');
                    t2.className = 'reader-scrubber-tick';
                    t2.style.left = `${pct.toFixed(2)}%`;
                    scrubTrack.appendChild(t2);
                }
            }
            acc += chapters[i]?.char_count || 0;
        }
        const visibleHls = getVisibleHighlights();
        if (scrubTrack && visibleHls.length > 0) {
            for (const hl of visibleHls) {
                let before = 0;
                for (let j = 0; j < hl.chapter_index; j++) before += chapters[j]?.char_count || 0;
                const pct = Math.min(99, Math.max(1, ((before + (hl.start_offset || 0)) / total) * 100));
                const dot = document.createElement('span');
                dot.className = hl.is_own === false ? 'reader-scrubber-hl is-shared' : 'reader-scrubber-hl';
                dot.style.left = `${pct.toFixed(2)}%`;
                scrubTrack.appendChild(dot);
            }
        }
    }

    function isReaderBlockedByOverlay() {
        if (drawerOpen || settingsOpen || ambientOpen) return true;
        if (document.getElementById('r-ausklang')) return true;
        if (document.getElementById('r-lookup-pop')) return true;
        const modalRoot = document.getElementById('modal-root');
        if (modalRoot && modalRoot.innerHTML.trim() !== '') return true;
        return false;
    }

    function noteIfAtBookEnd() {
        if (currentChapter === chapters.length - 1 && currentPage >= totalPages - 1) {
            reachedBookEndAtMs = Date.now();
        }
    }

    async function loadChapter(idx, targetOffset = 0, goToEnd = false, targetPage = null) {
        if (idx < 0 || idx >= chapters.length) return false;
        const seq = ++chapterLoadSeq;
        isLoadingChapter = true;
        clearTimeout(zenLayoutTimer);
        hideNoteTooltip();
        closeHighlightPopover();

        let res;
        try {
            res = await fetchChapterCached(apiPrefix, isShared ? null : bookId, idx);
        } catch (err) {
            if (seq === chapterLoadSeq) isLoadingChapter = false;
            toast(err.message);
            return false;
        }
        if (isDestroyed || seq !== chapterLoadSeq) return false;

        try {
            currentChapter = idx;
            contentEl.innerHTML = res.html;
            audiobook?.onChapterChangedExternally(idx);

            // Unsichtbares Prefetching für nächstes & vorheriges Kapitel (#14)
            prefetchAdjacentChapters(apiPrefix, isShared ? null : bookId, idx, chapters.length);

            // Interne EPUB-Kapitel-Links verdrahten (inkl. Daumen-Anker)
            contentEl.querySelectorAll('a[data-chapter-href]').forEach(a => {
                a.addEventListener('click', (e) => {
                    e.preventDefault();
                    pushThumbAnchor();
                    const ref = a.getAttribute('data-chapter-href') || '';
                    const [chIdxStr] = ref.split('#');
                    const targetIdx = parseInt(chIdxStr, 10);
                    if (!Number.isNaN(targetIdx)) loadChapter(targetIdx, 0);
                });
            });

            // Inline-Fußnoten & Bild-Lightbox verdrahten (#21)
            wireFootnotesAndLightbox(contentEl, document.getElementById('r-extras-slot'));

            // Fokus-Linse initialisieren (#13)
            const firstP = contentEl.querySelector('p');
            if (firstP) firstP.classList.add('is-focused-p');

            // Markierungen dieses Kapitels anwenden (eigene + optional geteilte)
            applyVisibleHighlights();

            currentPage = 0;
            viewport.scrollTop = 0;
            chapterReady = false;
            applyTypography();

            if (targetPage !== null && prefs.reading_mode === 'paged') {
                currentPage = Math.max(0, Math.min(totalPages - 1, targetPage));
                columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
            } else if (goToEnd && prefs.reading_mode === 'paged') {
                currentPage = Math.max(0, totalPages - 1);
                columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
            } else if (targetOffset > 0) {
                layoutPagination(targetOffset);
            }

            chapterReady = true;
            noteIfAtBookEnd();
            updateFooterInfo();
            scheduleProgressSave();
            if (drawerOpen) renderDrawer();

            if (!initialLoadDone) {
                initialLoadDone = true;
                renderChapterCombTicks();
                // „Wo war ich?“-Kontextbrücke nach > 4 Std. Pause (#2)
                maybeShowContextBridge({
                    slot: document.getElementById('r-extras-slot'),
                    book,
                    contentEl,
                    currentOffset: targetOffset || estimateCurrentCharOffset(),
                    highlights,
                });
                // Auto-Offline-Buchcache still im Hintergrund (#19)
                if (!isShared && state.user && navigator.onLine && chapters.length <= 80) {
                    setTimeout(() => {
                        if (!isDestroyed) cacheBookForOffline(bookId).catch(() => {});
                    }, 2500);
                }
            }

            // Nach Font- oder Bild-Ladevorgang sauber auf die Zielposition nachjustieren
            const loadedChapter = currentChapter;
            const anchorTarget = (goToEnd || targetPage !== null) ? null : targetOffset;
            const anchorPage = targetPage;
            const reanchor = () => {
                if (isDestroyed || currentChapter !== loadedChapter || isLoadingChapter) return;
                if (anchorPage !== null && prefs.reading_mode === 'paged') {
                    layoutPagination();
                    currentPage = Math.max(0, Math.min(totalPages - 1, anchorPage));
                    columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
                    updateFooterInfo();
                } else if (goToEnd && prefs.reading_mode === 'paged') {
                    layoutPagination();
                    currentPage = Math.max(0, totalPages - 1);
                    columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
                    updateFooterInfo();
                } else if (anchorTarget && anchorTarget > 0) {
                    layoutPagination(anchorTarget);
                }
            };
            if (document.fonts && document.fonts.ready) {
                document.fonts.ready.then(reanchor).catch(() => {});
            }
            contentEl.querySelectorAll('img').forEach((img) => {
                if (!img.complete) img.addEventListener('load', reanchor, { once: true });
            });
            return true;
        } finally {
            if (seq === chapterLoadSeq) {
                isLoadingChapter = false;
            }
        }
    }

    function cloneViewportSnapshot(shiftHalfLeft = false) {
        const snap = viewport.cloneNode(true);
        snap.removeAttribute('id');
        snap.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
        snap.style.position = 'absolute';
        snap.style.top = '0';
        snap.style.left = shiftHalfLeft ? '-100%' : '0';
        snap.style.width = shiftHalfLeft ? '200%' : (shell.classList.contains('is-spread') ? '200%' : '100%');
        snap.style.height = '100%';
        snap.style.pointerEvents = 'none';
        return snap;
    }

    function cancelFlipAnimation() {
        if (flipCancel) {
            flipCancel();
            flipCancel = null;
        }
        flipLayer.innerHTML = '';
    }

    async function runPageTurn(direction, applyNewStateFn) {
        const myTurnSeq = ++turnSeq;
        hideNoteTooltip();
        closeHighlightPopover();
        if (zenMode && zenPeek) setZenPeek(false);

        const anim = prefs.page_turn_anim || 'flip';
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (anim === 'none' || reduced || prefs.reading_mode === 'scroll') {
            cancelFlipAnimation();
            await applyNewStateFn();
            return;
        }

        cancelFlipAnimation();
        const isSpread = shell.classList.contains('is-spread');
        const stageRect = document.getElementById('r-stage')?.getBoundingClientRect();
        const vpRect = viewport.getBoundingClientRect();
        const vpLeft = stageRect ? (vpRect.left - stageRect.left) : 0;
        const stageW = vpRect.width;

        if (anim === 'fade') {
            const oldSnap = viewport.cloneNode(true);
            oldSnap.removeAttribute('id');
            oldSnap.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
            const sheet = document.createElement('div');
            sheet.className = 'flip-fade-sheet';
            sheet.style.left = `${vpLeft}px`;
            sheet.style.right = 'auto';
            sheet.style.width = `${stageW}px`;
            sheet.appendChild(oldSnap);
            flipLayer.appendChild(sheet);

            await applyNewStateFn();
            if (isDestroyed || myTurnSeq !== turnSeq) {
                sheet.remove();
                return;
            }
            requestAnimationFrame(() => sheet.classList.add('is-turning'));
            const timer = setTimeout(() => { flipLayer.innerHTML = ''; flipCancel = null; }, 240);
            flipCancel = () => { clearTimeout(timer); flipLayer.innerHTML = ''; };
            return;
        }

        // Edle gewölbte Papier-Blätteranimation (Apple Books / Kindle Curl – 100 % GPU-flüssig ohne preserve-3d-Flattening)
        const duration = isSpread ? 640 : 560;
        const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

        const oldSnap = cloneViewportSnapshot(false);
        oldSnap.style.width = `${stageW}px`;
        oldSnap.style.left = '0px';
        await applyNewStateFn();
        if (isDestroyed || myTurnSeq !== turnSeq) return;
        const newSnap = cloneViewportSnapshot(false);
        newSnap.style.width = `${stageW}px`;
        newSnap.style.left = '0px';

        // Bei "next" blättert die alte Seite nach links weg; bei "prev" gleitet die neue Seite von links herein
        const turningSnap = direction === 'next' ? oldSnap : newSnap;
        const ghostSnap = turningSnap.cloneNode(true);

        const curlStage = document.createElement('div');
        curlStage.className = 'curl-stage';
        curlStage.style.left = `${vpLeft}px`;
        curlStage.style.right = 'auto';
        curlStage.style.width = `${stageW}px`;

        const underShadow = document.createElement('div');
        underShadow.className = 'curl-under-shadow';

        const pageClip = document.createElement('div');
        pageClip.className = 'curl-page-clip';
        pageClip.appendChild(turningSnap);
        const crease = document.createElement('div');
        crease.className = 'curl-page-crease';
        pageClip.appendChild(crease);

        const lip = document.createElement('div');
        lip.className = 'curl-lip';
        const lipGhost = document.createElement('div');
        lipGhost.className = 'curl-lip-ghost';
        lipGhost.style.width = `${stageW}px`;
        lipGhost.appendChild(ghostSnap);
        const lipSheen = document.createElement('div');
        lipSheen.className = 'curl-lip-sheen';
        lip.appendChild(lipGhost);
        lip.appendChild(lipSheen);

        curlStage.appendChild(underShadow);
        curlStage.appendChild(pageClip);
        curlStage.appendChild(lip);
        flipLayer.appendChild(curlStage);

        let rafId = null;
        const startTime = performance.now();

        const renderFrame = (now) => {
            const rawT = Math.min(1, (now - startTime) / duration);
            const t = direction === 'next' ? rawT : (1 - rawT);
            const e = ease(t);

            // Position der gebogenen Blattkante (läuft sanft von rechts nach links)
            const peelX = stageW * (1 - e);
            // Gewölbter Papier-Umschlag schwillt in der Mitte organisch an und läuft weich aus
            const archBell = Math.sin(Math.PI * e);
            const maxLipW = Math.min(isSpread ? stageW * 0.24 : stageW * 0.30, 180);
            const lipW = Math.max(2, maxLipW * archBell);
            const lipLeft = Math.max(-lipW * 0.4, peelX - lipW * 0.82);
            const skewDeg = -1.4 * archBell;

            pageClip.style.width = `${Math.max(0, peelX).toFixed(1)}px`;
            crease.style.opacity = String(Math.min(1, archBell * 1.4).toFixed(3));

            lip.style.width = `${lipW.toFixed(1)}px`;
            lip.style.transform = `translate3d(${lipLeft.toFixed(1)}px, 0, 0) skewY(${skewDeg.toFixed(2)}deg)`;
            lip.style.opacity = String(Math.min(1, archBell * 2.4).toFixed(3));
            // Gespiegelte Rückseite passend zur Blattkante mitführen
            lipGhost.style.transform = `translateX(${(-(stageW - peelX)).toFixed(1)}px) scaleX(-1)`;

            underShadow.style.transform = `translate3d(${Math.max(0, peelX - 6).toFixed(1)}px, 0, 0)`;
            underShadow.style.opacity = String((archBell * 0.95).toFixed(3));

            if (rawT < 1) {
                rafId = requestAnimationFrame(renderFrame);
            } else {
                flipLayer.innerHTML = '';
                flipCancel = null;
            }
        };

        rafId = requestAnimationFrame(renderFrame);
        flipCancel = () => {
            if (rafId) cancelAnimationFrame(rafId);
            flipLayer.innerHTML = '';
        };
    }

    function onTurnFeedback(isChapterChange = false) {
        // Kontext-Brücke beim ersten Blättern sanft schließen
        const bridge = document.getElementById('r-context-bridge');
        if (bridge) bridge.remove();

        if (prefs.haptic_turn !== false) triggerHaptic(0);
        if (prefs.turn_sound) playPageTurnSound();

        // Persönliches WPM & Sitzung tracken (#3, #24)
        const chChars = chapters[currentChapter]?.char_count || 0;
        const wordsPerPage = totalPages > 0 ? Math.round((chChars / 5.5) / totalPages) : 180;
        sessionTracker.notePageTurn(wordsPerPage);

        // Auto-Zen nach 2 Seitenwechseln (#14)
        if (prefs.auto_zen !== false && !zenMode && !settingsOpen && !drawerOpen && !ambientOpen) {
            autoZenTurnCount++;
            if (autoZenTurnCount >= 2) {
                setZenState(true, true);
            }
        }

        // Einschlaftimer „Am Kapitelende“ (#18)
        if (isChapterChange && sleepAtChapterEnd) {
            sleepAtChapterEnd = false;
            stopAmbient(1200);
            setScreenKeepAwake(false);
            updateSleepBadge();
            toast('Kapitelende erreicht · Gute Nacht.');
        }

        // Wake-Lock Inaktivitäts-Timer zurücksetzen
        resetWakeInactivity();
    }

    function nextPage({ isRepeat = false } = {}) {
        if (prefs.reading_mode === 'scroll') return;
        if (!chapterReady || isLoadingChapter || isReaderBlockedByOverlay()) return;
        const now = Date.now();
        if (currentPage + 1 < totalPages) {
            lastPageTurnMs = now;
            onTurnFeedback(false);
            runPageTurn('next', () => {
                currentPage++;
                columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
                noteIfAtBookEnd();
                updateFooterInfo();
                scheduleProgressSave();
                audiobook?.onUserManualPageTurn();
            });
        } else if (currentChapter + 1 < chapters.length) {
            lastPageTurnMs = now;
            onTurnFeedback(true);
            runPageTurn('next', () => loadChapter(currentChapter + 1, 0, false));
        } else {
            // Beim schnellen Durchblättern oder gedrückter Taste kein versehentliches Ausklang-/Feedback-Popup auslösen
            if (isRepeat || (now - reachedBookEndAtMs < 750) || (now - lastPageTurnMs < 400)) {
                if (!isRepeat && now - lastBookEndToastMs > 2200) {
                    lastBookEndToastMs = now;
                    toast('Ende des Buches erreicht.');
                }
                return;
            }
            // Buch-Ausklang-Ritual nach der letzten Seite (#22)
            saveProgressNow({ keepalive: false });
            sessionTracker.flush();
            openAusklangOverlay({
                slot: document.getElementById('r-extras-slot'),
                book,
                highlights,
                sessionSec: sessionTracker.getElapsedSec(),
                onClose: () => {
                    reachedBookEndAtMs = Date.now();
                },
            });
        }
    }

    function prevPage() {
        if (prefs.reading_mode === 'scroll') return;
        if (!chapterReady || isLoadingChapter || isReaderBlockedByOverlay()) return;
        lastPageTurnMs = Date.now();
        if (currentPage > 0) {
            onTurnFeedback(false);
            runPageTurn('prev', () => {
                currentPage--;
                columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
                updateFooterInfo();
                scheduleProgressSave();
                audiobook?.onUserManualPageTurn();
            });
        } else if (currentChapter > 0) {
            onTurnFeedback(true);
            runPageTurn('prev', () => loadChapter(currentChapter - 1, 0, true));
        }
    }

    function setZenPeek(show) {
        zenPeek = Boolean(show);
        shell.classList.toggle('zen-peek', zenPeek);
    }

    function flashZenPill() {
        if (!zenMode || zenPeek) return;
        shell.classList.add('zen-pill-visible');
        clearTimeout(zenPillTimer);
        zenPillTimer = setTimeout(() => {
            shell.classList.remove('zen-pill-visible');
        }, 2000);
    }

    function setZenState(active, syncFullscreen = true) {
        zenMode = Boolean(active);
        shell.classList.toggle('zen-mode', zenMode);
        try { window.BooklyAndroid?.setImmersive?.(zenMode); } catch { /* silent */ }
        if (!zenMode) {
            setZenPeek(false);
            shell.classList.remove('zen-pill-visible');
            clearTimeout(zenPillTimer);
        }
        if (zenMode) {
            settingsOpen = false;
            renderSettingsPopover();
            if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
                flashZenPill();
            }
            if (syncFullscreen && !window.BooklyAndroid && document.documentElement.requestFullscreen && !document.fullscreenElement) {
                document.documentElement.requestFullscreen().catch(() => {});
            }
        } else if (syncFullscreen && !window.BooklyAndroid && document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
        }
        clearTimeout(zenLayoutTimer);
        zenLayoutTimer = setTimeout(() => {
            if (!isDestroyed && !isLoadingChapter && chapterReady) {
                layoutPagination(estimateCurrentCharOffset());
                if (kindleSel) renderKindleSelectionOverlay();
            }
        }, 260);
    }

    function toggleZen() {
        setZenState(!zenMode, true);
    }

    async function savePrefs() {
        if (!state.user) {
            try { localStorage.setItem('bookly_guest_prefs', JSON.stringify(prefs)); } catch { /* silent */ }
            return;
        }
        state.user.preferences = { ...(state.user.preferences || {}), ...prefs };
        try {
            await api('/api/user/preferences', { method: 'PUT', body: prefs });
        } catch { /* silent */ }
    }

    function resetWakeInactivity() {
        clearTimeout(wakeInactivityTimer);
        setScreenKeepAwake(true);
        wakeInactivityTimer = setTimeout(() => {
            setScreenKeepAwake(false);
        }, 8 * 60 * 1000);
    }

    function updateSleepBadge() {
        const badge = document.getElementById('r-sleep-badge');
        if (!badge) return;
        if (sleepAtChapterEnd) {
            badge.hidden = false;
            badge.textContent = '☾ Kapitelende';
        } else if (sleepEndMs > Date.now()) {
            const remMin = Math.max(1, Math.ceil((sleepEndMs - Date.now()) / 60000));
            badge.hidden = false;
            badge.textContent = `☾ ${remMin}m`;
        } else {
            badge.hidden = true;
            badge.textContent = '';
        }
        audiobook?.refreshSleepDisplay();
    }

    function cancelSleepTimer() {
        clearTimeout(sleepTimerId);
        clearInterval(sleepTickId);
        sleepTimerId = null;
        sleepTickId = null;
        sleepEndMs = 0;
        sleepAtChapterEnd = false;
        updateSleepBadge();
    }

    function setSleepTimer(mode) {
        cancelSleepTimer();
        if (mode === 'off') {
            toast('Einschlaftimer aus.');
            return;
        }
        if (mode === 'chapter') {
            sleepAtChapterEnd = true;
            updateSleepBadge();
            toast('Einschlaftimer: am Kapitelende.');
            return;
        }
        const mins = parseInt(mode, 10);
        if (!mins || mins <= 0) return;
        sleepEndMs = Date.now() + mins * 60000;
        updateSleepBadge();
        sleepTickId = setInterval(updateSleepBadge, 15000);
        sleepTimerId = setTimeout(() => {
            stopAmbient(3000);
            audiobook?.fadeOutAndPause(3000);
            setScreenKeepAwake(false);
            prefs.dimmer_level = Math.min(0.6, Math.max(prefs.dimmer_level || 0, 0.45));
            applyDimmer();
            cancelSleepTimer();
            toast('Einschlaftimer abgelaufen · Gute Nacht.');
        }, mins * 60000);
        toast(`Einschlaftimer: ${mins} Min.`);
    }

    function updateAmbientButton() {
        const btn = document.getElementById('r-ambient-btn');
        if (!btn) return;
        const amb = getAmbientState();
        const isActive = amb.preset && amb.preset !== 'off';
        btn.classList.toggle('is-active', Boolean(isActive));
        if (isActive) {
            const p = getAmbientPreset(amb.preset);
            btn.title = amb.loading ? `Lädt: ${p.label}…` : `Klangwelt: ${p.label}`;
        } else {
            btn.title = 'Klangwelten & Einschlaftimer';
        }
    }

    const unsubscribeAmbient = onAmbientStateChange(() => {
        updateAmbientButton();
        if (ambientOpen) renderAmbientPopover();
    });

    function renderAmbientPopover() {
        const slot = document.getElementById('r-ambient-slot');
        if (!ambientOpen) { slot.innerHTML = ''; return; }
        const prevScroll = slot.querySelector('#r-ambient-pop')?.scrollTop || 0;
        const amb = getAmbientState();
        const volPct = Math.round((prefs.ambient_volume || 0.35) * 100);
        slot.innerHTML = `
            <div class="reader-popover ambient-popover" id="r-ambient-pop">
                <div class="pop-section">
                    <div class="pop-label ambient-header-row">
                        <span>Klangwelten (100 % offline)</span>
                        <button class="ambient-off-btn ${amb.preset === 'off' ? 'active' : ''}" data-amb="off" type="button" title="Kein Hintergrundgeräusch">○ Stille</button>
                    </div>
                    ${AMBIENT_GROUPS.map(g => {
                        const items = AMBIENT_PRESETS.filter(p => p.group === g.key);
                        return `
                            <div class="ambient-group">
                                <div class="ambient-group-title">${g.label}</div>
                                <div class="ambient-grid">
                                    ${items.map(p => {
                                        const isActive = amb.preset === p.key;
                                        const isLoading = amb.loading === p.key;
                                        return `
                                            <button class="ambient-chip ${isActive ? 'active' : ''} ${isLoading ? 'is-loading' : ''}" data-amb="${p.key}" type="button" title="${esc(p.hint || p.label)}">
                                                <span class="ambient-chip-icon">${p.icon}</span>
                                                <span>${isLoading ? 'Lädt…' : p.label}</span>
                                            </button>
                                        `;
                                    }).join('')}
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
                <div class="pop-section">
                    <div class="pop-label"><span>Lautstärke</span><span id="p-amb-vol-val">${volPct} %</span></div>
                    <input type="range" min="0.05" max="1" step="0.05" value="${prefs.ambient_volume || 0.35}" id="p-amb-vol" style="width:100%">
                </div>
                <div class="pop-section">
                    <div class="pop-label"><span>Einschlaftimer</span></div>
                    <div class="seg-group">
                        <button class="seg-btn ${!sleepEndMs && !sleepAtChapterEnd ? 'active' : ''}" data-sleep="off">Aus</button>
                        <button class="seg-btn" data-sleep="15">15m</button>
                        <button class="seg-btn" data-sleep="30">30m</button>
                        <button class="seg-btn" data-sleep="45">45m</button>
                        <button class="seg-btn ${sleepAtChapterEnd ? 'active' : ''}" data-sleep="chapter">Kap.</button>
                    </div>
                </div>
            </div>
        `;
        const pop = slot.querySelector('#r-ambient-pop');
        if (pop && prevScroll > 0) pop.scrollTop = prevScroll;

        slot.querySelectorAll('[data-amb]').forEach(btn => btn.addEventListener('click', () => {
            const key = btn.dataset.amb;
            prefs.ambient_sound = key;
            startAmbient(key, prefs.ambient_volume || 0.35);
            savePrefs();
        }));
        const volInput = slot.querySelector('#p-amb-vol');
        const volVal = slot.querySelector('#p-amb-vol-val');
        volInput?.addEventListener('input', (e) => {
            prefs.ambient_volume = parseFloat(e.target.value);
            setAmbientVolume(prefs.ambient_volume);
            if (volVal) volVal.textContent = `${Math.round(prefs.ambient_volume * 100)} %`;
        });
        volInput?.addEventListener('change', () => {
            savePrefs();
        });
        slot.querySelectorAll('[data-sleep]').forEach(btn => btn.addEventListener('click', () => {
            setSleepTimer(btn.dataset.sleep);
            renderAmbientPopover();
        }));
    }

    /* ---------- Typografie-Einstellungen Popover ---------- */
    function renderSettingsPopover() {
        const slot = document.getElementById('r-settings-slot');
        if (!settingsOpen) { slot.innerHTML = ''; return; }
        const profile = resolveReaderProfile(prefs);
        const themeChoices = [['paper', 'Papier'], ['warm', 'Abend'], ['night', 'Nacht'], ['oled', 'OLED']]
            .filter(([key]) => themeForSlot(key, profile.slot) === key);
        slot.innerHTML = `
            <div class="reader-popover" id="r-settings-pop" style="max-height:78vh;overflow-y:auto">
                <div class="pop-section">
                    <div class="pop-label">Schnell-Profile</div>
                    <div class="seg-group">
                        ${Object.entries(READING_PRESETS).map(([k, p]) => `
                            <button class="seg-btn" data-preset-profile="${k}" type="button">${p.label}</button>
                        `).join('')}
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label">App-Design</div>
                    <div class="seg-group">
                        ${UI_MODES.map(m => `
                            <button class="seg-btn ${getUiMode() === m ? 'active' : ''}" data-ui-mode-set="${m}" type="button">${UI_MODE_META[m].icon} ${UI_MODE_META[m].label}</button>
                        `).join('')}
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label"><span>Papier & Licht</span><span>${profile.slot === 'night' ? '☾ Nachtmodus' : '☀ Tagmodus'}</span></div>
                    <div class="seg-group">
                        ${themeChoices.map(([key, label]) => `
                            <button class="seg-btn ${profile.theme === key ? 'active' : ''}" data-set="reader_theme:${key}" type="button">${label}</button>
                        `).join('')}
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label">Schriftfarbe (Tinte)</div>
                    <div class="ink-row">
                        ${INK_OPTIONS.map(opt => `
                            <button class="ink-btn ${profile.ink === opt.key ? 'active' : ''}" data-set="ink_color:${opt.key}" type="button" title="${opt.label}">
                                <span class="ink-swatch" style="background:${opt.swatch}"></span>
                                <span>${opt.label}</span>
                            </button>
                        `).join('')}
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label">Schriftart</div>
                    <div class="seg-group">
                        <button class="seg-btn ${prefs.font_family === 'literata' ? 'active' : ''}" data-set="font_family:literata">Literata</button>
                        <button class="seg-btn ${prefs.font_family === 'garamond' ? 'active' : ''}" data-set="font_family:garamond">Garamond</button>
                        <button class="seg-btn ${prefs.font_family === 'sourceserif' ? 'active' : ''}" data-set="font_family:sourceserif">Serif 4</button>
                        <button class="seg-btn ${prefs.font_family === 'inter' ? 'active' : ''}" data-set="font_family:inter">Sans</button>
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label"><span>Schriftgröße</span><span>${prefs.font_size} px</span></div>
                    <input type="range" min="15" max="28" step="1" value="${prefs.font_size}" id="p-font-size" style="width:100%">
                </div>
                <div class="pop-section">
                    <div class="pop-label"><span>Zeilenhöhe</span><span>${prefs.line_height}</span></div>
                    <input type="range" min="1.45" max="2.0" step="0.05" value="${prefs.line_height}" id="p-line-height" style="width:100%">
                </div>
                <div class="pop-section">
                    <div class="pop-label"><span>Buchmaß (Zeilenbreite)</span><span>${prefs.measure_ch || 64} Zeichen</span></div>
                    <input type="range" min="52" max="74" step="2" value="${prefs.measure_ch || 64}" id="p-measure" style="width:100%">
                </div>
                <div class="pop-section">
                    <div class="pop-label"><span>Abend-Dimmer (oder linker Rand wischen)</span><span>${Math.round((prefs.dimmer_level || 0) * 100)} %</span></div>
                    <input type="range" min="0" max="0.65" step="0.05" value="${prefs.dimmer_level || 0}" id="p-dimmer" style="width:100%">
                </div>
                <div class="pop-section">
                    <div class="pop-label">Fokus-Linse</div>
                    <div class="seg-group">
                        <button class="seg-btn ${(prefs.focus_mode || 'off') === 'off' ? 'active' : ''}" data-set="focus_mode:off">Aus</button>
                        <button class="seg-btn ${prefs.focus_mode === 'paragraph' ? 'active' : ''}" data-set="focus_mode:paragraph">Absatz</button>
                        <button class="seg-btn ${prefs.focus_mode === 'line' ? 'active' : ''}" data-set="focus_mode:line">Lesebalken</button>
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label">Ränder & Satz</div>
                    <div class="seg-group" style="margin-bottom:6px">
                        <button class="seg-btn ${prefs.margin_size === 'narrow' ? 'active' : ''}" data-set="margin_size:narrow">Schmal</button>
                        <button class="seg-btn ${prefs.margin_size === 'balanced' ? 'active' : ''}" data-set="margin_size:balanced">Mittel</button>
                        <button class="seg-btn ${prefs.margin_size === 'wide' ? 'active' : ''}" data-set="margin_size:wide">Breit</button>
                    </div>
                    <div class="seg-group">
                        <button class="seg-btn ${prefs.text_align === 'justify' ? 'active' : ''}" data-set="text_align:justify">Blocksatz</button>
                        <button class="seg-btn ${prefs.text_align === 'left' ? 'active' : ''}" data-set="text_align:left">Flattersatz</button>
                        <button class="seg-btn ${(prefs.font_weight || 400) === 500 ? 'active' : ''}" data-set="font_weight:${(prefs.font_weight || 400) === 500 ? 400 : 500}">${(prefs.font_weight || 400) === 500 ? 'Kräftig' : 'Normal'}</button>
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label">Lesemodus & Blättern</div>
                    <div class="seg-group" style="margin-bottom:6px">
                        <button class="seg-btn ${prefs.reading_mode === 'paged' ? 'active' : ''}" data-set="reading_mode:paged">Blättern</button>
                        <button class="seg-btn ${prefs.reading_mode === 'scroll' ? 'active' : ''}" data-set="reading_mode:scroll">Scrollen</button>
                        <button class="seg-btn ${prefs.spread_mode === 'auto' ? 'active' : ''}" data-set="spread_mode:${prefs.spread_mode === 'auto' ? 'single' : 'auto'}">${prefs.spread_mode === 'auto' ? 'Doppelseite' : 'Einzelseite'}</button>
                    </div>
                    <div class="seg-group">
                        <button class="seg-btn ${(prefs.page_turn_anim || 'flip') === 'flip' ? 'active' : ''}" data-set="page_turn_anim:flip">Buchseite 3D</button>
                        <button class="seg-btn ${prefs.page_turn_anim === 'fade' ? 'active' : ''}" data-set="page_turn_anim:fade">Überblenden</button>
                        <button class="seg-btn ${prefs.page_turn_anim === 'none' ? 'active' : ''}" data-set="page_turn_anim:none">Ohne</button>
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label">Papiertextur</div>
                    <div class="seg-group">
                        <button class="seg-btn ${resolvePaperGrainLevel() === 'off' ? 'active' : ''}" data-set="paper_grain_level:off">Aus</button>
                        <button class="seg-btn ${resolvePaperGrainLevel() === 'subtle' ? 'active' : ''}" data-set="paper_grain_level:subtle">Fein</button>
                        <button class="seg-btn ${resolvePaperGrainLevel() === 'strong' ? 'active' : ''}" data-set="paper_grain_level:strong">Spürbar</button>
                    </div>
                </div>
                <div class="pop-section" style="display:flex;flex-direction:column;gap:6px">
                    <label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-indent" ${prefs.first_line_indent ? 'checked' : ''}> Erstzeileneinzug (Buchsatz)</label>
                    <label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-dropcaps" ${prefs.drop_caps !== false ? 'checked' : ''}> Verlags-Initialen & Kapitelauftakt</label>
                    ${!isShared ? `<label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-shared-hl" ${prefs.show_shared_highlights !== false ? 'checked' : ''}> Notizen geteilter Mitglieder anzeigen</label>` : ''}
                    <label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-aura" ${prefs.cover_aura !== false ? 'checked' : ''}> Cover-Farbstimmung (Aura)</label>
                    ${window.matchMedia('(pointer: coarse), (max-width: 720px)').matches ? '' : `<label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-edge" ${prefs.book_edge_indicator !== false ? 'checked' : ''}> Physischer Buchschnitt-Indikator</label>`}
                    <label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-autozen" ${prefs.auto_zen !== false ? 'checked' : ''}> Auto-Zen beim Lesen</label>
                    <label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-haptic" ${prefs.haptic_turn !== false ? 'checked' : ''}> Haptik beim Blättern</label>
                    <label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-turnsound" ${prefs.turn_sound ? 'checked' : ''}> Flüsterleises Papierrascheln</label>
                    ${window.BooklyAndroid?.hasLightSensor?.() ? `<label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-autobright" ${prefs.auto_brightness === true ? 'checked' : ''}> App-Auto-Helligkeit (dunkelt im Dunkeln zusätzlich ab)</label>` : ''}
                    ${window.BooklyAndroid ? `<label class="checkbox-row" style="font-size:13px"><input type="checkbox" id="p-volkeys" ${prefs.volume_keys_turn !== false ? 'checked' : ''}> Lautstärketasten zum Blättern</label>` : ''}
                </div>
            </div>
        `;

        slot.querySelectorAll('[data-preset-profile]').forEach(btn => btn.addEventListener('click', () => {
            const p = READING_PRESETS[btn.dataset.presetProfile];
            if (!p) return;
            const { reader_theme: presetTheme, ink_color: presetInk, label, ...rest } = p;
            const profileSlot = resolveReaderSlot();
            Object.assign(prefs, rest);
            prefs[`reader_theme_${profileSlot}`] = themeForSlot(presetTheme, profileSlot);
            prefs[`ink_color_${profileSlot}`] = presetInk;
            applyTypography();
            renderSettingsPopover();
            savePrefs();
            toast(`Lese-Profil „${p.label}“ aktiviert.`);
        }));
        slot.querySelectorAll('[data-set]').forEach(btn => btn.addEventListener('click', () => {
            const [rawK, rawV] = btn.dataset.set.split(':');
            const k = rawK === 'reader_theme' || rawK === 'ink_color' ? `${rawK}_${resolveReaderSlot()}` : rawK;
            prefs[k] = k === 'font_weight' ? parseInt(rawV, 10) : rawV;
            if (k === 'paper_grain_level') {
                prefs.paper_grain = rawV !== 'off';
            }
            applyTypography();
            renderSettingsPopover();
            savePrefs();
        }));
        slot.querySelectorAll('[data-ui-mode-set]').forEach(btn => btn.addEventListener('click', () => {
            setUiMode(btn.dataset.uiModeSet);
        }));
        slot.querySelector('#p-font-size').addEventListener('input', (e) => {
            prefs.font_size = parseInt(e.target.value, 10);
            applyTypography();
            renderSettingsPopover();
            savePrefs();
        });
        slot.querySelector('#p-line-height').addEventListener('input', (e) => {
            prefs.line_height = parseFloat(e.target.value);
            applyTypography();
            renderSettingsPopover();
            savePrefs();
        });
        slot.querySelector('#p-measure').addEventListener('input', (e) => {
            prefs.measure_ch = parseInt(e.target.value, 10);
            applyTypography();
            renderSettingsPopover();
            savePrefs();
        });
        slot.querySelector('#p-dimmer').addEventListener('input', (e) => {
            prefs.dimmer_level = parseFloat(e.target.value);
            applyDimmer();
            renderSettingsPopover();
            savePrefs();
        });
        const bindCheck = (id, key, extra) => {
            slot.querySelector(id)?.addEventListener('change', (e) => {
                prefs[key] = e.target.checked;
                if (extra) extra(e.target.checked);
                applyTypography();
                savePrefs();
            });
        };
        bindCheck('#p-indent', 'first_line_indent');
        bindCheck('#p-dropcaps', 'drop_caps');
        bindCheck('#p-shared-hl', 'show_shared_highlights', () => {
            applyVisibleHighlights();
            renderChapterCombTicks();
            if (drawerOpen) renderDrawer();
        });
        bindCheck('#p-aura', 'cover_aura');
        bindCheck('#p-edge', 'book_edge_indicator');
        bindCheck('#p-autozen', 'auto_zen');
        bindCheck('#p-haptic', 'haptic_turn');
        bindCheck('#p-turnsound', 'turn_sound');
        bindCheck('#p-autobright', 'auto_brightness', (v) => {
            try { window.BooklyAndroid?.setAutoBrightness?.(v); } catch { /* silent */ }
        });
        bindCheck('#p-volkeys', 'volume_keys_turn', (v) => {
            try { window.BooklyAndroid?.setVolumeKeyPaging?.(v); } catch { /* silent */ }
        });
    }

    /* ---------- Seitenleiste: TOC, Seitenübersicht, Markierungen & Volltextsuche ---------- */
    function isDesktopOverviewLayout() {
        return window.innerWidth >= 780;
    }

    function destroyOverview() {
        if (overviewController) {
            overviewController.destroy();
            overviewController = null;
        }
    }

    function closeDrawer() {
        destroyOverview();
        drawerOpen = false;
        shell.classList.remove('has-page-overview');
        const slot = document.getElementById('r-drawer-slot');
        if (slot) slot.innerHTML = '';
    }

    function getOverviewMetrics() {
        const vpRect = viewport.getBoundingClientRect();
        const style = getComputedStyle(viewport);
        const padL = parseFloat(style.paddingLeft) || 0;
        const padR = parseFloat(style.paddingRight) || 0;
        const padT = parseFloat(style.paddingTop) || 0;
        const padB = parseFloat(style.paddingBottom) || 0;

        if (prefs.reading_mode === 'paged' && lastInnerW > 0 && lastInnerH > 0) {
            return {
                innerW: lastInnerW,
                innerH: lastInnerH,
                gap: lastColGap,
                colW: lastColW,
                pageStepPx: lastInnerW + lastColGap,
                isSpread: lastIsSpread,
                totalPages,
                readingMode: 'paged',
                contentEl,
                contentClass: contentEl.className,
                bookLang: book.language || 'de',
                viewportLeft: vpRect.left + padL,
            };
        }

        // Virtuelle Seitenmaße für Scroll-Modus
        const innerW = Math.max(280, Math.min(680, Math.floor(vpRect.width - padL - padR)));
        const innerH = Math.max(360, Math.floor(vpRect.height - padT - padB));
        const gap = 48;
        const maxScroll = Math.max(1, viewport.scrollHeight - viewport.clientHeight);
        return {
            innerW,
            innerH,
            gap,
            colW: innerW,
            pageStepPx: innerW + gap,
            isSpread: false,
            totalPages: 1,
            readingMode: 'scroll',
            scrollFraction: Math.max(0, Math.min(1, viewport.scrollTop / maxScroll)),
            contentEl,
            contentClass: contentEl.className,
            bookLang: book.language || 'de',
        };
    }

    function syncTocPreviewHighlight(chIdx) {
        overviewChapter = chIdx;
        const slot = document.getElementById('r-drawer-slot');
        if (!slot) return;
        slot.querySelectorAll('[data-toc-row]').forEach(row => {
            row.classList.toggle('is-previewing', parseInt(row.dataset.tocRow, 10) === chIdx);
        });
    }

    function mountOverviewInto(targetEl, compactHeader = false) {
        if (!targetEl) return;
        destroyOverview();
        overviewController = mountPageOverview(targetEl, {
            shellEl: shell,
            chapters,
            currentChapter,
            currentPage,
            maxState,
            bookmarks,
            highlights: getVisibleHighlights(),
            getChapterMetrics: getOverviewMetrics,
            fetchChapterHtml: (chIdx) => fetchChapterCached(apiPrefix, isShared ? null : bookId, chIdx),
            applyHighlights: (el, chIdx) => {
                const chMarks = getVisibleHighlights().filter(h => Number(h.chapter_index) === Number(chIdx));
                applyHighlightsToDom(el, chMarks);
            },
            initialChapter: overviewChapter,
            compactHeader,
            onPreviewChapterChange: (chIdx) => syncTocPreviewHighlight(chIdx),
            onClose: () => closeDrawer(),
            onSelectPage: async (chIdx, pageIdx, approxOffset) => {
                const isSamePos = (chIdx === currentChapter && prefs.reading_mode === 'paged' && pageIdx === currentPage);
                if (isSamePos) {
                    closeDrawer();
                    return;
                }
                pushThumbAnchor();
                closeDrawer();
                if (chIdx !== currentChapter) {
                    if (prefs.reading_mode === 'paged') {
                        await loadChapter(chIdx, 0, false, pageIdx);
                    } else {
                        await loadChapter(chIdx, approxOffset, false);
                    }
                } else if (prefs.reading_mode === 'paged') {
                    currentPage = Math.max(0, Math.min(totalPages - 1, pageIdx));
                    columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
                    noteIfAtBookEnd();
                    updateFooterInfo();
                    scheduleProgressSave();
                } else {
                    layoutPagination(approxOffset);
                    updateFooterInfo();
                    scheduleProgressSave();
                }
            },
        });
    }

    function renderDrawer() {
        const slot = document.getElementById('r-drawer-slot');
        destroyOverview();
        if (!drawerOpen) {
            shell.classList.remove('has-page-overview');
            if (slot) slot.innerHTML = '';
            return;
        }

        const desktopSplit = isDesktopOverviewLayout();
        drawerWasDesktop = desktopSplit;
        if (desktopSplit && drawerTab === 'pages') {
            drawerTab = 'toc';
        }
        shell.classList.toggle('has-page-overview', desktopSplit || drawerTab === 'pages');

        let bodyHtml = '';
        if (drawerTab === 'toc') {
            const maxPct = Math.round(maxState.progress * 100);
            const maxChTitle = chapters[maxState.chapter_index]?.title || `Kapitel ${maxState.chapter_index + 1}`;
            const ahead = isFurthestAhead();
            const furthestCard = `
                <div class="toc-furthest-card">
                    <div class="toc-furthest-title">Weitester Lesestand</div>
                    <div class="toc-furthest-info">${esc(maxChTitle)} · ${maxPct} %</div>
                    <div class="toc-furthest-actions">
                        ${ahead ? `<button class="btn btn-primary btn-sm" id="toc-jump-max" type="button">» Dorthin springen</button>` : ''}
                        <button class="btn btn-ghost btn-sm" id="toc-set-max" type="button">Aktuelle Seite als Stand setzen</button>
                    </div>
                </div>
            `;
            const mobileOverviewBtn = !desktopSplit
                ? `<button class="toc-overview-cta" id="toc-open-pages-mobile" type="button"><span>⊞ Seitenübersicht öffnen</span><span class="toc-overview-cta-sub">S. ${currentPage + 1}/${totalPages}</span></button>`
                : '';
            bodyHtml = mobileOverviewBtn + furthestCard + chapters.map(ch => {
                const reached = ch.index <= maxState.chapter_index && (maxState.progress > 0.005 || maxState.chapter_index > 0);
                const isCur = ch.index === currentChapter;
                const isPrev = desktopSplit && ch.index === overviewChapter;
                const aTrack = audiobook?.getTrackForChapter(ch.index);
                return `
                    <div class="toc-row ${isCur ? 'active' : ''} ${isPrev ? 'is-previewing' : ''}" data-toc-row="${ch.index}">
                        <button class="toc-item ${isCur ? 'active' : ''} ${reached ? 'is-reached' : ''}" data-go-ch="${ch.index}" type="button">
                            <span class="toc-item-title">${esc(ch.title)}</span>
                            ${aTrack ? `<span class="toc-audio-mark" title="Hörbuch-Kapitel">🎧 ${formatDurationHuman(aTrack.duration_sec)}</span>` : ''}
                            ${reached ? '<span class="toc-reached-mark" title="Bereits erreicht">✓</span>' : ''}
                        </button>
                        ${desktopSplit ? `<button class="toc-preview-btn" data-preview-ch="${ch.index}" type="button" title="Seiten dieses Kapitels rechts anzeigen">⊞</button>` : ''}
                    </div>
                `;
            }).join('');
        } else if (drawerTab === 'pages') {
            bodyHtml = `<div class="po-mobile-host" id="r-po-mobile-host"></div>`;
        } else if (drawerTab === 'bookmarks') {
            bodyHtml = `
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                    <span style="font-size:12px;color:var(--ink-muted)">${bookmarks.length} Seiden-Lesezeichen</span>
                    <button class="btn btn-sm" id="bm-add-here" type="button">+ Hier setzen</button>
                </div>
                ${bookmarks.length === 0 ? '<p style="font-size:14px;color:var(--ink-muted)">Tippe oben rechts auf das Seidenbändchen, um eine Seite zu merken.</p>' : bookmarks.map(bm => `
                    <div class="hl-card" data-jump-bm="${bm.id}" style="cursor:pointer">
                        <div style="font-size:11px;color:var(--accent);font-weight:600;margin-bottom:3px">${esc(chapters[bm.chapter_index]?.title || ('Kapitel ' + (bm.chapter_index + 1)))}</div>
                        ${bm.excerpt ? `<div style="font-size:13px;font-family:var(--font-serif);font-style:italic;color:var(--ink)">„${esc(bm.excerpt)}“</div>` : ''}
                        <div class="hl-card-foot">
                            <span>${esc(bm.label || 'Lesezeichen')}</span>
                            <button class="btn btn-ghost btn-sm" data-del-bm="${bm.id}" style="padding:2px 6px">Löschen</button>
                        </div>
                    </div>
                `).join('')}
            `;
        } else if (drawerTab === 'highlights') {
            const ownHls = highlights.filter(h => h.is_own !== false);
            const sharedHls = prefs.show_shared_highlights !== false ? highlights.filter(h => h.is_own === false) : [];
            const activeList = (drawerHlScope === 'shared' && sharedHls.length > 0) ? sharedHls : ownHls;
            bodyHtml = `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap">
                    ${sharedHls.length > 0 ? `
                        <div class="seg-group" style="flex:1;min-width:160px">
                            <button class="seg-btn ${drawerHlScope !== 'shared' ? 'active' : ''}" data-hl-scope="own" type="button">Meine (${ownHls.length})</button>
                            <button class="seg-btn ${drawerHlScope === 'shared' ? 'active' : ''}" data-hl-scope="shared" type="button">Mitglieder (${sharedHls.length})</button>
                        </div>
                    ` : `<span style="font-size:12px;color:var(--ink-muted)">${ownHls.length} Markierungen</span>`}
                    ${ownHls.length > 0 ? `<a class="btn btn-sm" href="${apiUrl(`/api/books/${bookId}/highlights/export`)}" target="_blank">Als .md</a>` : ''}
                </div>
                ${activeList.length === 0 ? '<p style="font-size:14px;color:var(--ink-muted)">Markiere beliebigen Text im Buch, um Zitate und Notizen festzuhalten.</p>' : activeList.map(hl => `
                    <div class="hl-card ${hl.is_own === false ? 'hl-card-shared' : ''}" data-jump-hl="${hl.id}">
                        ${hl.is_own === false && hl.author_name ? `<div style="font-size:11px;color:var(--ink-muted);margin-bottom:4px">Notiz von <strong>${esc(hl.author_name)}</strong></div>` : ''}
                        <div class="hl-card-quote" data-color="${esc(hl.color)}">${esc(hl.quote_exact)}</div>
                        ${hl.note ? `<div class="hl-card-note">${esc(hl.note)}</div>` : ''}
                        <div class="hl-card-foot">
                            <span>${esc(chapters[hl.chapter_index]?.title || ('Kapitel ' + (hl.chapter_index + 1)))}</span>
                            ${hl.is_own !== false ? `<button class="btn btn-ghost btn-sm" data-del-hl="${hl.id}" style="padding:2px 6px">Löschen</button>` : '<span style="font-size:10.5px;opacity:0.7">Geteilt</span>'}
                        </div>
                    </div>
                `).join('')}
            `;
        } else {
            bodyHtml = `
                <form id="r-search-form" style="display:flex;gap:6px;margin-bottom:14px">
                    <input class="input" id="r-search-inp" placeholder="Begriff im Buch suchen…" autocomplete="off">
                    <button class="btn btn-primary btn-sm" type="submit">Suchen</button>
                </form>
                <div id="r-search-results" style="font-size:13px;color:var(--ink-muted)">Gib mindestens 2 Zeichen ein.</div>
            `;
        }

        slot.innerHTML = `
            <div class="reader-drawer-backdrop" id="r-drawer-close"></div>
            <aside class="reader-drawer ${!desktopSplit && drawerTab === 'pages' ? 'is-pages-full' : ''}">
                <div class="drawer-header">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px">
                        <strong style="font-family:var(--font-serif);font-size:16px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(book.title)}</strong>
                        <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
                            ${!isShared ? `<button class="btn btn-ghost btn-sm" id="r-drawer-feedback" type="button" title="Roman-Feedback geben oder bearbeiten">★ Feedback</button>` : ''}
                            <button class="btn btn-ghost btn-sm" id="r-drawer-x">✕</button>
                        </div>
                    </div>
                    <div class="modal-tabs" style="margin-bottom:0">
                        <button class="modal-tab ${drawerTab === 'toc' ? 'active' : ''}" data-dtab="toc">Inhalt</button>
                        ${!desktopSplit ? `<button class="modal-tab ${drawerTab === 'pages' ? 'active' : ''}" data-dtab="pages">Seiten</button>` : ''}
                        ${!isShared ? `<button class="modal-tab ${drawerTab === 'bookmarks' ? 'active' : ''}" data-dtab="bookmarks">Lesez. (${bookmarks.length})</button>` : ''}
                        ${!isShared ? `<button class="modal-tab ${drawerTab === 'highlights' ? 'active' : ''}" data-dtab="highlights">Notizen (${highlights.length})</button>` : ''}
                        <button class="modal-tab ${drawerTab === 'search' ? 'active' : ''}" data-dtab="search">Suche</button>
                    </div>
                </div>
                <div class="drawer-body ${drawerTab === 'pages' ? 'is-pages-body' : ''}">${bodyHtml}</div>
            </aside>
            ${desktopSplit ? `<section class="page-overview-pane" id="r-page-overview-pane" aria-label="Seitenübersicht"></section>` : ''}
        `;

        slot.querySelector('#r-drawer-close').onclick = () => closeDrawer();
        slot.querySelector('#r-drawer-x').onclick = () => closeDrawer();
        slot.querySelector('#r-drawer-feedback')?.addEventListener('click', () => {
            closeDrawer();
            openFeedbackModal(book);
        });
        slot.querySelectorAll('[data-hl-scope]').forEach(btn => btn.addEventListener('click', () => {
            drawerHlScope = btn.dataset.hlScope;
            renderDrawer();
        }));
        slot.querySelectorAll('[data-dtab]').forEach(t => t.addEventListener('click', () => {
            drawerTab = t.dataset.dtab;
            renderDrawer();
            if (drawerTab === 'search') slot.querySelector('#r-search-inp')?.focus();
        }));

        slot.querySelector('#toc-open-pages-mobile')?.addEventListener('click', () => {
            drawerTab = 'pages';
            overviewChapter = currentChapter;
            renderDrawer();
        });

        slot.querySelectorAll('[data-go-ch]').forEach(btn => btn.addEventListener('click', () => {
            const targetIdx = parseInt(btn.dataset.goCh, 10);
            pushThumbAnchor();
            closeDrawer();
            if (audiobook && audiobook.getViewMode() === 'fullscreen') {
                audiobook.startFromPosition(targetIdx, 0, { targetView: 'fullscreen', autoPlay: true });
            } else {
                loadChapter(targetIdx, 0);
            }
        }));
        slot.querySelectorAll('[data-preview-ch]').forEach(btn => btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const chIdx = parseInt(btn.dataset.previewCh, 10);
            if (!Number.isNaN(chIdx) && overviewController) {
                overviewController.setPreviewChapter(chIdx);
            }
        }));
        slot.querySelector('#bm-add-here')?.addEventListener('click', async () => {
            await toggleSilkBookmark(true);
            renderDrawer();
        });
        slot.querySelectorAll('[data-jump-bm]').forEach(card => card.addEventListener('click', async (e) => {
            if (e.target.closest('[data-del-bm]')) return;
            const bm = bookmarks.find(b => b.id === parseInt(card.dataset.jumpBm, 10));
            if (!bm) return;
            pushThumbAnchor();
            closeDrawer();
            if (bm.chapter_index !== currentChapter) {
                await loadChapter(bm.chapter_index, bm.char_offset);
            } else {
                layoutPagination(bm.char_offset);
                updateFooterInfo();
            }
        }));
        slot.querySelectorAll('[data-del-bm]').forEach(btn => btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const id = parseInt(btn.dataset.delBm, 10);
            await api(`/api/bookmarks/${id}`, { method: 'DELETE' }).catch(() => {});
            bookmarks = bookmarks.filter(b => b.id !== id);
            updateFooterInfo();
            renderDrawer();
            toast('Lesezeichen entfernt.');
        }));
        slot.querySelector('#toc-jump-max')?.addEventListener('click', () => {
            closeDrawer();
            jumpToFurthest();
        });
        slot.querySelector('#toc-set-max')?.addEventListener('click', async () => {
            await saveProgressNow({ keepalive: false, resetMax: true });
            updateFooterInfo();
            renderDrawer();
            toast('Weitester Lesestand auf aktuelle Seite gesetzt.');
        });

        slot.querySelectorAll('[data-jump-hl]').forEach(card => card.addEventListener('click', async (e) => {
            if (e.target.closest('[data-del-hl]')) return;
            const hl = highlights.find(h => h.id === parseInt(card.dataset.jumpHl, 10));
            if (!hl) return;
            closeDrawer();
            if (hl.chapter_index !== currentChapter) {
                await loadChapter(hl.chapter_index, hl.start_offset);
            } else {
                layoutPagination(hl.start_offset);
            }
        }));

        slot.querySelectorAll('[data-del-hl]').forEach(btn => btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const id = parseInt(btn.dataset.delHl, 10);
            await api(`/api/highlights/${id}`, { method: 'DELETE' });
            highlights = highlights.filter(h => h.id !== id);
            applyVisibleHighlights();
            renderChapterCombTicks();
            renderDrawer();
            toast('Markierung entfernt.');
        }));

        slot.querySelector('#r-search-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const q = slot.querySelector('#r-search-inp').value.trim();
            const box = slot.querySelector('#r-search-results');
            if (q.length < 2) return;
            box.textContent = 'Suche läuft…';
            try {
                const res = await api(`${apiPrefix}/search?q=${encodeURIComponent(q)}`);
                const items = res.results || [];
                if (items.length === 0) {
                    box.textContent = 'Keine Treffer im Buch gefunden.';
                    return;
                }
                box.innerHTML = items.map((r, i) => `
                    <div class="hl-card" data-sres="${i}">
                        <div style="font-size:11px;color:var(--accent);font-weight:600;margin-bottom:4px">${esc(r.chapter_title)}</div>
                        <div style="font-size:13px;color:var(--ink)">${esc(r.snippet)}</div>
                    </div>
                `).join('');
                box.querySelectorAll('[data-sres]').forEach(el => el.addEventListener('click', async () => {
                    const hit = items[parseInt(el.dataset.sres, 10)];
                    closeDrawer();
                    await loadChapter(hit.chapter_index, 0);
                    const resolved = resolveSearchMatchInDom(contentEl, hit);
                    const targetStart = resolved ? resolved.start : hit.offset;
                    const targetEnd = resolved ? resolved.end : (hit.offset + hit.match.length);
                    layoutPagination(targetStart);
                    const marks = wrapTextRange(contentEl, targetStart, targetEnd, { className: 'bookly-search-pulse' });
                    if (marks.length > 0) {
                        setTimeout(() => unwrapMarks(marks), 3500);
                    }
                }));
            } catch (err) { box.textContent = err.message; }
        });

        // Kindle-Seitenübersicht auf der rechten Seite (Desktop) oder im Seiten-Tab (Mobil) mounten
        if (desktopSplit) {
            mountOverviewInto(slot.querySelector('#r-page-overview-pane'), false);
        } else if (drawerTab === 'pages') {
            mountOverviewInto(slot.querySelector('#r-po-mobile-host'), true);
        }
    }

    /* ---------- Text-Auswahl, Markierungs-Popover & Hover-Notiz-Karte ---------- */
    function hideNoteTooltip() {
        const slot = document.getElementById('r-hl-tip-slot');
        if (slot) slot.innerHTML = '';
    }

    function showNoteTooltip(hl, rect) {
        const slot = document.getElementById('r-hl-tip-slot');
        if (!slot || !hl || !hl.note) return;
        const left = Math.max(12, Math.min(window.innerWidth - 316, rect.left + rect.width / 2 - 150));
        const showBelow = rect.top < 110;
        const top = showBelow ? Math.min(window.innerHeight - 90, rect.bottom + 10) : Math.max(12, rect.top - 10);
        slot.innerHTML = `
            <div class="hl-note-tooltip" data-color="${esc(hl.color || 'sand')}" style="left:${left}px;${showBelow ? `top:${top}px` : `bottom:${window.innerHeight - top}px`}">
                <div class="hl-note-tooltip-text">${esc(hl.note)}</div>
                <div class="hl-note-tooltip-hint">Klicken zum Bearbeiten</div>
            </div>
        `;
    }

    const selOverlay = document.getElementById('r-sel-overlay');
    const selRectsLayer = document.getElementById('r-sel-rects');
    const selHandleStart = document.getElementById('r-sel-handle-start');
    const selHandleEnd = document.getElementById('r-sel-handle-end');
    const selEdgePrev = document.getElementById('r-sel-edge-prev');
    const selEdgeNext = document.getElementById('r-sel-edge-next');
    let kindleSel = null; // { start, end, anchorStart, anchorEnd }
    let longPressTimer = null;
    let isKindleDragging = false;
    let draggingHandle = null; // 'start' | 'end' | null
    let selEdgeDir = null; // 'next' | 'prev' | null
    let selEdgeTimer = null;
    let selPostTurnUntil = 0;
    let selLastEdgeToastMs = 0;
    let selScrollRaf = null;
    let selScrollSpeed = 0;
    let selLastPointer = { x: 0, y: 0 };

    const bindPersistentHandle = (el, which) => {
        if (!el) return;
        el.addEventListener('touchstart', (e) => {
            e.stopPropagation();
            e.preventDefault();
            clearTimeout(longPressTimer);
            draggingHandle = which;
            const slot = document.getElementById('r-hl-pop-slot');
            if (slot) slot.innerHTML = '';
        }, { passive: false });
    };
    bindPersistentHandle(selHandleStart, 'start');
    bindPersistentHandle(selHandleEnd, 'end');

    function cancelSelectionEdgeTurn() {
        clearTimeout(selEdgeTimer);
        selEdgeTimer = null;
        selEdgeDir = null;
        selEdgePrev?.classList.remove('is-active', 'is-holding');
        selEdgeNext?.classList.remove('is-active', 'is-holding');
    }

    function stopSelectionAutoScroll() {
        selScrollSpeed = 0;
        if (selScrollRaf) {
            cancelAnimationFrame(selScrollRaf);
            selScrollRaf = null;
        }
    }

    function copyTextSafe(text) {
        if (!text) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
        } else {
            fallbackCopy(text);
        }
    }
    function fallbackCopy(text) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
        } catch { /* silent */ }
    }

    function clearKindleSelection() {
        cancelSelectionEdgeTurn();
        stopSelectionAutoScroll();
        kindleSel = null;
        isKindleDragging = false;
        draggingHandle = null;
        selPostTurnUntil = 0;
        if (selRectsLayer) selRectsLayer.innerHTML = '';
        if (selHandleStart) selHandleStart.hidden = true;
        if (selHandleEnd) selHandleEnd.hidden = true;
    }

    function isRectVisibleInViewport(r, vpRect) {
        return r.right > vpRect.left - 2
            && r.left < vpRect.right + 2
            && r.bottom > vpRect.top - 2
            && r.top < vpRect.bottom + 2;
    }

    function renderKindleSelectionOverlay() {
        if (!selOverlay || !selRectsLayer) return;
        if (!kindleSel || kindleSel.end <= kindleSel.start) {
            selRectsLayer.innerHTML = '';
            if (selHandleStart) selHandleStart.hidden = true;
            if (selHandleEnd) selHandleEnd.hidden = true;
            return;
        }
        const stageRect = document.getElementById('r-stage').getBoundingClientRect();
        const vpRect = viewport.getBoundingClientRect();
        const allRects = getClientRectsForCharRange(contentEl, kindleSel.start, kindleSel.end);
        if (allRects.length === 0) {
            selRectsLayer.innerHTML = '';
            if (selHandleStart) selHandleStart.hidden = true;
            if (selHandleEnd) selHandleEnd.hidden = true;
            return;
        }

        const visibleRects = allRects.filter(r => isRectVisibleInViewport(r, vpRect));
        selRectsLayer.innerHTML = visibleRects.map(r => `
            <div class="sel-rect" style="left:${(r.left - stageRect.left).toFixed(1)}px;top:${(r.top - stageRect.top).toFixed(1)}px;width:${r.width.toFixed(1)}px;height:${r.height.toFixed(1)}px"></div>
        `).join('');

        const first = allRects[0];
        const last = allRects[allRects.length - 1];
        if (selHandleStart) {
            if (isRectVisibleInViewport(first, vpRect)) {
                selHandleStart.style.left = `${(first.left - stageRect.left).toFixed(1)}px`;
                selHandleStart.style.top = `${(first.bottom - stageRect.top - 2).toFixed(1)}px`;
                selHandleStart.hidden = false;
            } else {
                selHandleStart.hidden = true;
            }
        }
        if (selHandleEnd) {
            if (isRectVisibleInViewport(last, vpRect)) {
                selHandleEnd.style.left = `${(last.right - stageRect.left).toFixed(1)}px`;
                selHandleEnd.style.top = `${(last.bottom - stageRect.top - 2).toFixed(1)}px`;
                selHandleEnd.hidden = false;
            } else {
                selHandleEnd.hidden = true;
            }
        }
    }

    function getKindleSelectionBoundingRect() {
        if (!kindleSel) return null;
        const vpRect = viewport.getBoundingClientRect();
        const allRects = getClientRectsForCharRange(contentEl, kindleSel.start, kindleSel.end);
        const rects = allRects.filter(r => isRectVisibleInViewport(r, vpRect));
        const source = rects.length > 0 ? rects : allRects;
        if (source.length === 0) return null;
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const r of source) {
            left = Math.min(left, r.left);
            top = Math.min(top, r.top);
            right = Math.max(right, r.right);
            bottom = Math.max(bottom, r.bottom);
        }
        return { left, top, right, bottom, width: right - left, height: bottom - top };
    }

    function closeHighlightPopover() {
        activeHlPopover = null;
        clearKindleSelection();
        const slot = document.getElementById('r-hl-pop-slot');
        if (slot) slot.innerHTML = '';
    }

    let lastPointerType = null; // 'mouse' | 'pen' | 'touch' | null

    function setInputMode(mode) {
        lastPointerType = mode;
        shell.classList.toggle('input-mouse', mode === 'mouse' || mode === 'pen');
        shell.classList.toggle('input-touch', mode === 'touch');
    }

    function isTouchLayout() {
        return window.innerWidth <= 720 || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    }

    function isTouchInteraction() {
        if (lastPointerType === 'mouse' || lastPointerType === 'pen') return false;
        if (lastPointerType === 'touch') return true;
        return isTouchLayout();
    }

    function positionHighlightPopover(popEl, targetRect, { preferAbove = true } = {}) {
        if (!popEl) return;
        const pad = 12;
        const topSafe = zenMode ? 14 : 62;
        const bottomSafe = zenMode ? 18 : 58;
        const box = popEl.getBoundingClientRect();
        const w = box.width || 260;
        const h = box.height || 108;

        const anchorCenterX = targetRect ? (targetRect.left + targetRect.width / 2) : (window.innerWidth / 2);
        let left = anchorCenterX - w / 2;
        left = Math.max(pad, Math.min(window.innerWidth - w - pad, left));

        let top;
        if (!targetRect) {
            top = Math.max(topSafe, Math.min(window.innerHeight - h - bottomSafe, 100));
        } else {
            const aboveTop = targetRect.top - h - 12;
            const belowTop = targetRect.bottom + 14;
            if (preferAbove && aboveTop >= topSafe) {
                top = aboveTop;
            } else if (belowTop + h <= window.innerHeight - bottomSafe) {
                top = belowTop;
            } else if (aboveTop >= pad) {
                top = aboveTop;
            } else {
                top = Math.max(topSafe, Math.min(window.innerHeight - h - bottomSafe, belowTop));
            }
        }
        top = Math.max(pad, Math.min(window.innerHeight - h - pad, top));
        popEl.style.left = `${Math.round(left)}px`;
        popEl.style.top = `${Math.round(top)}px`;
        popEl.style.visibility = 'visible';
    }

    function openHighlightPopover(anchor, rect, existingHl = null, { openNoteDirectly = false } = {}) {
        hideNoteTooltip();
        activeHlPopover = { anchor, existingHl };
        const slot = document.getElementById('r-hl-pop-slot');
        const touch = isTouchInteraction();
        let pickedColor = existingHl?.color || 'sand';
        const quoteText = existingHl ? existingHl.quote_exact : (anchor?.quote_exact || '');

        // Read-only Ansicht für Markierungen & Notizen geteilter Mitglieder
        if (existingHl && existingHl.is_own === false) {
            slot.innerHTML = `
                <div class="hl-kindle-bar hl-shared-pop" id="hl-popover-box" style="visibility:hidden;left:12px;top:12px">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                        <span style="font-size:11.5px;font-weight:600;color:var(--ink-muted)">
                            Geteilte ${existingHl.note ? 'Notiz' : 'Markierung'} von <strong style="color:var(--ink)">${esc(existingHl.author_name || 'Mitglied')}</strong>
                        </span>
                        <button class="btn btn-ghost btn-sm" id="hl-close-btn" type="button" style="padding:2px 7px" title="Schließen">✕</button>
                    </div>
                    ${existingHl.note ? `<div class="hl-kindle-note-preview">${esc(existingHl.note)}</div>` : `<div class="hl-quote-preview" style="font-size:12.5px;color:var(--ink-muted);font-style:italic">„${esc(quoteText.slice(0, 140))}${quoteText.length > 140 ? '…' : ''}“</div>`}
                    <div class="hl-kindle-actions">
                        <button class="hl-kindle-btn" id="hl-lookup-btn" type="button">⌕ Nachschlagen</button>
                        <button class="hl-kindle-btn" id="hl-copy-btn" type="button">⎘ Kopieren</button>
                    </div>
                </div>
            `;
            const popBox = slot.querySelector('#hl-popover-box');
            popBox?.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
            popBox?.addEventListener('pointerdown', (e) => e.stopPropagation());
            popBox?.addEventListener('click', (e) => e.stopPropagation());
            positionHighlightPopover(popBox, rect, { preferAbove: true });

            slot.querySelector('#hl-close-btn').onclick = () => closeHighlightPopover();
            slot.querySelector('#hl-copy-btn').onclick = () => {
                copyTextSafe(quoteText);
                toast('Zitat kopiert.');
                closeHighlightPopover();
            };
            slot.querySelector('#hl-lookup-btn')?.addEventListener('click', () => {
                closeHighlightPopover();
                openLookupPopover({
                    slot: document.getElementById('r-extras-slot'),
                    word: quoteText,
                    bookLang: book.language || 'de',
                    apiPrefix,
                    currentChapter,
                    currentOffset: estimateCurrentCharOffset(),
                    onJump: async (hit) => {
                        pushThumbAnchor();
                        await loadChapter(hit.chapter_index, hit.offset);
                    },
                });
            });
            return;
        }

        const saveHighlight = async (colorToSave, noteVal = '') => {
            const note = String(noteVal).trim();
            const curAnchor = activeHlPopover?.anchor || anchor;
            const prevOffset = estimateCurrentCharOffset();
            try {
                if (existingHl) {
                    await api(`/api/highlights/${existingHl.id}`, { method: 'PUT', body: { color: colorToSave, note } });
                    existingHl.color = colorToSave;
                    existingHl.note = note;
                } else {
                    const payload = { chapter_index: currentChapter, ...curAnchor, color: colorToSave, note };
                    const res = await api(`/api/books/${bookId}/highlights`, {
                        method: 'POST',
                        body: payload,
                    });
                    if (res?.highlight) {
                        res.highlight.is_own = true;
                        highlights.push(res.highlight);
                    }
                    window.getSelection()?.removeAllRanges();
                }
                applyVisibleHighlights();
                renderChapterCombTicks();
                if (prefs.reading_mode === 'paged') {
                    const prevTotal = totalPages;
                    layoutPagination();
                    if (totalPages !== prevTotal && prevOffset > 0) {
                        layoutPagination(prevOffset);
                    }
                }
                closeHighlightPopover();
                if (drawerOpen) renderDrawer();
                toast(existingHl ? 'Markierung aktualisiert.' : 'Markierung gespeichert.');
            } catch (err) {
                toast(err?.message || 'Markierung konnte nicht gespeichert werden.');
            }
        };

        // Auf Touch/Smartphone: Schwebende Kindle-Aktionskarte (oder Notiz-Sheet beim Klick auf „Notiz“)
        if (touch && !openNoteDirectly) {
            const isCrossPage = Boolean(!existingHl && kindleSel && (selHandleStart?.hidden || selHandleEnd?.hidden));
            const rangePreview = isCrossPage && quoteText
                ? (quoteText.length > 86 ? `${quoteText.slice(0, 40).trim()} … ${quoteText.slice(-40).trim()}` : quoteText)
                : '';
            slot.innerHTML = `
                <div class="hl-kindle-bar" id="hl-popover-box" style="visibility:hidden;left:12px;top:12px">
                    ${existingHl && existingHl.note ? `<div class="hl-kindle-note-preview">${esc(existingHl.note)}</div>` : ''}
                    ${rangePreview ? `<div class="hl-kindle-range-preview">„${esc(rangePreview)}“</div>` : ''}
                    <div class="hl-colors-row">
                        ${['sand', 'sage', 'rose', 'mist'].map(c => `
                            <button class="hl-dot ${pickedColor === c ? 'active' : ''}" data-color="${c}" data-pick-color="${c}" type="button" title="${c}"></button>
                        `).join('')}
                        ${existingHl ? `<button class="btn btn-danger btn-sm" id="hl-del-btn" type="button" style="margin-left:auto;padding:5px 9px" title="Markierung löschen">🗑</button>` : ''}
                        <button class="btn btn-ghost btn-sm" id="hl-close-btn" type="button" style="${existingHl ? '' : 'margin-left:auto;'}padding:5px 8px" title="Schließen">✕</button>
                    </div>
                    <div class="hl-kindle-actions">
                        ${audiobook ? `<button class="hl-kindle-btn" id="hl-listen-btn" type="button">🎧 Vorlesen</button>` : ''}
                        <button class="hl-kindle-btn" id="hl-open-note-btn" type="button">✎ ${existingHl?.note ? 'Notiz' : '+ Notiz'}</button>
                        <button class="hl-kindle-btn" id="hl-lookup-btn" type="button">⌕ Suche</button>
                        <button class="hl-kindle-btn" id="hl-copy-btn" type="button">⎘ Kopieren</button>
                    </div>
                </div>
            `;

            const popBox = slot.querySelector('#hl-popover-box');
            popBox?.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
            popBox?.addEventListener('pointerdown', (e) => e.stopPropagation());
            popBox?.addEventListener('click', (e) => e.stopPropagation());
            positionHighlightPopover(popBox, rect, { preferAbove: true });

            slot.querySelectorAll('[data-pick-color]').forEach(btn => btn.addEventListener('click', () => {
                saveHighlight(btn.dataset.pickColor, existingHl?.note || '');
            }));
            slot.querySelector('#hl-open-note-btn').onclick = () => {
                openHighlightPopover(activeHlPopover?.anchor || anchor, rect, existingHl, { openNoteDirectly: true });
            };
            slot.querySelector('#hl-listen-btn')?.addEventListener('click', () => {
                const startOff = existingHl ? (existingHl.start_offset || 0) : (activeHlPopover?.anchor?.start_offset ?? anchor?.start_offset ?? 0);
                window.getSelection()?.removeAllRanges();
                closeHighlightPopover();
                audiobook?.startFromPosition(currentChapter, startOff, { targetView: 'readalong', autoPlay: true });
            });
            slot.querySelector('#hl-lookup-btn')?.addEventListener('click', () => {
                closeHighlightPopover();
                openLookupPopover({
                    slot: document.getElementById('r-extras-slot'),
                    word: quoteText,
                    bookLang: book.language || 'de',
                    apiPrefix,
                    currentChapter,
                    currentOffset: estimateCurrentCharOffset(),
                    onJump: async (hit) => {
                        pushThumbAnchor();
                        await loadChapter(hit.chapter_index, hit.offset);
                    },
                });
            });
            slot.querySelector('#hl-copy-btn').onclick = () => {
                copyTextSafe(quoteText);
                toast('Zitat kopiert.');
                closeHighlightPopover();
            };
            slot.querySelector('#hl-close-btn').onclick = () => {
                window.getSelection()?.removeAllRanges();
                closeHighlightPopover();
            };
            slot.querySelector('#hl-del-btn')?.addEventListener('click', async () => {
                try {
                    await api(`/api/highlights/${existingHl.id}`, { method: 'DELETE' });
                    highlights = highlights.filter(h => h.id !== existingHl.id);
                    applyVisibleHighlights();
                    renderChapterCombTicks();
                    closeHighlightPopover();
                    if (drawerOpen) renderDrawer();
                    toast('Markierung entfernt.');
                } catch (err) {
                    toast(err?.message || 'Markierung konnte nicht gelöscht werden.');
                }
            });
            return;
        }

        const docked = touch;

        slot.innerHTML = `
            <div class="hl-popover ${docked ? 'hl-popover-docked' : ''}" id="hl-popover-box" ${docked ? '' : 'style="visibility:hidden;left:12px;top:12px"'}>
                ${docked && quoteText ? `<div class="hl-quote-preview" id="hl-quote-preview">„${esc(quoteText)}“</div>` : ''}
                <div class="hl-colors-row">
                    ${['sand', 'sage', 'rose', 'mist'].map(c => `
                        <button class="hl-dot ${pickedColor === c ? 'active' : ''}" data-color="${c}" data-pick-color="${c}" type="button" title="${c}"></button>
                    `).join('')}
                    ${audiobook ? `<button class="btn btn-ghost btn-sm" id="hl-listen-btn" type="button" style="margin-left:auto;padding:4px 8px" title="Ab diesem Satz vorlesen">🎧 Ab hier</button>` : ''}
                    <button class="btn btn-ghost btn-sm" id="hl-lookup-btn" type="button" style="${audiobook ? '' : 'margin-left:auto;'}padding:4px 8px" title="Im Buch & Wörterbuch nachschlagen">⌕</button>
                    <button class="btn btn-ghost btn-sm" id="hl-copy-btn" type="button" style="padding:4px 8px">Kopieren</button>
                    ${existingHl ? `<button class="btn btn-danger btn-sm" id="hl-del-btn" type="button" style="padding:4px 8px" title="Markierung löschen">🗑</button>` : ''}
                    ${docked && !existingHl ? `<button class="btn btn-ghost btn-sm" id="hl-close-btn" type="button" style="padding:4px 8px" title="Schließen">✕</button>` : ''}
                </div>
                <div class="hl-note-row">
                    <input class="input" id="hl-note-inp" placeholder="Kommentar / Notiz hinzufügen…" value="${esc(existingHl?.note || '')}" style="padding:6px 9px;font-size:${docked ? '16px' : '13px'}">
                    <button class="btn btn-primary btn-sm" id="hl-save-btn" type="button" style="padding:6px 12px">Speichern</button>
                </div>
            </div>
        `;

        const popBox = slot.querySelector('#hl-popover-box');
        popBox?.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
        popBox?.addEventListener('pointerdown', (e) => e.stopPropagation());
        popBox?.addEventListener('click', (e) => e.stopPropagation());
        if (!docked) {
            positionHighlightPopover(popBox, rect, { preferAbove: true });
        }

        const noteInp = slot.querySelector('#hl-note-inp');
        if (openNoteDirectly) {
            setTimeout(() => noteInp?.focus(), 40);
        }

        slot.querySelector('#hl-copy-btn').onclick = () => {
            copyTextSafe(quoteText);
            toast('Zitat kopiert.');
            closeHighlightPopover();
        };
        slot.querySelector('#hl-listen-btn')?.addEventListener('click', () => {
            const startOff = existingHl ? (existingHl.start_offset || 0) : (activeHlPopover?.anchor?.start_offset ?? anchor?.start_offset ?? 0);
            window.getSelection()?.removeAllRanges();
            closeHighlightPopover();
            audiobook?.startFromPosition(currentChapter, startOff, { targetView: 'readalong', autoPlay: true });
        });
        slot.querySelector('#hl-lookup-btn')?.addEventListener('click', () => {
            closeHighlightPopover();
            openLookupPopover({
                slot: document.getElementById('r-extras-slot'),
                word: quoteText,
                bookLang: book.language || 'de',
                apiPrefix,
                currentChapter,
                currentOffset: estimateCurrentCharOffset(),
                onJump: async (hit) => {
                    pushThumbAnchor();
                    await loadChapter(hit.chapter_index, hit.offset);
                },
            });
        });
        slot.querySelector('#hl-close-btn')?.addEventListener('click', () => {
            window.getSelection()?.removeAllRanges();
            closeHighlightPopover();
        });

        if (existingHl) {
            slot.querySelector('#hl-del-btn').onclick = async () => {
                try {
                    await api(`/api/highlights/${existingHl.id}`, { method: 'DELETE' });
                    highlights = highlights.filter(h => h.id !== existingHl.id);
                    applyVisibleHighlights();
                    renderChapterCombTicks();
                    closeHighlightPopover();
                    if (drawerOpen) renderDrawer();
                    toast('Markierung entfernt.');
                } catch (err) {
                    toast(err?.message || 'Markierung konnte nicht gelöscht werden.');
                }
            };
        }

        slot.querySelector('#hl-save-btn').onclick = () => saveHighlight(pickedColor, noteInp.value);
        noteInp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                saveHighlight(pickedColor, noteInp.value);
            }
        });

        slot.querySelectorAll('[data-pick-color]').forEach(btn => btn.addEventListener('click', () => {
            pickedColor = btn.dataset.pickColor;
            slot.querySelectorAll('[data-pick-color]').forEach(b => b.classList.toggle('active', b.dataset.pickColor === pickedColor));
            if (!noteInp.value.trim() && document.activeElement !== noteInp && !existingHl && !openNoteDirectly) {
                saveHighlight(pickedColor, '');
            }
        }));
    }

    function handleSelectionForHighlight() {
        if (isShared || kindleSel) return;
        const noteInp = document.getElementById('hl-note-inp');
        if (noteInp && document.activeElement === noteInp) return;

        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
            if (activeHlPopover && !activeHlPopover.existingHl) {
                closeHighlightPopover();
            }
            return;
        }
        const anchor = selectionToAnchor(contentEl, sel);
        if (!anchor) return;

        // Wenn die mobile Leiste bereits für eine neue Auswahl offen ist, Anchor & Vorschau live aktualisieren
        if (activeHlPopover && !activeHlPopover.existingHl && isTouchInteraction()) {
            activeHlPopover.anchor = anchor;
            const prev = document.getElementById('hl-quote-preview');
            if (prev) prev.textContent = `„${anchor.quote_exact}“`;
            return;
        }
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        openHighlightPopover(anchor, rect, null);
    }

    const onShellPointerDown = (e) => {
        if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
            setInputMode(e.pointerType);
            if (kindleSel && !e.target.closest('#r-sel-overlay, #hl-popover-box')) {
                clearKindleSelection();
            }
            if (activeHlPopover && !activeHlPopover.existingHl && e.target.closest('#r-content')) {
                closeHighlightPopover();
            }
        } else if (e.pointerType === 'touch') {
            setInputMode('touch');
        }
    };
    shell.addEventListener('pointerdown', onShellPointerDown, { capture: true, passive: true });

    const onDocumentMouseUp = () => {
        if (isShared || kindleSel) return;
        setTimeout(handleSelectionForHighlight, 30);
    };
    document.addEventListener('mouseup', onDocumentMouseUp);

    const onSelectionChange = () => {
        if (isShared) return;
        clearTimeout(selectionTimer);
        selectionTimer = setTimeout(handleSelectionForHighlight, 220);
    };
    document.addEventListener('selectionchange', onSelectionChange);

    viewport.addEventListener('click', (e) => {
        if (didSwipeRecently) return;
        const mark = e.target.closest('mark.bookly-hl');
        if (mark && contentEl.contains(mark)) {
            e.stopPropagation();
            const id = parseInt(mark.getAttribute('data-hl-id'), 10);
            const hl = highlights.find(h => h.id === id);
            if (hl) openHighlightPopover(null, mark.getBoundingClientRect(), hl);
            return;
        }
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        if (activeHlPopover || kindleSel) {
            closeHighlightPopover();
            return;
        }
        // Bei aktivem Mitlese-Player: Klick/Tap auf einen Satz springt das Audio direkt dorthin
        if (audiobook && audiobook.getViewMode() === 'readalong' && contentEl.contains(e.target) && !e.target.closest('a, button')) {
            const off = charOffsetFromPoint(contentEl, e.clientX, e.clientY, viewport.getBoundingClientRect());
            if (off !== null) {
                audiobook.startFromPosition(currentChapter, off, { targetView: 'readalong', autoPlay: true });
                return;
            }
        }
        // Absatz-Fokus per Tap/Klick umschalten (#13)
        if (prefs.focus_mode === 'paragraph') {
            const pTarget = e.target.closest('p, blockquote, li');
            if (pTarget && contentEl.contains(pTarget)) {
                contentEl.querySelectorAll('.is-focused-p').forEach(n => n.classList.remove('is-focused-p'));
                pTarget.classList.add('is-focused-p');
            }
        }
        // Sanfter Klick/Tap überall in der Lesefläche (inkl. Ränder/Leerraum) schaltet im Zen-Modus das Menü-HUD um
        if (!e.target.closest('a, button')) {
            if (settingsOpen) { settingsOpen = false; renderSettingsPopover(); return; }
            if (ambientOpen) { ambientOpen = false; renderAmbientPopover(); return; }
            if (zenMode) {
                setZenPeek(!zenPeek);
            }
        }
    });

    async function toggleSilkBookmark(forceAdd = false) {
        if (isShared || !chapterReady) return;
        const curOff = estimateCurrentCharOffset();
        const existing = bookmarks.find(b => b.chapter_index === currentChapter && Math.abs(b.char_offset - curOff) < 350);
        if (existing && !forceAdd) {
            await api(`/api/bookmarks/${existing.id}`, { method: 'DELETE' }).catch(() => {});
            bookmarks = bookmarks.filter(b => b.id !== existing.id);
            triggerHaptic(0);
            updateFooterInfo();
            toast('Seiden-Lesezeichen entfernt.');
            return;
        }
        const { fullText } = collectTextNodes(contentEl);
        const excerpt = fullText.slice(curOff, curOff + 110).replace(/\s+/g, ' ').trim();
        const payload = {
            chapter_index: currentChapter,
            char_offset: curOff,
            label: `Seite ${currentPage + 1}`,
            excerpt,
        };
        try {
            const res = await api(`/api/books/${bookId}/bookmarks`, { method: 'POST', body: payload });
            if (res?.bookmark) bookmarks.push(res.bookmark);
        } catch {
            enqueueOfflineSync(`/api/books/${bookId}/bookmarks`, 'POST', payload).catch(() => {});
            bookmarks.push({ id: Date.now(), ...payload });
        }
        triggerHaptic(1);
        updateFooterInfo();
        toast('Seiden-Lesezeichen gesetzt.');
    }

    /* ---------- Events ---------- */
    document.getElementById('r-back').onclick = async () => {
        await saveProgressNow({ keepalive: false });
        await sessionTracker.flush();
        navigate('#/');
    };
    document.getElementById('r-jump-furthest')?.addEventListener('click', () => { pushThumbAnchor(); jumpToFurthest(); });
    document.getElementById('r-prev').onclick = () => { if (!didSwipeRecently) prevPage(); };
    document.getElementById('r-next').onclick = () => { if (!didSwipeRecently) nextPage(); };
    document.getElementById('r-scroll-prev').onclick = () => loadChapter(currentChapter - 1, 0);
    document.getElementById('r-scroll-next').onclick = () => loadChapter(currentChapter + 1, 0);
    document.getElementById('r-zen-btn').onclick = toggleZen;
    document.getElementById('r-zen-exit-pill').onclick = () => setZenState(false, true);
    document.getElementById('r-settings-btn').onclick = () => {
        ambientOpen = false; renderAmbientPopover();
        settingsOpen = !settingsOpen; renderSettingsPopover();
    };
    document.getElementById('r-ambient-btn').onclick = () => {
        settingsOpen = false; renderSettingsPopover();
        ambientOpen = !ambientOpen; renderAmbientPopover();
    };
    document.getElementById('r-audio-btn')?.addEventListener('click', () => {
        if (!audiobook) return;
        settingsOpen = false; renderSettingsPopover();
        ambientOpen = false; renderAmbientPopover();
        if (audiobook.getViewMode() === 'hidden') {
            audiobook.startFromPosition(currentChapter, estimateCurrentCharOffset(), { targetView: 'readalong', autoPlay: true });
        } else if (audiobook.getViewMode() === 'readalong') {
            audiobook.switchToFullscreen();
        } else {
            audiobook.switchToText();
        }
    });
    document.getElementById('r-drawer-btn').onclick = () => {
        settingsOpen = false; renderSettingsPopover();
        ambientOpen = false; renderAmbientPopover();
        drawerOpen = true;
        drawerTab = 'toc';
        overviewChapter = currentChapter;
        renderDrawer();
    };
    document.getElementById('r-search-btn').onclick = () => {
        settingsOpen = false; renderSettingsPopover();
        ambientOpen = false; renderAmbientPopover();
        drawerOpen = true;
        drawerTab = 'search';
        overviewChapter = currentChapter;
        renderDrawer();
    };
    document.getElementById('r-silk-bookmark')?.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSilkBookmark(false);
    });
    document.getElementById('r-page-info')?.addEventListener('click', () => {
        const order = ['chapter_time', 'chapter_pages', 'book_pct'];
        const nextIdx = (order.indexOf(prefs.footer_metric || 'chapter_time') + 1) % order.length;
        prefs.footer_metric = order[nextIdx];
        updateFooterInfo();
        savePrefs();
    });

    // Interaktiver Daumen-Scrubber (#9)
    const scrubberEl = document.getElementById('r-scrubber');
    const scrubPreviewSlot = document.getElementById('r-scrubber-preview-slot');
    if (scrubberEl && scrubPreviewSlot) {
        let isScrubbing = false;
        let scrubTarget = null;
        const resolveScrubFraction = (clientX) => {
            const rect = scrubberEl.getBoundingClientRect();
            const frac = Math.max(0, Math.min(0.999, (clientX - rect.left) / Math.max(1, rect.width)));
            const total = Math.max(1, manifest.total_chars || 1);
            const targetChar = Math.round(total * frac);
            let acc = 0;
            for (let i = 0; i < chapters.length; i++) {
                const len = chapters[i]?.char_count || 0;
                if (acc + len >= targetChar || i === chapters.length - 1) {
                    return { chapter_index: i, char_offset: Math.max(0, targetChar - acc), pct: Math.round(frac * 100), title: chapters[i]?.title || `Kapitel ${i + 1}` };
                }
                acc += len;
            }
            return { chapter_index: 0, char_offset: 0, pct: 0, title: chapters[0]?.title || 'Kapitel 1' };
        };
        const showScrubPreview = (t) => {
            scrubPreviewSlot.innerHTML = `
                <div class="scrubber-preview-card">
                    <div class="scrubber-preview-title">${esc(t.title)} · ${t.pct} %</div>
                    <div style="font-size:11.5px;color:var(--ink-muted)">Loslassen zum Springen (Daumen-Anker wird gemerkt)</div>
                </div>
            `;
        };
        scrubberEl.addEventListener('pointerdown', (e) => {
            isScrubbing = true;
            scrubberEl.setPointerCapture?.(e.pointerId);
            scrubTarget = resolveScrubFraction(e.clientX);
            showScrubPreview(scrubTarget);
        });
        scrubberEl.addEventListener('pointermove', (e) => {
            if (!isScrubbing) return;
            scrubTarget = resolveScrubFraction(e.clientX);
            showScrubPreview(scrubTarget);
        });
        const finishScrub = async () => {
            if (!isScrubbing) return;
            isScrubbing = false;
            scrubPreviewSlot.innerHTML = '';
            if (!scrubTarget) return;
            pushThumbAnchor();
            if (scrubTarget.chapter_index !== currentChapter) {
                await loadChapter(scrubTarget.chapter_index, scrubTarget.char_offset);
            } else {
                layoutPagination(scrubTarget.char_offset);
                updateFooterInfo();
                scheduleProgressSave();
            }
        };
        scrubberEl.addEventListener('pointerup', finishScrub);
        scrubberEl.addEventListener('pointercancel', () => { isScrubbing = false; scrubPreviewSlot.innerHTML = ''; });
    }

    // Vollbild-/Zen-Modus: Oberer Rand-Hover, Mausbewegungs-Pill (nur echte Maus!) & Fullscreen-Sync
    const zenSensor = document.getElementById('r-zen-sensor');
    const chromeTop = document.getElementById('r-chrome-top');
    zenSensor.addEventListener('mouseenter', () => { if (zenMode) setZenPeek(true); });
    zenSensor.addEventListener('click', () => { if (zenMode) setZenPeek(true); });
    chromeTop.addEventListener('mouseleave', () => {
        if (zenMode && !settingsOpen && !drawerOpen) setZenPeek(false);
    });
    const onPointerMove = (e) => {
        if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
            setInputMode(e.pointerType);
        }
        if (zenMode && e.pointerType === 'mouse') flashZenPill();
    };
    shell.addEventListener('pointermove', onPointerMove, { passive: true });

    const onFullscreenChange = () => {
        if (!document.fullscreenElement && zenMode && !window.BooklyAndroid) {
            setZenState(false, false);
        }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);

    const onKeyDown = (e) => {
        if (e.target.closest('input, textarea')) return;
        if (e.key === 'Escape') {
            const modalRoot = document.getElementById('modal-root');
            if (modalRoot && modalRoot.innerHTML.trim() !== '') return;
            const ausklangEl = document.getElementById('r-ausklang');
            if (ausklangEl) {
                const extras = document.getElementById('r-extras-slot');
                if (extras) extras.innerHTML = '';
                reachedBookEndAtMs = Date.now();
                return;
            }
            if (drawerOpen) { closeDrawer(); return; }
            if (settingsOpen) { settingsOpen = false; renderSettingsPopover(); return; }
            if (ambientOpen) { ambientOpen = false; renderAmbientPopover(); return; }
            if (activeHlPopover) { closeHighlightPopover(); return; }
            if (zenMode) { toggleZen(); }
            return;
        }
        if (isReaderBlockedByOverlay()) return;
        if (audiobook && audiobook.getViewMode() === 'fullscreen') {
            if (e.key === ' ') {
                e.preventDefault();
                audiobook.togglePlay();
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                audiobook.skipBy(15);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                audiobook.skipBy(-15);
            }
            return;
        }
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
            e.preventDefault();
            nextPage({ isRepeat: Boolean(e.repeat) });
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
            e.preventDefault();
            prevPage();
        } else if (e.key === 'z' || e.key === 'Z' || e.key === 'f' || e.key === 'F') {
            toggleZen();
        }
    };
    window.addEventListener('keydown', onKeyDown);

    const startKindleSelectionAt = (clientX, clientY, openMenuNow = false) => {
        if (isShared) return false;
        const vpRect = viewport.getBoundingClientRect();
        const off = charOffsetFromPoint(contentEl, clientX, clientY, vpRect);
        if (off === null) return false;
        const { fullText } = collectTextNodes(contentEl);
        const word = expandOffsetToWord(fullText, off);
        if (word.end <= word.start) return false;

        try { navigator.vibrate?.(16); } catch { /* silent */ }
        kindleSel = { start: word.start, end: word.end, anchorStart: word.start, anchorEnd: word.end };
        renderKindleSelectionOverlay();
        if (openMenuNow) {
            const anchor = anchorFromCharRange(contentEl, kindleSel.start, kindleSel.end);
            const rect = getKindleSelectionBoundingRect();
            if (anchor && rect) openHighlightPopover(anchor, rect, null);
        }
        return true;
    };

    const showKindleBarForCurrentSel = () => {
        if (!kindleSel || kindleSel.end <= kindleSel.start) return;
        const anchor = anchorFromCharRange(contentEl, kindleSel.start, kindleSel.end);
        const rect = getKindleSelectionBoundingRect();
        if (anchor && rect) {
            openHighlightPopover(anchor, rect, null);
        }
    };

    contentEl.addEventListener('contextmenu', (e) => {
        if (!isTouchInteraction()) return;
        e.preventDefault();
        clearTimeout(longPressTimer);
        if (!kindleSel) {
            startKindleSelectionAt(e.clientX, e.clientY, true);
        } else {
            showKindleBarForCurrentSel();
        }
    });

    // Touch-Swipe, Linker Rand-Dimmer (#12) & Kindle Long-Press-Markierung (inkl. Rand-Blättern)
    const stageEl = document.getElementById('r-stage');
    const dimmerHud = document.getElementById('r-dimmer-hud');
    let touchStartX = 0;
    let touchStartY = 0;
    let touchMulti = false;
    let edgeDimCandidate = false;
    let isEdgeDimmingActive = false;
    let edgeDimStartVal = 0;
    let dimmerHudTimer = null;

    const updateKindleSelectionAtPoint = (clientX, clientY, mode) => {
        const vpRect = viewport.getBoundingClientRect();
        const off = charOffsetFromPoint(contentEl, clientX, clientY, vpRect);
        if (off === null) return;
        const { fullText } = collectTextNodes(contentEl);
        const word = expandOffsetToWord(fullText, off);
        if (!kindleSel || word.end <= word.start) return;

        if (mode === 'drag-from-longpress') {
            if (word.end >= kindleSel.anchorEnd) {
                kindleSel.start = kindleSel.anchorStart;
                kindleSel.end = word.end;
            } else if (word.start <= kindleSel.anchorStart) {
                kindleSel.start = word.start;
                kindleSel.end = kindleSel.anchorEnd;
            } else {
                kindleSel.start = kindleSel.anchorStart;
                kindleSel.end = kindleSel.anchorEnd;
            }
        } else if (mode === 'start') {
            if (word.start < kindleSel.end) {
                kindleSel.start = word.start;
            } else {
                kindleSel.start = kindleSel.end;
                kindleSel.end = word.end;
                draggingHandle = 'end';
            }
        } else if (mode === 'end') {
            if (word.end > kindleSel.start) {
                kindleSel.end = word.end;
            } else {
                kindleSel.end = kindleSel.start;
                kindleSel.start = word.start;
                draggingHandle = 'start';
            }
        }
        const snapped = snapRangeToPunctuation(fullText, kindleSel.start, kindleSel.end);
        if (snapped.end > snapped.start) {
            kindleSel.start = snapped.start;
            kindleSel.end = snapped.end;
        }
        renderKindleSelectionOverlay();
    };

    const turnPageDuringSelection = (dir) => {
        if (!kindleSel || (!isKindleDragging && !draggingHandle) || prefs.reading_mode !== 'paged') {
            cancelSelectionEdgeTurn();
            return;
        }
        if (dir === 'next' && currentPage + 1 >= totalPages) {
            const now = Date.now();
            if (now - selLastEdgeToastMs > 2600) {
                selLastEdgeToastMs = now;
                toast('Kapitelende erreicht (Markierungen gelten innerhalb eines Kapitels).');
            }
            cancelSelectionEdgeTurn();
            return;
        }
        if (dir === 'prev' && currentPage <= 0) {
            const now = Date.now();
            if (now - selLastEdgeToastMs > 2600) {
                selLastEdgeToastMs = now;
                toast('Kapitelanfang erreicht.');
            }
            cancelSelectionEdgeTurn();
            return;
        }

        // Seite sofort und ohne Abbruch des Markierungsmodus wechseln
        currentPage += (dir === 'next' ? 1 : -1);
        columnsEl.style.transition = 'none';
        columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
        triggerHaptic(1);
        noteIfAtBookEnd();
        updateFooterInfo();
        scheduleProgressSave();

        const bounds = findVisiblePageCharBounds(contentEl, viewport.getBoundingClientRect());
        if (bounds) {
            const { fullText } = collectTextNodes(contentEl);
            if (dir === 'next') {
                const firstWord = expandOffsetToWord(fullText, bounds.first);
                if (firstWord.end > firstWord.start) {
                    if (draggingHandle === 'start') {
                        if (firstWord.start < kindleSel.end) {
                            kindleSel.start = firstWord.start;
                        } else {
                            kindleSel.start = kindleSel.end;
                            kindleSel.end = firstWord.end;
                            draggingHandle = 'end';
                        }
                    } else {
                        kindleSel.end = Math.max(kindleSel.end, firstWord.end);
                    }
                }
            } else {
                const lastWord = expandOffsetToWord(fullText, bounds.last);
                if (lastWord.end > lastWord.start) {
                    if (draggingHandle === 'end') {
                        if (lastWord.end > kindleSel.start) {
                            kindleSel.end = lastWord.end;
                        } else {
                            kindleSel.end = kindleSel.start;
                            kindleSel.start = lastWord.start;
                            draggingHandle = 'start';
                        }
                    } else {
                        kindleSel.start = Math.min(kindleSel.start, lastWord.start);
                    }
                }
            }
            const snapped = snapRangeToPunctuation(fullText, kindleSel.start, kindleSel.end);
            if (snapped.end > snapped.start) {
                kindleSel.start = snapped.start;
                kindleSel.end = snapped.end;
            }
        }
        renderKindleSelectionOverlay();
        selPostTurnUntil = Date.now() + 280;

        // Bleibt der Finger am Rand, nach 750 ms zur nächsten Seite weiterblättern
        selEdgeTimer = setTimeout(() => {
            if (selEdgeDir === dir && (isKindleDragging || draggingHandle)) {
                turnPageDuringSelection(dir);
            }
        }, 750);
    };

    const scheduleSelectionEdgeTurn = (dir) => {
        if (selEdgeDir === dir && selEdgeTimer) return;
        cancelSelectionEdgeTurn();
        selEdgeDir = dir;
        const hintEl = dir === 'next' ? selEdgeNext : selEdgePrev;
        if (hintEl) {
            hintEl.classList.add('is-active');
            // Reflow für sauberen Animations-Neustart
            void hintEl.offsetWidth;
            hintEl.classList.add('is-holding');
        }
        selEdgeTimer = setTimeout(() => {
            if (selEdgeDir === dir && (isKindleDragging || draggingHandle)) {
                turnPageDuringSelection(dir);
            }
        }, 450);
    };

    const runSelectionScrollLoop = () => {
        if (!selScrollSpeed || (!isKindleDragging && !draggingHandle) || prefs.reading_mode !== 'scroll') {
            stopSelectionAutoScroll();
            return;
        }
        viewport.scrollTop += selScrollSpeed;
        updateKindleSelectionAtPoint(
            selLastPointer.x,
            selLastPointer.y - (draggingHandle ? 24 : 12),
            draggingHandle || 'drag-from-longpress'
        );
        selScrollRaf = requestAnimationFrame(runSelectionScrollLoop);
    };

    const onTouchStart = (e) => {
        setInputMode('touch');
        clearTimeout(longPressTimer);
        touchMulti = e.touches.length > 1;
        if (touchMulti) return;
        const t = e.changedTouches[0];
        touchStartX = t.clientX;
        touchStartY = t.clientY;
        edgeDimCandidate = !kindleSel && !draggingHandle && t.clientX <= 28;
        isEdgeDimmingActive = false;
        edgeDimStartVal = Number(prefs.dimmer_level) || 0;

        if (!isShared && !kindleSel && isTouchInteraction() && e.target.closest('#r-viewport') && !e.target.closest('a, button')) {
            const startX = t.clientX;
            const startY = t.clientY;
            longPressTimer = setTimeout(() => {
                if (startKindleSelectionAt(startX, startY, false)) {
                    isKindleDragging = true;
                    edgeDimCandidate = false;
                }
            }, 320);
        }
    };

    const onTouchMove = (e) => {
        if (touchMulti) {
            clearTimeout(longPressTimer);
            cancelSelectionEdgeTurn();
            stopSelectionAutoScroll();
            return;
        }
        const t = e.changedTouches[0];
        if (!isKindleDragging && !draggingHandle && edgeDimCandidate) {
            const absDx = Math.abs(t.clientX - touchStartX);
            const absDy = Math.abs(t.clientY - touchStartY);
            if (!isEdgeDimmingActive && absDy > 14 && absDy > absDx * 1.35) {
                isEdgeDimmingActive = true;
            }
            if (isEdgeDimmingActive) {
                clearTimeout(longPressTimer);
                e.preventDefault();
                const delta = (t.clientY - touchStartY) / 360;
                prefs.dimmer_level = Math.max(0, Math.min(0.65, Number((edgeDimStartVal + delta).toFixed(2))));
                applyDimmer();
                if (prefs.dimmer_level === 0 && prefs.auto_brightness === true) {
                    prefs.auto_brightness = false;
                    try { window.BooklyAndroid?.setAutoBrightness?.(false); } catch { /* silent */ }
                }
                if (dimmerHud) {
                    dimmerHud.textContent = `☀ Helligkeit ${Math.round((1 - prefs.dimmer_level / 0.65) * 100)} %`;
                    dimmerHud.classList.add('visible');
                    clearTimeout(dimmerHudTimer);
                    dimmerHudTimer = setTimeout(() => dimmerHud.classList.remove('visible'), 900);
                }
                return;
            }
        }
        if (draggingHandle || isKindleDragging) {
            e.preventDefault();
            selLastPointer = { x: t.clientX, y: t.clientY };
            const mode = draggingHandle || 'drag-from-longpress';
            const yAdj = draggingHandle ? 24 : 12;

            if (prefs.reading_mode === 'paged') {
                const sRect = stageEl.getBoundingClientRect();
                const nearRight = t.clientX >= sRect.right - 38;
                const nearBottom = t.clientY >= sRect.bottom - 34;
                const nearLeft = t.clientX <= sRect.left + 38;
                const nearTop = t.clientY <= sRect.top + 34;

                let edgeDir = null;
                if (nearRight || (nearBottom && draggingHandle !== 'start')) {
                    edgeDir = 'next';
                } else if (nearLeft || (nearTop && draggingHandle !== 'end')) {
                    edgeDir = 'prev';
                }

                if (edgeDir) {
                    scheduleSelectionEdgeTurn(edgeDir);
                } else {
                    cancelSelectionEdgeTurn();
                    selPostTurnUntil = 0;
                }

                if (!edgeDir || Date.now() >= selPostTurnUntil) {
                    updateKindleSelectionAtPoint(t.clientX, t.clientY - yAdj, mode);
                }
            } else {
                const vpRect = viewport.getBoundingClientRect();
                if (t.clientY >= vpRect.bottom - 56) {
                    selScrollSpeed = 7;
                    if (!selScrollRaf) selScrollRaf = requestAnimationFrame(runSelectionScrollLoop);
                } else if (t.clientY <= vpRect.top + 56) {
                    selScrollSpeed = -7;
                    if (!selScrollRaf) selScrollRaf = requestAnimationFrame(runSelectionScrollLoop);
                } else {
                    stopSelectionAutoScroll();
                }
                updateKindleSelectionAtPoint(t.clientX, t.clientY - yAdj, mode);
            }
            return;
        }
        if (Math.hypot(t.clientX - touchStartX, t.clientY - touchStartY) > 20) {
            clearTimeout(longPressTimer);
        }
    };

    const onTouchEnd = (e) => {
        clearTimeout(longPressTimer);
        cancelSelectionEdgeTurn();
        stopSelectionAutoScroll();
        if (isEdgeDimmingActive) {
            edgeDimCandidate = false;
            isEdgeDimmingActive = false;
            savePrefs();
            return;
        }
        edgeDimCandidate = false;
        if (touchMulti) return;

        if (isKindleDragging || draggingHandle) {
            isKindleDragging = false;
            draggingHandle = null;
            selPostTurnUntil = 0;
            didSwipeRecently = true;
            setTimeout(() => { didSwipeRecently = false; }, 320);
            showKindleBarForCurrentSel();
            return;
        }

        if (kindleSel) return;

        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) {
            setTimeout(handleSelectionForHighlight, 60);
            return;
        }
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.25) {
            if (isReaderBlockedByOverlay()) return;
            didSwipeRecently = true;
            setTimeout(() => { didSwipeRecently = false; }, 320);
            if (dx < 0) nextPage(); else prevPage();
        }
    };
    stageEl.addEventListener('touchstart', onTouchStart, { passive: true });
    stageEl.addEventListener('touchmove', onTouchMove, { passive: false });
    stageEl.addEventListener('touchend', onTouchEnd, { passive: true });
    stageEl.addEventListener('touchcancel', () => {
        clearTimeout(longPressTimer);
        cancelSelectionEdgeTurn();
        stopSelectionAutoScroll();
        edgeDimCandidate = false;
        isEdgeDimmingActive = false;
        if (isKindleDragging || draggingHandle) {
            isKindleDragging = false;
            draggingHandle = null;
            selPostTurnUntil = 0;
            showKindleBarForCurrentSel();
        }
    }, { passive: true });

    const onScroll = () => {
        if (prefs.reading_mode === 'scroll') {
            updateFooterInfo();
            scheduleProgressSave();
        }
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });

    const onResize = () => {
        layoutPagination(estimateCurrentCharOffset());
        if (kindleSel) renderKindleSelectionOverlay();
        if (drawerOpen) {
            const nowDesktop = isDesktopOverviewLayout();
            if (nowDesktop !== drawerWasDesktop) {
                renderDrawer();
            } else if (overviewController) {
                overviewController.refreshLayout();
            }
        }
    };
    window.addEventListener('resize', onResize);

    // App-Design gewechselt (Knopf oder System): passendes Lese-Profil anwenden
    const onThemeChange = () => {
        applyTypography();
        if (settingsOpen) renderSettingsPopover();
    };
    window.addEventListener('bookly:themechange', onThemeChange);

    const onVisibilityChange = () => {
        if (document.hidden) saveProgressNow({ keepalive: true });
    };
    const onPageHide = () => {
        saveProgressNow({ keepalive: true });
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    window.__booklyVolumeKey = (dir) => {
        if (prefs.volume_keys_turn === false || isReaderBlockedByOverlay()) return;
        if (dir === 'next') nextPage();
        else if (dir === 'prev') prevPage();
    };
    try { window.BooklyAndroid?.setVolumeKeyPaging?.(prefs.volume_keys_turn !== false); } catch { /* silent */ }
    try { window.BooklyAndroid?.setAutoBrightness?.(prefs.auto_brightness === true); } catch { /* silent */ }
    resetWakeInactivity();

    window.__booklyFlushProgress = (keepalive = true) => {
        saveProgressNow({ keepalive: Boolean(keepalive) });
        sessionTracker.flush();
    };
    window.__booklyReaderBack = () => {
        const extras = document.getElementById('r-extras-slot');
        if (extras && extras.innerHTML.trim() !== '') {
            extras.innerHTML = '';
            reachedBookEndAtMs = Date.now();
            return true;
        }
        if (activeHlPopover) { closeHighlightPopover(); return true; }
        if (ambientOpen) { ambientOpen = false; renderAmbientPopover(); return true; }
        if (settingsOpen) { settingsOpen = false; renderSettingsPopover(); return true; }
        if (drawerOpen) { closeDrawer(); return true; }
        if (audiobook && audiobook.getViewMode() === 'fullscreen') {
            audiobook.switchToText();
            return true;
        }
        return false;
    };

    activeCleanup = () => {
        if (chapterReady) {
            saveProgressNow({ keepalive: true });
            sessionTracker.flush();
        }
        audiobook?.destroy();
        audiobook = null;
        isDestroyed = true;
        destroyOverview();
        cancelSleepTimer();
        unsubscribeAmbient();
        stopAmbient(250);
        setScreenKeepAwake(false);
        clearTimeout(wakeInactivityTimer);
        clearTimeout(dimmerHudTimer);
        clearTimeout(saveTimer);
        clearTimeout(zenPillTimer);
        clearTimeout(zenLayoutTimer);
        clearTimeout(selectionTimer);
        clearThumbAnchorTimers();
        cancelSelectionEdgeTurn();
        stopSelectionAutoScroll();
        cancelFlipAnimation();
        document.title = prevTitle;
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('bookly:themechange', onThemeChange);
        window.removeEventListener('pagehide', onPageHide);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        document.removeEventListener('fullscreenchange', onFullscreenChange);
        document.removeEventListener('selectionchange', onSelectionChange);
        document.removeEventListener('mouseup', onDocumentMouseUp);
        window.__booklyFlushProgress = null;
        window.__booklyReaderBack = null;
        window.__booklyVolumeKey = null;
        if (!window.BooklyAndroid && document.fullscreenElement) document.exitFullscreen().catch(() => {});
        try {
            window.BooklyAndroid?.setVolumeKeyPaging?.(false);
            window.BooklyAndroid?.setAutoBrightness?.(false);
            window.BooklyAndroid?.setImmersive?.(false);
            const uiTheme = getEffectiveUiTheme();
            window.BooklyAndroid?.setSystemBars?.(UI_BAR_COLORS[uiTheme], uiTheme === 'dark');
        } catch { /* silent */ }
    };

    if (hasAudiobook) {
        audiobook = createAudiobookController({
            book,
            bookId,
            isShared,
            apiPrefix,
            chapters,
            tracks: audioTracks,
            prefs,
            shell,
            stageEl,
            viewport,
            contentEl,
            getCurrentChapter: () => currentChapter,
            getCurrentPage: () => currentPage,
            getReadingMode: () => prefs.reading_mode,
            loadChapter,
            jumpToCharOffset: (off) => {
                layoutPagination(off);
                updateFooterInfo();
            },
            onProgressSync: (override, force) => {
                saveProgressNow({ keepalive: false, override });
                if (force) updateFooterInfo();
            },
            onSavePrefs: savePrefs,
            onOpenDrawer: () => {
                settingsOpen = false; renderSettingsPopover();
                ambientOpen = false; renderAmbientPopover();
                drawerOpen = true;
                drawerTab = 'toc';
                overviewChapter = currentChapter;
                renderDrawer();
            },
            onOpenAmbient: () => {
                settingsOpen = false; renderSettingsPopover();
                ambientOpen = !ambientOpen; renderAmbientPopover();
            },
            onBackToLibrary: async () => {
                await saveProgressNow({ keepalive: false });
                await sessionTracker.flush();
                navigate('#/');
            },
            onReachedBookEnd: () => {
                openAusklangOverlay({
                    slot: document.getElementById('r-extras-slot'),
                    book,
                    highlights,
                    sessionSec: sessionTracker.getElapsedSec(),
                    onClose: () => { reachedBookEndAtMs = Date.now(); },
                });
            },
            isSleepAtChapterEnd: () => sleepAtChapterEnd,
            onConsumeSleepAtChapterEnd: () => {
                sleepAtChapterEnd = false;
                stopAmbient(1200);
                setScreenKeepAwake(false);
                updateSleepBadge();
            },
            getSleepLabel: () => {
                if (sleepAtChapterEnd) return 'Kapitelende';
                if (sleepEndMs > Date.now()) return `${Math.max(1, Math.ceil((sleepEndMs - Date.now()) / 60000))}m`;
                return '';
            },
            onToggleVolumeKeyPaging: (enabled) => {
                try { window.BooklyAndroid?.setVolumeKeyPaging?.(enabled && prefs.volume_keys_turn !== false); } catch { /* silent */ }
            },
        });
    }

    await loadChapter(currentChapter, pendingTargetOffset);
    if (myRenderSeq !== renderReaderSeq || isDestroyed) return;

    if (audiobook && (initialMode === 'listen' || initialMode === 'readalong')) {
        const useSavedAudio = startChapter === null && startOffset === null && !startAtMax && (book.state.audio_time_sec || 0) > 0;
        await audiobook.startFromPosition(currentChapter, pendingTargetOffset, {
            targetView: initialMode === 'listen' ? 'fullscreen' : 'readalong',
            autoPlay: true,
            savedAudioTimeSec: useSavedAudio ? book.state.audio_time_sec : null,
        });
    }
}

function renderPdfReader(container, book, prefs, { isShared = false, apiPrefix = `/api/books/${book.id}`, shareProgressKey = null, prevTitle = state.siteName } = {}) {
    let page = book.state.pdf_page || 1;
    const pdfUrl = apiUrl(`${apiPrefix}/file`);
    const isAndroidApp = Boolean(window.BooklyAndroid?.openPdf);
    const absolutePdfUrl = new URL(pdfUrl, window.location.origin).href;
    container.innerHTML = `
        <div class="reader-shell" data-reader-theme="${esc(resolveReaderProfile(prefs).theme)}">
            <header class="reader-chrome-top">
                <button class="reader-icon-btn" id="pdf-back">${state.user ? '← Bibliothek' : 'Anmelden'}</button>
                <div class="reader-title-bar">
                    <span class="reader-book-title">${esc(book.title)}</span>
                    <span class="reader-chapter-name">PDF-Ansicht</span>
                </div>
                <div class="reader-chrome-actions">
                    <label style="font-size:12px;color:var(--r-muted);display:flex;align-items:center;gap:6px">
                        Seite merken:
                        <input type="number" id="pdf-page-inp" min="1" value="${page}" style="width:62px;padding:4px 6px;border-radius:6px;border:1px solid var(--r-border);background:var(--r-page)">
                    </label>
                    <a class="reader-icon-btn" href="${pdfUrl}?download=1" target="_blank">↓</a>
                </div>
            </header>
            ${isAndroidApp ? `
                <div style="flex:1;display:flex;align-items:center;justify-content:center;padding:24px">
                    <div class="auth-card" style="max-width:420px;text-align:center">
                        <h2 style="margin:0 0 8px;font-family:var(--font-serif)">${esc(book.title)}</h2>
                        <p class="auth-subtitle" style="margin-bottom:20px">PDF-Dokumente werden auf Android im nativen PDF-Viewer geöffnet.</p>
                        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
                            <button class="btn btn-primary" id="pdf-open-native">PDF öffnen</button>
                            <a class="btn" href="${pdfUrl}?download=1" target="_blank">Herunterladen</a>
                        </div>
                    </div>
                </div>
            ` : `<iframe class="pdf-frame" src="${pdfUrl}#page=${page}" title="${esc(book.title)}"></iframe>`}
        </div>
    `;
    document.getElementById('pdf-back').onclick = () => navigate('#/');
    if (isAndroidApp) {
        document.getElementById('pdf-open-native')?.addEventListener('click', () => {
            window.BooklyAndroid.openPdf(absolutePdfUrl, book.title || 'Dokument');
        });
    }
    document.getElementById('pdf-page-inp').addEventListener('change', async (e) => {
        const p = Math.max(1, parseInt(e.target.value, 10) || 1);
        if (isShared && shareProgressKey) {
            try { localStorage.setItem(shareProgressKey, JSON.stringify({ pdf_page: p, progress: 0.1 })); } catch { /* silent */ }
            toast(`Seite ${p} gemerkt.`);
            return;
        }
        await api(`/api/books/${book.id}/progress`, { method: 'PUT', body: { pdf_page: p, progress: 0.1 } });
        toast(`Seite ${p} gemerkt.`);
    });
    const onThemeChange = () => {
        container.querySelector('.reader-shell')?.setAttribute('data-reader-theme', resolveReaderProfile(prefs).theme);
    };
    window.addEventListener('bookly:themechange', onThemeChange);
    activeCleanup = () => {
        window.removeEventListener('bookly:themechange', onThemeChange);
        document.title = prevTitle;
    };
}
