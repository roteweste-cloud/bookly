import { api, apiUrl, closeModal, esc, openModal, state, toast } from './api.js';
import { renderLibrary } from './library.js';
import { renderAdmin } from './admin.js';
import { renderReader, destroyReader } from './reader.js';
import { renderCommonplaceBook, renderReadingJournal } from './commonplace.js';
import { renderStyleProfile } from './style-profile.js';
import { flushOfflineSyncQueue } from './offline.js';
import { applyUiMode, getUiMode, nextUiMode, setUiMode, UI_MODE_META } from './theme.js';
import { openKindleDevicesModal } from './kindle.js';

const appEl = document.getElementById('app');

export function navigate(route) {
    window.location.hash = route;
}

function splitBrandName(siteName) {
    const raw = String(siteName || 'Bookly – Privates Lesezimmer').trim();
    const parts = raw.split(/\s*[–—-]\s*/);
    if (parts.length >= 2) {
        return { main: parts[0].trim(), sub: parts.slice(1).join(' – ').trim() };
    }
    return { main: raw, sub: 'Privates Lesezimmer' };
}

export function renderBrandEmblem(sizeClass = '') {
    return `<span class="brand-emblem ${sizeClass}"><img src="${apiUrl('/assets/icons/bookly-icon.svg')}" alt="Bookly"></span>`;
}

