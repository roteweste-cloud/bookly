import { api, apiUrl, esc, state, toast } from './api.js';
import { navigate } from './app.js';
import { applyHighlightsToDom, collectTextNodes, getRectForCharOffset, resolveSearchMatchInDom, selectionToAnchor, unwrapMarks, wrapTextRange } from './highlights.js';

const DEFAULT_PREFS = {
    reader_theme: 'paper',      // paper | warm | night
    ink_color: 'ink',           // ink | sepia | graphite | midnight | forest
    font_family: 'literata',    // literata | garamond | sourceserif | inter
    font_size: 19,              // 15..28
    line_height: 1.68,          // 1.45..2.0
    margin_size: 'balanced',    // narrow | balanced | wide
    text_align: 'justify',      // justify | left
    first_line_indent: true,
    paper_grain: true,
    reading_mode: 'paged',      // paged | scroll
    spread_mode: 'auto',        // auto | single
    page_turn_anim: 'flip',     // flip | fade | none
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

export function destroyReader() {
    if (activeCleanup) {
        activeCleanup();
        activeCleanup = null;
    }
}

export async function renderReader(container, bookId, { shareToken = null } = {}) {
    destroyReader();

    const isShared = Boolean(shareToken);
    const apiPrefix = isShared ? `/api/share/${encodeURIComponent(shareToken)}` : `/api/books/${bookId}`;

    container.innerHTML = `<div class="boot-screen"><div class="boot-mark">B</div><p>Buch wird aufgeschlagen…</p></div>`;

    let manifestRes, hlRes = { highlights: [] };
    try {
        if (isShared) {
            manifestRes = await api(`${apiPrefix}/manifest`);
        } else {
            [manifestRes, hlRes] = await Promise.all([
                api(`${apiPrefix}/manifest`),
                api(`${apiPrefix}/highlights`),
            ]);
        }
    } catch (err) {
        if (isShared) {
            container.innerHTML = `
                <div class="auth-shell">
                    <div class="auth-card">
                        <div class="auth-brand">
                            <span class="brand-badge">B</span>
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

    const book = manifestRes.book;
    const manifest = manifestRes.manifest || { chapters: [], total_chars: 0 };
    let highlights = hlRes.highlights || [];

    let savedGuestPrefs = {};
    if (!state.user) {
        try { savedGuestPrefs = JSON.parse(localStorage.getItem('bookly_guest_prefs') || '{}') || {}; } catch { /* ignore */ }
    }
    const prefs = { ...DEFAULT_PREFS, ...(state.user?.preferences || savedGuestPrefs) };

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

    const chapters = manifest.chapters || [];
    let currentChapter = Math.min(Math.max(0, book.state.chapter_index || 0), Math.max(0, chapters.length - 1));
    let currentPage = 0;
    let totalPages = 1;
    let pageStepPx = 0;
    let zenMode = false;
    let zenPeek = false;
    let zenPillTimer = null;
    let flipCancel = null;
    let drawerOpen = false;
    let drawerTab = 'toc'; // toc | highlights | search
    let settingsOpen = false;
    let pendingTargetOffset = book.state.char_offset || 0;
    let saveTimer = null;

    container.innerHTML = `
        <div class="reader-shell" id="reader-shell" data-reader-theme="${esc(prefs.reader_theme)}" data-reader-ink="${esc(prefs.ink_color || 'ink')}" data-paper-grain="${prefs.paper_grain ? '1' : '0'}">
            <div class="reader-paper-grain"></div>
            <div class="reader-zen-top-sensor" id="r-zen-sensor" aria-hidden="true"></div>
            <button class="reader-zen-pill" id="r-zen-exit-pill" type="button" title="Vollbild verlassen (Esc)">✕ Vollbild verlassen</button>

            <header class="reader-chrome-top" id="r-chrome-top">
                <div class="reader-chrome-actions">
                    <button class="reader-icon-btn" id="r-back" title="${state.user ? 'Zurück zur Bibliothek' : 'Zur Anmeldung'}">${state.user ? '← Bibliothek' : 'Anmelden'}</button>
                    <button class="reader-icon-btn" id="r-drawer-btn" title="${isShared ? 'Inhalt & Suche' : 'Inhalt, Markierungen & Suche'}">☰ Inhalt</button>
                </div>
                <div class="reader-title-bar">
                    <span class="reader-book-title">${esc(book.title)}</span>
                    <span class="reader-chapter-name" id="r-chapter-label"></span>
                </div>
                <div class="reader-chrome-actions">
                    <button class="reader-icon-btn" id="r-search-btn" title="Im Buch suchen">⌕</button>
                    <button class="reader-icon-btn" id="r-settings-btn" title="Typografie & Ansicht">Aa</button>
                    <button class="reader-icon-btn" id="r-zen-btn" title="Zen- / Vollbildmodus (Z)">⛶</button>
                </div>
            </header>

            <div class="reader-stage" id="r-stage">
                <div class="reader-gutter"></div>
                <div class="reader-tap-zone reader-tap-prev" id="r-prev" title="Vorherige Seite">‹</div>
                <div class="reader-viewport" id="r-viewport">
                    <div class="reader-columns" id="r-columns">
                        <article class="book-content" id="r-content" lang="${esc(book.language || 'de')}"></article>
                        <div class="scroll-chapter-nav" id="r-scroll-nav" style="display:none">
                            <button class="btn btn-sm" id="r-scroll-prev">← Vorheriges Kapitel</button>
                            <button class="btn btn-primary btn-sm" id="r-scroll-next">Nächstes Kapitel →</button>
                        </div>
                    </div>
                </div>
                <div class="reader-flip-layer" id="r-flip-layer" aria-hidden="true"></div>
                <div class="reader-tap-zone reader-tap-next" id="r-next" title="Nächste Seite">›</div>
            </div>

            <footer class="reader-chrome-bottom" id="r-chrome-bottom">
                <span id="r-page-info">Seite 1 / 1</span>
                <span id="r-book-pct">0 %</span>
            </footer>

            <div id="r-settings-slot"></div>
            <div id="r-drawer-slot"></div>
            <div id="r-hl-pop-slot"></div>
            <div id="r-hl-tip-slot"></div>
        </div>
    `;

    const shell = document.getElementById('reader-shell');
    const viewport = document.getElementById('r-viewport');
    const columnsEl = document.getElementById('r-columns');
    const contentEl = document.getElementById('r-content');
    const scrollNavEl = document.getElementById('r-scroll-nav');
    const flipLayer = document.getElementById('r-flip-layer');

    function syncAndroidReaderTheme(theme) {
        const map = {
            paper: ['#F5F1E8', false],
            warm: ['#EFE6D5', false],
            night: ['#171614', true],
        };
        const [color, isDark] = map[theme] || map.paper;
        try { window.BooklyAndroid?.setSystemBars?.(color, isDark); } catch { /* silent */ }
    }

    function applyTypography() {
        shell.setAttribute('data-reader-theme', prefs.reader_theme);
        syncAndroidReaderTheme(prefs.reader_theme);
        shell.setAttribute('data-reader-ink', prefs.ink_color || 'ink');
        shell.setAttribute('data-paper-grain', prefs.paper_grain ? '1' : '0');
        shell.classList.toggle('mode-scroll', prefs.reading_mode === 'scroll');

        const marginMap = { narrow: '28px', balanced: '56px', wide: '96px' };
        shell.style.setProperty('--r-font', FONT_MAP[prefs.font_family] || FONT_MAP.literata);
        shell.style.setProperty('--r-size', `${prefs.font_size}px`);
        shell.style.setProperty('--r-lh', String(prefs.line_height));
        shell.style.setProperty('--r-margin-x', window.innerWidth < 720 ? '20px' : (marginMap[prefs.margin_size] || '56px'));
        shell.style.setProperty('--r-align', prefs.text_align === 'left' ? 'left' : 'justify');
        shell.style.setProperty('--r-indent', prefs.first_line_indent ? '1.4em' : '0');
        shell.style.setProperty('--r-p-gap', prefs.first_line_indent ? '0.18em' : '0.85em');

        scrollNavEl.style.display = prefs.reading_mode === 'scroll' ? 'flex' : 'none';
        layoutPagination();
    }

    function layoutPagination(keepOffset = null) {
        if (prefs.reading_mode === 'scroll') {
            shell.classList.remove('is-spread');
            columnsEl.style.columnWidth = '';
            columnsEl.style.columnGap = '';
            columnsEl.style.transform = '';
            updateFooterInfo();
            return;
        }

        const vpRect = viewport.getBoundingClientRect();
        const style = getComputedStyle(viewport);
        const padL = parseFloat(style.paddingLeft) || 0;
        const padR = parseFloat(style.paddingRight) || 0;
        const padT = parseFloat(style.paddingTop) || 0;
        const padB = parseFloat(style.paddingBottom) || 0;

        const innerW = Math.max(240, vpRect.width - padL - padR);
        const innerH = Math.max(200, vpRect.height - padT - padB);
        const isSpread = (prefs.spread_mode !== 'single') && (vpRect.width >= 1080);

        shell.classList.toggle('is-spread', isSpread);
        const gap = isSpread ? 72 : 48;
        const colW = isSpread ? Math.floor((innerW - gap) / 2) : innerW;

        columnsEl.style.height = `${innerH}px`;
        columnsEl.style.columnWidth = `${colW}px`;
        columnsEl.style.columnGap = `${gap}px`;
        columnsEl.style.columnFill = 'auto';

        // Gesamtbreite der erzeugten Spalten messen
        columnsEl.style.transform = 'translateX(0px)';
        const scrollW = columnsEl.scrollWidth;
        pageStepPx = isSpread ? (colW * 2 + gap * 2) : (colW + gap);
        totalPages = Math.max(1, Math.ceil((scrollW + gap - 4) / pageStepPx));

        if (keepOffset !== null && keepOffset > 0) {
            jumpToCharOffsetInCurrentChapter(keepOffset);
        } else {
            currentPage = Math.min(currentPage, totalPages - 1);
            columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
        }
        updateFooterInfo();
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
            currentPage = Math.max(0, Math.min(totalPages - 1, Math.floor(relX / pageStepPx)));
            columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
        }
    }

    function estimateCurrentCharOffset() {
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

    function updateFooterInfo() {
        const ch = chapters[currentChapter];
        document.getElementById('r-chapter-label').textContent = ch ? ch.title : '';
        const pct = Math.round(computeBookProgress() * 100);
        document.getElementById('r-book-pct').textContent = `${pct} %`;
        document.getElementById('r-page-info').textContent = prefs.reading_mode === 'scroll'
            ? `Kapitel ${currentChapter + 1} von ${chapters.length}`
            : `Seite ${currentPage + 1} / ${totalPages} · Kap. ${currentChapter + 1}/${chapters.length}`;
    }

    function scheduleProgressSave() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveProgressNow, 900);
    }

    async function saveProgressNow() {
        const payload = {
            chapter_index: currentChapter,
            char_offset: estimateCurrentCharOffset(),
            progress: computeBookProgress(),
        };
        if (isShared) {
            try { localStorage.setItem(shareProgressKey, JSON.stringify(payload)); } catch { /* silent */ }
            return;
        }
        try {
            await api(`/api/books/${bookId}/progress`, { method: 'PUT', body: payload });
        } catch { /* silent */ }
    }

    async function loadChapter(idx, targetOffset = 0, goToEnd = false) {
        if (idx < 0 || idx >= chapters.length) return;
        currentChapter = idx;
        closeHighlightPopover();

        try {
            const res = await api(`${apiPrefix}/chapters/${idx}`);
            contentEl.innerHTML = res.html;
        } catch (err) {
            toast(err.message);
            return;
        }

        // Interne EPUB-Kapitel-Links verdrahten
        contentEl.querySelectorAll('a[data-chapter-href]').forEach(a => {
            a.addEventListener('click', (e) => {
                e.preventDefault();
                const ref = a.getAttribute('data-chapter-href') || '';
                const [chIdxStr] = ref.split('#');
                const targetIdx = parseInt(chIdxStr, 10);
                if (!Number.isNaN(targetIdx)) loadChapter(targetIdx, 0);
            });
        });

        // Markierungen dieses Kapitels anwenden
        applyHighlightsToDom(contentEl, highlights.filter(h => h.chapter_index === currentChapter));

        currentPage = 0;
        viewport.scrollTop = 0;
        applyTypography();

        if (goToEnd && prefs.reading_mode === 'paged') {
            currentPage = Math.max(0, totalPages - 1);
            columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
        } else if (targetOffset > 0) {
            layoutPagination(targetOffset);
        }

        updateFooterInfo();
        scheduleProgressSave();
        if (drawerOpen) renderDrawer();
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

        if (anim === 'fade') {
            const oldSnap = viewport.cloneNode(true);
            oldSnap.removeAttribute('id');
            oldSnap.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
            const sheet = document.createElement('div');
            sheet.className = 'flip-fade-sheet';
            sheet.appendChild(oldSnap);
            flipLayer.appendChild(sheet);

            await applyNewStateFn();
            requestAnimationFrame(() => sheet.classList.add('is-turning'));
            const timer = setTimeout(() => { flipLayer.innerHTML = ''; flipCancel = null; }, 240);
            flipCancel = () => { clearTimeout(timer); flipLayer.innerHTML = ''; };
            return;
        }

        // Echte 3D-Buchseiten-Blätteranimation
        if (isSpread) {
            const frontSnap = cloneViewportSnapshot(direction === 'next');
            await applyNewStateFn();
            const backSnap = cloneViewportSnapshot(direction === 'prev');

            const shadow = document.createElement('div');
            shadow.className = `flip-under-shadow ${direction === 'next' ? 'right' : 'left'}`;
            shadow.style.opacity = '1';

            const sheet = document.createElement('div');
            sheet.className = `flip-sheet ${direction === 'next' ? 'spread-next' : 'spread-prev'}`;

            const front = document.createElement('div');
            front.className = 'flip-face flip-face-front';
            front.appendChild(frontSnap);

            const back = document.createElement('div');
            back.className = 'flip-face flip-face-back';
            back.appendChild(backSnap);

            sheet.appendChild(front);
            sheet.appendChild(back);
            flipLayer.appendChild(shadow);
            flipLayer.appendChild(sheet);

            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    sheet.classList.add('is-turning');
                    shadow.style.opacity = '0';
                });
            });

            const timer = setTimeout(() => { flipLayer.innerHTML = ''; flipCancel = null; }, 460);
            flipCancel = () => { clearTimeout(timer); flipLayer.innerHTML = ''; };
        } else {
            const oldSnap = cloneViewportSnapshot(false);
            oldSnap.style.width = '100%';
            await applyNewStateFn();
            const newSnap = cloneViewportSnapshot(false);
            newSnap.style.width = '100%';

            const shadow = document.createElement('div');
            shadow.className = 'flip-under-shadow full';
            shadow.style.opacity = '1';

            const sheet = document.createElement('div');
            sheet.className = `flip-sheet ${direction === 'next' ? 'single-next' : 'single-prev'}`;

            const face = document.createElement('div');
            face.className = 'flip-face flip-face-front';
            face.appendChild(direction === 'next' ? oldSnap : newSnap);

            sheet.appendChild(face);
            flipLayer.appendChild(shadow);
            flipLayer.appendChild(sheet);

            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    sheet.classList.add('is-turning');
                    shadow.style.opacity = '0';
                });
            });

            const timer = setTimeout(() => { flipLayer.innerHTML = ''; flipCancel = null; }, 380);
            flipCancel = () => { clearTimeout(timer); flipLayer.innerHTML = ''; };
        }
    }

    function nextPage() {
        if (prefs.reading_mode === 'scroll') return;
        if (currentPage + 1 < totalPages) {
            runPageTurn('next', () => {
                currentPage++;
                columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
                updateFooterInfo();
                scheduleProgressSave();
            });
        } else if (currentChapter + 1 < chapters.length) {
            runPageTurn('next', () => loadChapter(currentChapter + 1, 0, false));
        }
    }

    function prevPage() {
        if (prefs.reading_mode === 'scroll') return;
        if (currentPage > 0) {
            runPageTurn('prev', () => {
                currentPage--;
                columnsEl.style.transform = `translateX(${-currentPage * pageStepPx}px)`;
                updateFooterInfo();
                scheduleProgressSave();
            });
        } else if (currentChapter > 0) {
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
            flashZenPill();
            if (syncFullscreen && document.documentElement.requestFullscreen && !document.fullscreenElement) {
                document.documentElement.requestFullscreen().catch(() => {});
            }
        } else if (syncFullscreen && document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
        }
        setTimeout(() => layoutPagination(estimateCurrentCharOffset()), 260);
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

    /* ---------- Typografie-Einstellungen Popover ---------- */
    function renderSettingsPopover() {
        const slot = document.getElementById('r-settings-slot');
        if (!settingsOpen) { slot.innerHTML = ''; return; }
        slot.innerHTML = `
            <div class="reader-popover" id="r-settings-pop">
                <div class="pop-section">
                    <div class="pop-label">Papier & Licht</div>
                    <div class="seg-group">
                        <button class="seg-btn ${prefs.reader_theme === 'paper' ? 'active' : ''}" data-set="reader_theme:paper">Naturpapier</button>
                        <button class="seg-btn ${prefs.reader_theme === 'warm' ? 'active' : ''}" data-set="reader_theme:warm">Abendlicht</button>
                        <button class="seg-btn ${prefs.reader_theme === 'night' ? 'active' : ''}" data-set="reader_theme:night">Nacht</button>
                    </div>
                </div>
                <div class="pop-section">
                    <div class="pop-label">Schriftfarbe (Tinte)</div>
                    <div class="ink-row">
                        ${INK_OPTIONS.map(opt => `
                            <button class="ink-btn ${(prefs.ink_color || 'ink') === opt.key ? 'active' : ''}" data-set="ink_color:${opt.key}" type="button" title="${opt.label}">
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
                    <div class="pop-label">Ränder & Satz</div>
                    <div class="seg-group" style="margin-bottom:6px">
                        <button class="seg-btn ${prefs.margin_size === 'narrow' ? 'active' : ''}" data-set="margin_size:narrow">Schmal</button>
                        <button class="seg-btn ${prefs.margin_size === 'balanced' ? 'active' : ''}" data-set="margin_size:balanced">Mittel</button>
                        <button class="seg-btn ${prefs.margin_size === 'wide' ? 'active' : ''}" data-set="margin_size:wide">Breit</button>
                    </div>
                    <div class="seg-group">
                        <button class="seg-btn ${prefs.text_align === 'justify' ? 'active' : ''}" data-set="text_align:justify">Blocksatz</button>
                        <button class="seg-btn ${prefs.text_align === 'left' ? 'active' : ''}" data-set="text_align:left">Flattersatz</button>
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
                <div class="pop-section" style="display:flex;flex-direction:column;gap:6px">
                    <label class="checkbox-row" style="font-size:13px">
                        <input type="checkbox" id="p-indent" ${prefs.first_line_indent ? 'checked' : ''}> Erstzeileneinzug (Buchsatz)
                    </label>
                    <label class="checkbox-row" style="font-size:13px">
                        <input type="checkbox" id="p-grain" ${prefs.paper_grain ? 'checked' : ''}> Subtile Papiertextur
                    </label>
                </div>
            </div>
        `;

        slot.querySelectorAll('[data-set]').forEach(btn => btn.addEventListener('click', () => {
            const [k, v] = btn.dataset.set.split(':');
            prefs[k] = v;
            applyTypography();
            renderSettingsPopover();
            savePrefs();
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
        slot.querySelector('#p-indent').addEventListener('change', (e) => {
            prefs.first_line_indent = e.target.checked;
            applyTypography();
            savePrefs();
        });
        slot.querySelector('#p-grain').addEventListener('change', (e) => {
            prefs.paper_grain = e.target.checked;
            applyTypography();
            savePrefs();
        });
    }

    /* ---------- Seitenleiste: TOC, Markierungen & Volltextsuche ---------- */
    function renderDrawer() {
        const slot = document.getElementById('r-drawer-slot');
        if (!drawerOpen) { slot.innerHTML = ''; return; }

        let bodyHtml = '';
        if (drawerTab === 'toc') {
            bodyHtml = chapters.map(ch => `
                <button class="toc-item ${ch.index === currentChapter ? 'active' : ''}" data-go-ch="${ch.index}">
                    ${esc(ch.title)}
                </button>
            `).join('');
        } else if (drawerTab === 'highlights') {
            bodyHtml = `
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                    <span style="font-size:12px;color:var(--ink-muted)">${highlights.length} Markierungen</span>
                    ${highlights.length > 0 ? `<a class="btn btn-sm" href="${apiUrl(`/api/books/${bookId}/highlights/export`)}" target="_blank">Als Markdown (.md)</a>` : ''}
                </div>
                ${highlights.length === 0 ? '<p style="font-size:14px;color:var(--ink-muted)">Markiere beliebigen Text im Buch, um Zitate und Notizen festzuhalten.</p>' : highlights.map(hl => `
                    <div class="hl-card" data-jump-hl="${hl.id}">
                        <div class="hl-card-quote" data-color="${esc(hl.color)}">${esc(hl.quote_exact)}</div>
                        ${hl.note ? `<div class="hl-card-note">${esc(hl.note)}</div>` : ''}
                        <div class="hl-card-foot">
                            <span>${esc(chapters[hl.chapter_index]?.title || ('Kapitel ' + (hl.chapter_index + 1)))}</span>
                            <button class="btn btn-ghost btn-sm" data-del-hl="${hl.id}" style="padding:2px 6px">Löschen</button>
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
            <aside class="reader-drawer">
                <div class="drawer-header">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
                        <strong style="font-family:var(--font-serif);font-size:16px">${esc(book.title)}</strong>
                        <button class="btn btn-ghost btn-sm" id="r-drawer-x">✕</button>
                    </div>
                    <div class="modal-tabs" style="margin-bottom:0">
                        <button class="modal-tab ${drawerTab === 'toc' ? 'active' : ''}" data-dtab="toc">Inhalt</button>
                        ${!isShared ? `<button class="modal-tab ${drawerTab === 'highlights' ? 'active' : ''}" data-dtab="highlights">Notizen (${highlights.length})</button>` : ''}
                        <button class="modal-tab ${drawerTab === 'search' ? 'active' : ''}" data-dtab="search">Suche</button>
                    </div>
                </div>
                <div class="drawer-body">${bodyHtml}</div>
            </aside>
        `;

        slot.querySelector('#r-drawer-close').onclick = () => { drawerOpen = false; renderDrawer(); };
        slot.querySelector('#r-drawer-x').onclick = () => { drawerOpen = false; renderDrawer(); };
        slot.querySelectorAll('[data-dtab]').forEach(t => t.addEventListener('click', () => {
            drawerTab = t.dataset.dtab;
            renderDrawer();
            if (drawerTab === 'search') slot.querySelector('#r-search-inp')?.focus();
        }));

        slot.querySelectorAll('[data-go-ch]').forEach(btn => btn.addEventListener('click', () => {
            drawerOpen = false;
            renderDrawer();
            loadChapter(parseInt(btn.dataset.goCh, 10), 0);
        }));

        slot.querySelectorAll('[data-jump-hl]').forEach(card => card.addEventListener('click', async (e) => {
            if (e.target.closest('[data-del-hl]')) return;
            const hl = highlights.find(h => h.id === parseInt(card.dataset.jumpHl, 10));
            if (!hl) return;
            drawerOpen = false;
            renderDrawer();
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
            applyHighlightsToDom(contentEl, highlights.filter(h => h.chapter_index === currentChapter));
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
                    drawerOpen = false;
                    renderDrawer();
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

    function closeHighlightPopover() {
        const slot = document.getElementById('r-hl-pop-slot');
        if (slot) slot.innerHTML = '';
    }

    function openHighlightPopover(anchor, rect, existingHl = null) {
        hideNoteTooltip();
        const slot = document.getElementById('r-hl-pop-slot');
        const left = Math.max(12, Math.min(window.innerWidth - 290, rect.left + rect.width / 2 - 140));
        const top = Math.max(60, rect.top - 118);
        let pickedColor = existingHl?.color || 'sand';

        slot.innerHTML = `
            <div class="hl-popover" style="left:${left}px;top:${top}px">
                <div class="hl-colors-row">
                    ${['sand', 'sage', 'rose', 'mist'].map(c => `
                        <button class="hl-dot ${pickedColor === c ? 'active' : ''}" data-color="${c}" data-pick-color="${c}" type="button" title="${c}"></button>
                    `).join('')}
                    <button class="btn btn-ghost btn-sm" id="hl-copy-btn" type="button" style="margin-left:auto;padding:3px 7px">Kopieren</button>
                    ${existingHl ? `<button class="btn btn-danger btn-sm" id="hl-del-btn" type="button" style="padding:3px 7px" title="Markierung löschen">✕</button>` : ''}
                </div>
                <div class="hl-note-row">
                    <input class="input" id="hl-note-inp" placeholder="Kurze Notiz (optional)…" value="${esc(existingHl?.note || '')}" style="padding:6px 9px;font-size:13px">
                    <button class="btn btn-primary btn-sm" id="hl-save-btn" type="button" style="padding:6px 10px">Speichern</button>
                </div>
            </div>
        `;

        const noteInp = slot.querySelector('#hl-note-inp');
        const saveHighlight = async (colorToSave) => {
            const note = noteInp.value.trim();
            if (existingHl) {
                await api(`/api/highlights/${existingHl.id}`, { method: 'PUT', body: { color: colorToSave, note } });
                existingHl.color = colorToSave;
                existingHl.note = note;
            } else {
                const res = await api(`/api/books/${bookId}/highlights`, {
                    method: 'POST',
                    body: { chapter_index: currentChapter, ...anchor, color: colorToSave, note },
                });
                highlights.push(res.highlight);
                window.getSelection()?.removeAllRanges();
            }
            applyHighlightsToDom(contentEl, highlights.filter(h => h.chapter_index === currentChapter));
            closeHighlightPopover();
            toast(existingHl ? 'Markierung aktualisiert.' : 'Markierung gespeichert.');
        };

        slot.querySelector('#hl-copy-btn').onclick = () => {
            navigator.clipboard.writeText(existingHl ? existingHl.quote_exact : anchor.quote_exact);
            toast('Zitat kopiert.');
            closeHighlightPopover();
        };

        if (existingHl) {
            slot.querySelector('#hl-del-btn').onclick = async () => {
                await api(`/api/highlights/${existingHl.id}`, { method: 'DELETE' });
                highlights = highlights.filter(h => h.id !== existingHl.id);
                applyHighlightsToDom(contentEl, highlights.filter(h => h.chapter_index === currentChapter));
                closeHighlightPopover();
                toast('Markierung entfernt.');
            };
        }

        slot.querySelector('#hl-save-btn').onclick = () => saveHighlight(pickedColor);
        noteInp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                saveHighlight(pickedColor);
            }
        });

        slot.querySelectorAll('[data-pick-color]').forEach(btn => btn.addEventListener('click', () => {
            pickedColor = btn.dataset.pickColor;
            slot.querySelectorAll('[data-pick-color]').forEach(b => b.classList.toggle('active', b.dataset.pickColor === pickedColor));
            // Bei leerem, unfokussiertem Notizfeld direkt 1-Klick-Speichern; sonst Farbe nur vorwählen
            if (!noteInp.value.trim() && document.activeElement !== noteInp && !existingHl) {
                saveHighlight(pickedColor);
            }
        }));
    }

    contentEl.addEventListener('mouseover', (e) => {
        const mark = e.target.closest('mark.bookly-hl[data-has-note="1"]');
        if (!mark) return;
        const id = parseInt(mark.getAttribute('data-hl-id'), 10);
        const hl = highlights.find(h => h.id === id);
        if (hl && hl.note) {
            showNoteTooltip(hl, mark.getBoundingClientRect());
        }
    });
    contentEl.addEventListener('mouseout', (e) => {
        const mark = e.target.closest('mark.bookly-hl[data-has-note="1"]');
        if (!mark) return;
        const related = e.relatedTarget?.closest?.('mark.bookly-hl[data-has-note="1"]');
        if (!related || related.getAttribute('data-hl-id') !== mark.getAttribute('data-hl-id')) {
            hideNoteTooltip();
        }
    });

    contentEl.addEventListener('mouseup', () => {
        if (isShared) return;
        setTimeout(() => {
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed) return;
            const anchor = selectionToAnchor(contentEl, sel);
            if (!anchor) return;
            const rect = sel.getRangeAt(0).getBoundingClientRect();
            openHighlightPopover(anchor, rect, null);
        }, 20);
    });

    contentEl.addEventListener('click', (e) => {
        const mark = e.target.closest('mark.bookly-hl');
        if (mark) {
            e.stopPropagation();
            const id = parseInt(mark.getAttribute('data-hl-id'), 10);
            const hl = highlights.find(h => h.id === id);
            if (hl) openHighlightPopover(null, mark.getBoundingClientRect(), hl);
            return;
        }
        closeHighlightPopover();
        // Sanfter Klick/Tap in die Buchmitte schaltet im Zen-Modus das Peek-HUD um (Smartphone/Tablet & Desktop)
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        if (!e.target.closest('a')) {
            if (settingsOpen) { settingsOpen = false; renderSettingsPopover(); return; }
            if (zenMode) {
                setZenPeek(!zenPeek);
            }
        }
    });

    /* ---------- Events ---------- */
    document.getElementById('r-back').onclick = () => { saveProgressNow(); navigate('#/'); };
    document.getElementById('r-prev').onclick = prevPage;
    document.getElementById('r-next').onclick = nextPage;
    document.getElementById('r-scroll-prev').onclick = () => loadChapter(currentChapter - 1, 0);
    document.getElementById('r-scroll-next').onclick = () => loadChapter(currentChapter + 1, 0);
    document.getElementById('r-zen-btn').onclick = toggleZen;
    document.getElementById('r-zen-exit-pill').onclick = () => setZenState(false, true);
    document.getElementById('r-settings-btn').onclick = () => { settingsOpen = !settingsOpen; renderSettingsPopover(); };
    document.getElementById('r-drawer-btn').onclick = () => { drawerOpen = true; drawerTab = 'toc'; renderDrawer(); };
    document.getElementById('r-search-btn').onclick = () => { drawerOpen = true; drawerTab = 'search'; renderDrawer(); };

    // Vollbild-/Zen-Modus: Oberer Rand-Hover, Mausbewegungs-Pill & Fullscreen-Sync
    const zenSensor = document.getElementById('r-zen-sensor');
    const chromeTop = document.getElementById('r-chrome-top');
    zenSensor.addEventListener('mouseenter', () => { if (zenMode) setZenPeek(true); });
    zenSensor.addEventListener('click', () => { if (zenMode) setZenPeek(true); });
    chromeTop.addEventListener('mouseleave', () => {
        if (zenMode && !settingsOpen && !drawerOpen) setZenPeek(false);
    });
    const onMouseMove = () => {
        if (zenMode) flashZenPill();
    };
    shell.addEventListener('mousemove', onMouseMove, { passive: true });

    const onFullscreenChange = () => {
        if (!document.fullscreenElement && zenMode) {
            setZenState(false, false);
        }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);

    const onKeyDown = (e) => {
        if (e.target.closest('input, textarea')) return;
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); nextPage(); }
        else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prevPage(); }
        else if (e.key === 'z' || e.key === 'Z' || e.key === 'f' || e.key === 'F') { toggleZen(); }
        else if (e.key === 'Escape' && zenMode) { toggleZen(); }
    };
    window.addEventListener('keydown', onKeyDown);

    // Touch-Swipe zum Blättern
    let touchStartX = 0;
    const onTouchStart = (e) => { touchStartX = e.changedTouches[0].clientX; };
    const onTouchEnd = (e) => {
        const dx = e.changedTouches[0].clientX - touchStartX;
        if (Math.abs(dx) > 55) {
            if (dx < 0) nextPage(); else prevPage();
        }
    };
    viewport.addEventListener('touchstart', onTouchStart, { passive: true });
    viewport.addEventListener('touchend', onTouchEnd, { passive: true });

    const onScroll = () => {
        if (prefs.reading_mode === 'scroll') {
            updateFooterInfo();
            scheduleProgressSave();
        }
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });

    const onResize = () => layoutPagination(estimateCurrentCharOffset());
    window.addEventListener('resize', onResize);

    activeCleanup = () => {
        clearTimeout(saveTimer);
        clearTimeout(zenPillTimer);
        cancelFlipAnimation();
        document.title = prevTitle;
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('resize', onResize);
        document.removeEventListener('fullscreenchange', onFullscreenChange);
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        try {
            window.BooklyAndroid?.setImmersive?.(false);
            const isDarkUi = document.documentElement.getAttribute('data-ui-theme') === 'dark';
            window.BooklyAndroid?.setSystemBars?.(isDarkUi ? '#171614' : '#F5F1E8', isDarkUi);
        } catch { /* silent */ }
    };

    await loadChapter(currentChapter, pendingTargetOffset);
}

function renderPdfReader(container, book, prefs, { isShared = false, apiPrefix = `/api/books/${book.id}`, shareProgressKey = null, prevTitle = state.siteName } = {}) {
    let page = book.state.pdf_page || 1;
    const pdfUrl = apiUrl(`${apiPrefix}/file`);
    const isAndroidApp = Boolean(window.BooklyAndroid?.openPdf);
    const absolutePdfUrl = new URL(pdfUrl, window.location.origin).href;
    container.innerHTML = `
        <div class="reader-shell" data-reader-theme="${esc(prefs.reader_theme)}">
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
    activeCleanup = () => {
        document.title = prevTitle;
    };
}
