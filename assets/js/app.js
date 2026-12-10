import { api, apiUrl, esc, state, toast } from './api.js';
import { renderLibrary } from './library.js';
import { renderAdmin } from './admin.js';
import { renderReader, destroyReader } from './reader.js';

const appEl = document.getElementById('app');

export function navigate(route) {
    window.location.hash = route;
}

export function applyUiTheme(theme) {
    const t = theme === 'dark' ? 'dark' : 'light';
    const color = t === 'dark' ? '#171614' : '#F5F1E8';
    document.documentElement.setAttribute('data-ui-theme', t);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', color);
    try { window.BooklyAndroid?.setSystemBars?.(color, t === 'dark'); } catch { /* silent */ }
}

export async function toggleUiTheme() {
    const current = document.documentElement.getAttribute('data-ui-theme') === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    applyUiTheme(next);
    if (state.user) {
        state.user.preferences = { ...(state.user.preferences || {}), ui_theme: next };
        try {
            await api('/api/user/preferences', { method: 'PUT', body: { ui_theme: next } });
        } catch { /* silent */ }
    }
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
    return `<span class="brand-emblem ${sizeClass}"><img src="${apiUrl('/assets/images/bookly-emblem.jpg')}" alt="Bookly"></span>`;
}

export function renderTopbar({ active = 'library', searchValue = '', onSearch = null, onAddBook = null } = {}) {
    const u = state.user;
    const isDark = document.documentElement.getAttribute('data-ui-theme') === 'dark';
    const brand = splitBrandName(state.siteName);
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
                    ${onAddBook && (u.can_upload || u.role === 'admin') ? `
                        <button class="btn btn-primary btn-sm" id="btn-add-book">+ Buch hinzufügen</button>
                    ` : ''}
                    ${u.role === 'admin' ? `
                        <button class="btn btn-ghost btn-sm ${active === 'admin' ? 'active' : ''}" id="btn-nav-admin">
                            ${active === 'admin' ? '← Bibliothek' : 'Verwaltung'}
                        </button>
                    ` : ''}
                    ${window.BooklyAndroid ? `
                        <button class="btn btn-ghost btn-sm" id="btn-app-update" title="Nach App-Update suchen">
                            v${esc(window.BooklyAndroid.getAppVersion?.() || '')}
                        </button>
                    ` : ''}
                    <button class="btn btn-ghost btn-icon" id="btn-toggle-theme" title="Hell/Dunkel umschalten">
                        ${isDark ? '☀' : '☾'}
                    </button>
                    <button class="btn btn-ghost btn-sm" id="btn-logout" title="Abmelden (${esc(u.display_name)})">
                        Abmelden
                    </button>
                </div>
            </div>
        </header>
    `;
}

export function bindTopbarEvents({ active = 'library', onSearch = null, onAddBook = null } = {}) {
    document.getElementById('btn-app-update')?.addEventListener('click', () => {
        try { window.BooklyAndroid?.checkForUpdates?.(); } catch { /* silent */ }
    });
    document.getElementById('btn-toggle-theme')?.addEventListener('click', () => {
        toggleUiTheme();
        const btn = document.getElementById('btn-toggle-theme');
        if (btn) btn.textContent = document.documentElement.getAttribute('data-ui-theme') === 'dark' ? '☀' : '☾';
    });
    document.getElementById('btn-nav-admin')?.addEventListener('click', () => {
        navigate(active === 'admin' ? '#/' : '#/admin');
    });
    document.getElementById('btn-logout')?.addEventListener('click', async () => {
        await api('/api/auth/logout', { method: 'POST' });
        state.user = null;
        state.books = [];
        toast('Abgemeldet.');
        route();
    });
    if (onAddBook) {
        document.getElementById('btn-add-book')?.addEventListener('click', onAddBook);
    }
    if (onSearch) {
        const inp = document.getElementById('lib-search-input');
        inp?.addEventListener('input', (e) => onSearch(e.target.value));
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

function renderLogin(showRequestForm = false) {
    appEl.innerHTML = `
        <div class="auth-shell">
            <div class="auth-card">
                <div class="auth-brand">
                    ${renderBrandEmblem('brand-emblem-lg')}
                    <h1 class="auth-brand-title">${esc(state.siteName)}</h1>
                </div>
                ${!showRequestForm ? `
                    <p class="auth-subtitle">Geschlossener Zugang. Bitte melde dich an, um deine Bibliothek zu öffnen.</p>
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
                    ${state.allowAccessRequests ? `
                        <div class="auth-footer">
                            Noch kein Konto? <a href="#" id="link-request-access">Zugang anfragen</a>
                        </div>
                    ` : ''}
                ` : `
                    <p class="auth-subtitle">Stelle eine Zugangsanfrage. Nach Freischaltung durch den Administrator kannst du dich anmelden.</p>
                    <form id="request-form">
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
                        <button class="btn btn-primary" style="width:100%" type="submit">Zugang anfragen</button>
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
            applyUiTheme(state.user?.preferences?.ui_theme || 'light');
            route();
        } catch (err) {
            toast(err.message);
        }
    });

    document.getElementById('request-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
            const res = await api('/api/auth/request-access', { method: 'POST', body: Object.fromEntries(fd.entries()) });
            toast(res.message || 'Anfrage gesendet.');
            renderLogin(false);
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

    const shareMatch = hash.match(/^#\/share\/([a-f0-9]{16,64})$/i);
    if (shareMatch) {
        await renderReader(appEl, null, { shareToken: shareMatch[1] });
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

    const readMatch = hash.match(/^#\/read\/(\d+)$/);
    if (readMatch) {
        await renderReader(appEl, parseInt(readMatch[1], 10));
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
        state.allowAccessRequests = !!status.allow_access_requests;
        state.user = status.user || null;
        document.title = state.siteName;
        if (state.user?.preferences?.ui_theme) {
            applyUiTheme(state.user.preferences.ui_theme);
        }
    } catch (err) {
        toast('Verbindung zum Server fehlgeschlagen.');
    }

    window.addEventListener('hashchange', route);
    await route();
}

window.__booklyHandleBack = () => {
    const modalRoot = document.getElementById('modal-root');
    if (modalRoot && modalRoot.innerHTML.trim() !== '') {
        modalRoot.innerHTML = '';
        return true;
    }
    const hash = window.location.hash || '#/';
    if (hash && hash !== '#/' && hash !== '#') {
        navigate('#/');
        return true;
    }
    return false;
};

boot();