export function renderTopbar({ active = 'library', searchValue = '', onSearch = null, onAddBook = null } = {}) {
    const u = state.user;
    const uiMode = UI_MODE_META[getUiMode()];
    const brand = splitBrandName(state.siteName);
    const appVersion = window.BooklyAndroid ? (window.BooklyAndroid.getAppVersion?.() || '') : '';
    return `
        <header class="topbar">
            <div class="topbar-accent-line"></div>
            <div class="topbar-inner">
                <a class="brand-link" href="#/">
                    ${renderBrandEmblem()}
                    <span class="brand-wordmark">
                        <span class="brand-name">${esc(brand.main)}</span>
                        <span class="brand-tagline">${esc(brand.sub)}</span>
                    </span>
                </a>
                ${onSearch ? `
                    <div class="topbar-search">
                        <span class="topbar-search-icon" aria-hidden="true">⌕</span>
                        <input type="search" id="lib-search-input" class="input" placeholder="Titel, Autor, Reihe oder Tag suchen…" value="${esc(searchValue)}">
                    </div>
                ` : '<div style="flex:1"></div>'}
                <div class="topbar-actions">
                    ${onSearch ? `
                        <button class="btn btn-ghost btn-icon topbar-mobile-only" id="btn-mobile-search" title="Suchen" aria-label="Suchen">⌕</button>
                    ` : ''}
                    ${onAddBook && (u.can_upload || u.role === 'admin') ? `
                        <button class="btn btn-primary btn-sm" id="btn-add-book">
                            <span class="btn-label-full">+ Buch hinzufügen</span>
                            <span class="btn-label-short">+ Buch</span>
                        </button>
                    ` : ''}
                    ${u.role !== 'admin' && !u.can_upload ? `
                        <button class="btn btn-ghost btn-sm topbar-desktop-only" id="btn-request-upload" ${u.upload_requested_at ? 'disabled title="Deine Anfrage wartet auf Freischaltung"' : 'title="Upload-Berechtigung beim Administrator anfragen"'}>
                            ${u.upload_requested_at ? 'Upload angefragt' : 'Upload anfragen'}
                        </button>
                    ` : ''}
                    <button class="btn btn-ghost btn-sm topbar-desktop-only ${active === 'notes' ? 'active' : ''}" id="btn-nav-notes" title="Alle Zitate & Gedanken">
                        Notizbuch
                    </button>
                    <button class="btn btn-ghost btn-sm topbar-desktop-only ${active === 'journal' ? 'active' : ''}" id="btn-nav-journal" title="Lese-Tagebuch & Rhythmus">
                        Tagebuch
                    </button>
                    <button class="btn btn-ghost btn-sm topbar-desktop-only ${active === 'style' ? 'active' : ''}" id="btn-nav-style" title="Mein Stil, Empfehlungen & Geschmacksprofil">
                        Mein Stil
                    </button>
                    ${u.role === 'admin' ? `
                        <button class="btn btn-ghost btn-sm topbar-desktop-only ${active === 'admin' ? 'active' : ''}" id="btn-nav-admin">
                            ${active === 'admin' ? '← Bibliothek' : `Verwaltung${state.pendingApprovalsCount > 0 ? ` (${state.pendingApprovalsCount})` : ''}`}
                        </button>
                    ` : ''}
                    ${window.BooklyAndroid ? `
                        <button class="btn btn-ghost btn-sm topbar-desktop-only" id="btn-app-update" title="Nach App-Update suchen">
                            v${esc(appVersion)}
                        </button>
                    ` : ''}
                    <button class="btn btn-ghost btn-sm topbar-desktop-only" id="btn-nav-kindle" title="Kindle-Adressen verwalten">
                        Kindle
                    </button>
                    <button class="btn btn-ghost btn-icon" id="btn-toggle-theme" title="Design: ${uiMode.label}" aria-label="Design: ${uiMode.label}">
                        ${uiMode.icon}
                    </button>
                    <button class="btn btn-ghost btn-sm topbar-desktop-only" id="btn-logout" title="Abmelden (${esc(u.display_name)})">
                        Abmelden
                    </button>
                    <div class="topbar-more-wrap topbar-mobile-only">
                        <button class="btn btn-ghost btn-icon" id="btn-topbar-more" title="Mehr" aria-label="Menü öffnen">⋮</button>
                        <div class="topbar-more-menu" id="topbar-more-menu" hidden>
                            <button class="topbar-more-item" id="btn-nav-notes-m" type="button">Notizbuch (Zitate)</button>
                            <button class="topbar-more-item" id="btn-nav-journal-m" type="button">Lese-Tagebuch</button>
                            <button class="topbar-more-item" id="btn-nav-style-m" type="button">Mein Stil & Empfehlungen</button>
                            ${u.role !== 'admin' && !u.can_upload ? `
                                <button class="topbar-more-item" id="btn-request-upload-m" type="button" ${u.upload_requested_at ? 'disabled' : ''}>
                                    ${u.upload_requested_at ? 'Upload angefragt' : 'Upload-Recht anfragen'}
                                </button>
                            ` : ''}
                            ${u.role === 'admin' ? `
                                <button class="topbar-more-item" id="btn-nav-admin-m" type="button">
                                    ${active === 'admin' ? '← Bibliothek' : `Verwaltung${state.pendingApprovalsCount > 0 ? ` (${state.pendingApprovalsCount})` : ''}`}
                                </button>
                            ` : ''}
                            ${window.BooklyAndroid ? `
                                <button class="topbar-more-item" id="btn-app-update-m" type="button">
                                    App-Update prüfen (v${esc(appVersion)})
                                </button>
                            ` : ''}
                            <button class="topbar-more-item" id="btn-nav-kindle-m" type="button">Kindle-Geräte</button>
                            <button class="topbar-more-item topbar-more-danger" id="btn-logout-m" type="button">
                                Abmelden (${esc(u.display_name)})
                            </button>
                        </div>
                    </div>
                </div>
            </div>
            ${onSearch ? `
                <div class="topbar-mobile-search" id="topbar-mobile-search" ${searchValue ? '' : 'hidden'}>
                    <span class="topbar-search-icon" aria-hidden="true">⌕</span>
                    <input type="search" id="lib-search-input-m" class="input" placeholder="Titel, Autor, Reihe oder Tag suchen…" value="${esc(searchValue)}">
                    <button class="btn btn-ghost btn-sm" id="btn-mobile-search-close" type="button" aria-label="Suche schließen">✕</button>
                </div>
            ` : ''}
        </header>
    `;
}

