// Bookly – API-Client, Toast-System, Modal-Helfer & Escaping

const cfg = window.__BOOKLY__ || { basePath: '', csrfToken: '', siteName: 'Bookly' };

export const state = {
    basePath: cfg.basePath || '',
    csrfToken: cfg.csrfToken || '',
    siteName: cfg.siteName || 'Bookly – Privates Lesezimmer',
    registrationMode: 'closed',
    allowAccessRequests: false,
    defaultUploadVisibility: 'private',
    pendingApprovalsCount: 0,
    needsSetup: false,
    user: null,
    books: [],
};

export function apiUrl(path) {
    return `${state.basePath}${path}`;
}

export async function api(path, { method = 'GET', body = null, isFormData = false } = {}) {
    const headers = {};
    if (method !== 'GET' && method !== 'HEAD') {
        headers['X-CSRF-Token'] = state.csrfToken;
    }
    let payload = undefined;
    if (body !== null) {
        if (isFormData) {
            payload = body;
        } else {
            headers['Content-Type'] = 'application/json';
            payload = JSON.stringify(body);
        }
    }

    const res = await fetch(apiUrl(path), {
        method,
        headers,
        body: payload,
        credentials: 'same-origin',
    });

    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : null;

    if (data && data.csrf_token) {
        state.csrfToken = data.csrf_token;
    }

    if (!res.ok) {
        const msg = (data && data.error) ? data.error : `Fehler (${res.status})`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
    }
    return data;
}

export function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function toast(message, duration = 3200) {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.2s ease';
        setTimeout(() => el.remove(), 220);
    }, duration);
}

export function openModal(html, { wide = false, onMount = null } = {}) {
    const root = document.getElementById('modal-root');
    root.innerHTML = `
        <div class="modal-backdrop" id="active-modal-backdrop">
            <div class="modal ${wide ? 'modal-lg' : ''}" role="dialog" aria-modal="true">
                ${html}
            </div>
        </div>
    `;
    const backdrop = document.getElementById('active-modal-backdrop');
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeModal();
    });
    const escHandler = (e) => {
        if (e.key === 'Escape') {
            closeModal();
            window.removeEventListener('keydown', escHandler);
        }
    };
    window.addEventListener('keydown', escHandler);
    if (onMount) onMount(backdrop.querySelector('.modal'));
}

export function closeModal() {
    const root = document.getElementById('modal-root');
    if (root) root.innerHTML = '';
}
