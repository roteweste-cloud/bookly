// Bookly – App-Design: Hell / Dunkel / System
import { api, state } from './api.js';

export const UI_MODES = ['light', 'dark', 'system'];
export const UI_MODE_META = {
    light: { label: 'Hell', icon: '☀' },
    dark: { label: 'Dunkel', icon: '☾' },
    system: { label: 'System', icon: '◐' },
};
export const UI_BAR_COLORS = { light: '#F5F1E8', dark: '#171614' };

const STORAGE_KEY = 'bookly_ui_mode';
const mql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function isSystemDark() {
    // In der App fragt Android direkt: die WebView meldet Wechsel nicht zuverlässig.
    try {
        const native = window.BooklyAndroid?.isSystemDark?.();
        if (typeof native === 'boolean') return native;
    } catch { /* silent */ }
    return Boolean(mql?.matches);
}

export function getUiMode() {
    const mode = document.documentElement.getAttribute('data-ui-mode') || readStoredMode();
    return UI_MODES.includes(mode) ? mode : 'system';
}

function readStoredMode() {
    try { return localStorage.getItem(STORAGE_KEY) || 'system'; } catch { return 'system'; }
}

export function getEffectiveUiTheme() {
    return document.documentElement.getAttribute('data-ui-theme') === 'dark' ? 'dark' : 'light';
}

export function applyUiMode(mode = readStoredMode()) {
    const m = UI_MODES.includes(mode) ? mode : 'system';
    try { localStorage.setItem(STORAGE_KEY, m); } catch { /* silent */ }

    const theme = m === 'system' ? (isSystemDark() ? 'dark' : 'light') : m;
    const root = document.documentElement;
    root.setAttribute('data-ui-mode', m);
    root.setAttribute('data-ui-theme', theme);

    const color = UI_BAR_COLORS[theme];
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
    try { window.BooklyAndroid?.setSystemBars?.(color, theme === 'dark'); } catch { /* silent */ }

    // Ein offener Reader übernimmt danach seine eigenen Leistenfarben.
    window.dispatchEvent(new CustomEvent('bookly:themechange', { detail: { mode: m, theme } }));
}

/** Vom Nutzer gewählter Modus: anwenden und im Konto speichern. */
export async function setUiMode(mode) {
    applyUiMode(mode);
    if (!state.user) return;
    state.user.preferences = { ...(state.user.preferences || {}), ui_mode: getUiMode() };
    try {
        await api('/api/user/preferences', { method: 'PUT', body: { ui_mode: getUiMode() } });
    } catch { /* silent */ }
}

export function nextUiMode(mode = getUiMode()) {
    return UI_MODES[(UI_MODES.indexOf(mode) + 1) % UI_MODES.length];
}

function followSystem() {
    if (getUiMode() === 'system') applyUiMode('system');
}

mql?.addEventListener?.('change', followSystem);
window.__booklySystemThemeChanged = followSystem;