export function bindTopbarEvents({ active = 'library', onSearch = null, onAddBook = null } = {}) {
    const doUpdate = () => {
        try { window.BooklyAndroid?.checkForUpdates?.(); } catch { /* silent */ }
    };
    const doAdmin = () => navigate(active === 'admin' ? '#/' : '#/admin');
    const doNotes = () => navigate(active === 'notes' ? '#/' : '#/notes');
    const doJournal = () => navigate(active === 'journal' ? '#/' : '#/journal');
    const doStyle = () => navigate(active === 'style' ? '#/' : '#/style');
    const doLogout = async () => {
        await api('/api/auth/logout', { method: 'POST' });
        state.user = null;
        state.books = [];
        toast('Abgemeldet.');
        route();
    };

    document.getElementById('btn-app-update')?.addEventListener('click', doUpdate);
    document.getElementById('btn-app-update-m')?.addEventListener('click', doUpdate);
    document.getElementById('btn-toggle-theme')?.addEventListener('click', (e) => {
        const btn = e.currentTarget;
        setUiMode(nextUiMode());
        const meta = UI_MODE_META[getUiMode()];
        btn.textContent = meta.icon;
        btn.title = `Design: ${meta.label}`;
        btn.setAttribute('aria-label', btn.title);
        toast(btn.title);
    });
    document.getElementById('btn-nav-notes')?.addEventListener('click', doNotes);
    document.getElementById('btn-nav-notes-m')?.addEventListener('click', doNotes);
    document.getElementById('btn-nav-journal')?.addEventListener('click', doJournal);
    document.getElementById('btn-nav-journal-m')?.addEventListener('click', doJournal);
    document.getElementById('btn-nav-style')?.addEventListener('click', doStyle);
    document.getElementById('btn-nav-style-m')?.addEventListener('click', doStyle);
    document.getElementById('btn-nav-admin')?.addEventListener('click', doAdmin);
    document.getElementById('btn-nav-admin-m')?.addEventListener('click', doAdmin);
    document.getElementById('btn-nav-kindle')?.addEventListener('click', () => openKindleDevicesModal());
    document.getElementById('btn-nav-kindle-m')?.addEventListener('click', () => openKindleDevicesModal());
    const openUploadRequestModal = () => {
        if (!state.user || state.user.can_upload || state.user.role === 'admin') return;
        openModal(`
            <div class="modal-header">
                <h2 class="modal-title">Upload-Berechtigung anfragen</h2>
                <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
            </div>
            <p style="font-size:14px;color:var(--ink-muted);margin-top:0">
                Dein Konto hat derzeit reine Leserechte. Du kannst beim Administrator anfragen, eigene Bücher hochzuladen.
            </p>
            <form id="upload-req-form">
                <div class="field">
                    <label>Kurze Nachricht an den Administrator (optional)</label>
                    <textarea class="textarea" name="note" maxlength="300" placeholder="z. B. Ich würde gerne meine eigenen EPUBs teilen…"></textarea>
                </div>
                <div class="modal-footer">
                    <button class="btn btn-ghost" type="button" id="m-cancel">Abbrechen</button>
                    <button class="btn btn-primary" type="submit">Anfrage senden</button>
                </div>
            </form>
        `, {
            onMount(modal) {
                modal.querySelector('#m-close').onclick = closeModal;
                modal.querySelector('#m-cancel').onclick = closeModal;
                modal.querySelector('#upload-req-form').addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const fd = new FormData(e.target);
                    try {
                        const res = await api('/api/user/request-upload', { method: 'POST', body: { note: fd.get('note') } });
                        state.user.upload_requested_at = res.upload_requested_at;
                        state.user.upload_request_note = res.upload_request_note || '';
                        toast(res.message || 'Anfrage gesendet.');
                        closeModal();
                        route();
                    } catch (err) { toast(err.message); }
                });
            },
        });
    };
    document.getElementById('btn-request-upload')?.addEventListener('click', openUploadRequestModal);
    document.getElementById('btn-request-upload-m')?.addEventListener('click', openUploadRequestModal);
    document.getElementById('btn-logout')?.addEventListener('click', doLogout);
    document.getElementById('btn-logout-m')?.addEventListener('click', doLogout);

    const moreBtn = document.getElementById('btn-topbar-more');
    const moreMenu = document.getElementById('topbar-more-menu');
    if (moreBtn && moreMenu) {
        moreBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            moreMenu.hidden = !moreMenu.hidden;
        });
        document.addEventListener('click', (e) => {
            if (!moreMenu.hidden && !e.target.closest('.topbar-more-wrap')) {
                moreMenu.hidden = true;
            }
        });
    }

    if (onAddBook) {
        document.getElementById('btn-add-book')?.addEventListener('click', onAddBook);
    }
    if (onSearch) {
        const inp = document.getElementById('lib-search-input');
        const inpM = document.getElementById('lib-search-input-m');
        const barM = document.getElementById('topbar-mobile-search');
        inp?.addEventListener('input', (e) => {
            if (inpM) inpM.value = e.target.value;
            onSearch(e.target.value);
        });
        inpM?.addEventListener('input', (e) => {
            if (inp) inp.value = e.target.value;
            onSearch(e.target.value);
        });
        document.getElementById('btn-mobile-search')?.addEventListener('click', () => {
            if (!barM) return;
            barM.hidden = !barM.hidden;
            if (!barM.hidden) inpM?.focus();
        });
        document.getElementById('btn-mobile-search-close')?.addEventListener('click', () => {
            if (inpM && inpM.value) {
                inpM.value = '';
                if (inp) inp.value = '';
                onSearch('');
            }
            if (barM) barM.hidden = true;
        });
    }
}

function renderSetup() {
    appEl.innerHTML = `
        <div class="auth-shell">
            <div class="auth-card">
                <div class="auth-brand">
                    ${renderBrandEmblem('brand-emblem-lg')}
                    <h1 class="auth-brand-title">Willkommen bei Bookly</h1>
                </div>
                <p class="auth-subtitle">Richte jetzt dein privates Lesezimmer ein und erstelle das erste Administrator-Konto.</p>
                <form id="setup-form">
                    <div class="field">
                        <label>Name deines Lesezimmers</label>
                        <input class="input" name="site_name" value="${esc(state.siteName)}" required>
                    </div>
                    <div class="field-row">
                        <div class="field">
                            <label>Benutzername</label>
                            <input class="input" name="username" required minlength="3" autocomplete="username" placeholder="z. B. admin">
                        </div>
                        <div class="field">
                            <label>Anzeigename</label>
                            <input class="input" name="display_name" required placeholder="Dein Name">
                        </div>
                    </div>
                    <div class="field">
                        <label>E-Mail (optional)</label>
                        <input class="input" type="email" name="email" autocomplete="email">
                    </div>
                    <div class="field">
                        <label>Passwort (mind. 8 Zeichen)</label>
                        <input class="input" type="password" name="password" required minlength="8" autocomplete="new-password">
                    </div>
                    <button class="btn btn-primary" style="width:100%" type="submit">Lesezimmer einrichten</button>
                </form>
            </div>
        </div>
    `;
    document.getElementById('setup-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
            const res = await api('/api/auth/setup', { method: 'POST', body: Object.fromEntries(fd.entries()) });
            state.needsSetup = false;
            state.user = res.user;
            state.siteName = res.site_name || state.siteName;
            document.title = state.siteName;
            toast('Privates Lesezimmer eingerichtet.');
            navigate('#/');
            route();
        } catch (err) {
            toast(err.message);
        }
    });
}

function renderLogin(showRegisterForm = false) {
    const regMode = state.registrationMode || (state.allowAccessRequests ? 'approval' : 'closed');
    const isOpenReg = regMode === 'open';
    const canSelfSignUp = regMode === 'open' || regMode === 'approval';
    appEl.innerHTML = `
        <div class="auth-shell">
            <div class="auth-card">
                <div class="auth-brand">
                    ${renderBrandEmblem('brand-emblem-lg')}
                    <h1 class="auth-brand-title">${esc(state.siteName)}</h1>
                </div>
                ${!showRegisterForm ? `
                    <p class="auth-subtitle">${isOpenReg ? 'Melde dich an oder erstelle kostenlos ein Lesekonto.' : 'Geschlossener Zugang. Bitte melde dich an, um deine Bibliothek zu öffnen.'}</p>
                    <form id="login-form">
                        <div class="field">
                            <label>Benutzername oder E-Mail</label>
                            <input class="input" name="username" required autocomplete="username">
                        </div>
                        <div class="field">
                            <label>Passwort</label>
                            <input class="input" type="password" name="password" required autocomplete="current-password">
                        </div>
                        <div class="field">
                            <label class="checkbox-row">
                                <input type="checkbox" name="remember" checked>
                                Auf diesem Gerät angemeldet bleiben
                            </label>
                        </div>
                        <button class="btn btn-primary" style="width:100%" type="submit">Eintreten</button>
                    </form>
                    ${canSelfSignUp ? `
                        <div class="auth-footer">
                            Noch kein Konto? <a href="#" id="link-request-access">${isOpenReg ? 'Jetzt registrieren' : 'Zugang anfragen'}</a>
                        </div>
                    ` : ''}
                ` : `
                    <p class="auth-subtitle">
                        ${isOpenReg
                            ? 'Erstelle dein Lesekonto und tritt sofort ein. Zum Hochladen eigener Bücher kann dich der Administrator freischalten.'
                            : 'Stelle eine Zugangsanfrage. Nach Freischaltung durch den Administrator kannst du dich anmelden.'}
                    </p>
                    <form id="request-form">
                        <div class="field-row">
                            <div class="field">
                                <label>Benutzername</label>
                                <input class="input" name="username" required minlength="3" autocomplete="username">
                            </div>
                            <div class="field">
                                <label>Anzeigename</label>
                                <input class="input" name="display_name" required>
                            </div>
                        </div>
                        <div class="field">
                            <label>E-Mail (optional)</label>
                            <input class="input" type="email" name="email" autocomplete="email">
                        </div>
                        <div class="field">
                            <label>Passwort (mind. 8 Zeichen)</label>
                            <input class="input" type="password" name="password" required minlength="8" autocomplete="new-password">
                        </div>
                        <button class="btn btn-primary" style="width:100%" type="submit">${isOpenReg ? 'Konto erstellen & eintreten' : 'Zugang anfragen'}</button>
                    </form>
                    <div class="auth-footer">
                        <a href="#" id="link-back-login">← Zurück zur Anmeldung</a>
                    </div>
                `}
            </div>
        </div>
    `;

    document.getElementById('link-request-access')?.addEventListener('click', (e) => {
        e.preventDefault();
        renderLogin(true);
    });
    document.getElementById('link-back-login')?.addEventListener('click', (e) => {
        e.preventDefault();
        renderLogin(false);
    });

    document.getElementById('login-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
            const res = await api('/api/auth/login', {
                method: 'POST',
                body: {
                    username: fd.get('username'),
                    password: fd.get('password'),
                    remember: fd.get('remember') === 'on',
                },
            });
            state.user = res.user;
            applyUiMode(state.user?.preferences?.ui_mode || 'system');
            route();
        } catch (err) {
            toast(err.message);
        }
    });

    document.getElementById('request-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
            if (isOpenReg) {
                const res = await api('/api/auth/register', { method: 'POST', body: Object.fromEntries(fd.entries()) });
                state.user = res.user;
                applyUiMode(state.user?.preferences?.ui_mode || 'system');
                toast('Willkommen im Lesezimmer!');
                navigate('#/');
                route();
            } else {
                const res = await api('/api/auth/request-access', { method: 'POST', body: Object.fromEntries(fd.entries()) });
                toast(res.message || 'Anfrage gesendet.');
                renderLogin(false);
            }
        } catch (err) {
            toast(err.message);
        }
    });
}

async function renderInvite(token) {
    try {
        const info = await api(`/api/auth/invite/${encodeURIComponent(token)}`);
        appEl.innerHTML = `
            <div class="auth-shell">
                <div class="auth-card">
                    <div class="auth-brand">
                        ${renderBrandEmblem('brand-emblem-lg')}
                        <h1 class="auth-brand-title">Einladung ins Lesezimmer</h1>
                    </div>
                    <p class="auth-subtitle">
                        Du wurdest eingeladen, <strong>${esc(state.siteName)}</strong> beizutreten.
                        ${info.note ? `<br><span style="color:var(--ink)">„${esc(info.note)}“</span>` : ''}
                    </p>
                    <form id="invite-form">
                        <div class="field-row">
                            <div class="field">
                                <label>Benutzername</label>
                                <input class="input" name="username" required minlength="3">
                            </div>
                            <div class="field">
                                <label>Anzeigename</label>
                                <input class="input" name="display_name" required>
                            </div>
                        </div>
                        <div class="field">
                            <label>E-Mail (optional)</label>
                            <input class="input" type="email" name="email">
                        </div>
                        <div class="field">
                            <label>Passwort (mind. 8 Zeichen)</label>
                            <input class="input" type="password" name="password" required minlength="8">
                        </div>
                        <button class="btn btn-primary" style="width:100%" type="submit">Konto erstellen & eintreten</button>
                    </form>
                </div>
            </div>
        `;
        document.getElementById('invite-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            try {
                const res = await api('/api/auth/invite/accept', {
                    method: 'POST',
                    body: { token, ...Object.fromEntries(fd.entries()) },
                });
                state.user = res.user;
                toast('Willkommen im Lesezimmer!');
                navigate('#/');
                route();
            } catch (err) {
                toast(err.message);
            }
        });
    } catch (err) {
        appEl.innerHTML = `
            <div class="auth-shell">
                <div class="auth-card">
                    <h1 class="auth-brand-title" style="margin-bottom:10px">Einladung ungültig</h1>
                    <p class="auth-subtitle">${esc(err.message)}</p>
                    <a class="btn btn-primary" href="#/">Zur Anmeldung</a>
                </div>
            </div>
        `;
    }
}

export async function route() {
    destroyReader();
    const hash = window.location.hash || '#/';

    if (state.needsSetup) {
        renderSetup();
        return;
    }

    const shareMatch = hash.match(/^#\/share\/([a-f0-9]{16,64})(?:\?(.*))?$/i);
    if (shareMatch) {
        const sq = new URLSearchParams(shareMatch[2] || '');
        const mode = sq.get('mode');
        await renderReader(appEl, null, {
            shareToken: shareMatch[1],
            initialMode: (mode === 'listen' || mode === 'readalong') ? mode : 'read',
        });
        return;
    }

    const inviteMatch = hash.match(/^#\/invite\/([a-f0-9]{16,128})$/i);
    if (inviteMatch && !state.user) {
        await renderInvite(inviteMatch[1]);
        return;
    }

    if (!state.user) {
        renderLogin(false);
        return;
    }

    const readMatch = hash.match(/^#\/read\/(\d+)(?:\?(.*))?$/);
    if (readMatch) {
        const qParams = new URLSearchParams(readMatch[2] || '');
        const chRaw = qParams.get('ch');
        const offRaw = qParams.get('off');
        const mode = qParams.get('mode');
        await renderReader(appEl, parseInt(readMatch[1], 10), {
            startAtMax: qParams.get('pos') === 'max',
            startChapter: chRaw !== null ? parseInt(chRaw, 10) : null,
            startOffset: offRaw !== null ? parseInt(offRaw, 10) : null,
            initialMode: (mode === 'listen' || mode === 'readalong') ? mode : 'read',
        });
        return;
    }

    if (hash === '#/notes') {
        await renderCommonplaceBook(appEl);
        return;
    }

    if (hash === '#/journal') {
        await renderReadingJournal(appEl);
        return;
    }

    if (hash === '#/style') {
        await renderStyleProfile(appEl);
        return;
    }

    if (hash === '#/admin' && state.user.role === 'admin') {
        await renderAdmin(appEl);
        return;
    }

    await renderLibrary(appEl);
}

async function boot() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register(apiUrl('/sw.js')).catch(() => {});
    }
    try {
        const status = await api('/api/auth/status');
        state.needsSetup = !!status.needs_setup;
        state.siteName = status.site_name || state.siteName;
        state.registrationMode = status.registration_mode || (status.allow_access_requests ? 'approval' : 'closed');
        state.allowAccessRequests = !!status.allow_access_requests;
        state.defaultUploadVisibility = status.default_upload_visibility || 'private';
        state.pendingApprovalsCount = status.pending_approvals_count || 0;
        state.user = status.user || null;
        document.title = state.siteName;
        applyUiMode(state.user ? (state.user.preferences?.ui_mode || 'system') : undefined);
    } catch (err) {
        toast('Verbindung zum Server fehlgeschlagen.');
    }

    window.addEventListener('online', () => {
        flushOfflineSyncQueue().then((n) => {
            if (n > 0) toast(`${n} Offline-Änderung${n === 1 ? '' : 'en'} synchronisiert.`);
        }).catch(() => {});
    });
    if (navigator.onLine) {
        flushOfflineSyncQueue().catch(() => {});
    }

    window.addEventListener('hashchange', route);

    // Optionaler Sofort-Einstieg ins zuletzt geöffnete Buch (#1, opt-in)
    if (state.user && state.user.preferences?.auto_open_last && (!window.location.hash || window.location.hash === '#/')) {
        try {
            const res = await api('/api/books');
            state.books = res.books || [];
            const recent = state.books
                .filter(b => b.state.status === 'reading' || b.state.last_read_at)
                .sort((a, b) => (b.state.last_read_at || '').localeCompare(a.state.last_read_at || ''))[0];
            if (recent) {
                navigate(`#/read/${recent.id}`);
                return;
            }
        } catch { /* fallback to salon */ }
    }

    await route();
}

window.__booklyHandleBack = () => {
    const modalRoot = document.getElementById('modal-root');
    if (modalRoot && modalRoot.innerHTML.trim() !== '') {
        modalRoot.innerHTML = '';
        return true;
    }
    if (typeof window.__booklyReaderBack === 'function' && window.__booklyReaderBack()) {
        return true;
    }
    const hash = window.location.hash || '#/';
    if (hash && hash !== '#/' && hash !== '#') {
        try { window.__booklyFlushProgress?.(true); } catch { /* silent */ }
        navigate('#/');
        return true;
    }
    return false;
};

boot();
