// Bookly – Opt-in Offline-Speicherung für Hörbücher (Cache API für Audio + IndexedDB für Sync-Daten)

import { api, apiUrl } from './api.js';

export const AUDIOBOOK_CACHE_NAME = 'bookly-audiobooks-v1';
const DB_NAME = 'bookly_audiobook_offline_v1';
const DB_VERSION = 1;

let dbPromise = null;

function openDb() {
    if (dbPromise) return dbPromise;
    if (!('indexedDB' in window)) return Promise.resolve(null);
    dbPromise = new Promise((resolve) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('audio_meta')) {
                db.createObjectStore('audio_meta', { keyPath: 'bookId' });
            }
            if (!db.objectStoreNames.contains('audio_sync')) {
                db.createObjectStore('audio_sync', { keyPath: 'key' });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
    });
    return dbPromise;
}

async function idbGet(storeName, key) {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(storeName, 'readonly');
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
        } catch { resolve(null); }
    });
}

async function idbPut(storeName, val) {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).put(val);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
        } catch { resolve(false); }
    });
}

async function idbGetAll(storeName) {
    const db = await openDb();
    if (!db) return [];
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(storeName, 'readonly');
            const req = tx.objectStore(storeName).getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => resolve([]);
        } catch { resolve([]); }
    });
}

async function idbDelete(storeName, key) {
    const db = await openDb();
    if (!db) return;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        } catch { resolve(); }
    });
}

export async function fetchAudiobookInfoCached(apiPrefix, bookId) {
    try {
        const res = await api(`${apiPrefix}/audiobook`);
        if (bookId && res?.has_audiobook) {
            const existing = await idbGet('audio_meta', bookId);
            idbPut('audio_meta', {
                bookId,
                data: res,
                complete: Boolean(existing?.complete),
                savedBytes: existing?.savedBytes || 0,
                savedAt: Date.now(),
            });
        }
        return res;
    } catch (err) {
        if (bookId) {
            const cached = await idbGet('audio_meta', bookId);
            if (cached?.data) return cached.data;
        }
        throw err;
    }
}

export async function fetchSyncDataCached(apiPrefix, bookId, chapterIndex) {
    const key = `${bookId || apiPrefix}:${chapterIndex}`;
    try {
        const res = await api(`${apiPrefix}/audio/${chapterIndex}/sync`);
        if (bookId) {
            idbPut('audio_sync', { key, bookId, chapterIndex, data: res, savedAt: Date.now() });
        }
        return res;
    } catch (err) {
        const cached = await idbGet('audio_sync', key);
        if (cached?.data) return cached.data;
        throw err;
    }
}

/**
 * Lädt alle Hörbuch-Kapitel eines Buches explizit (Opt-in) in die Cache API + Sync-Daten in IndexedDB.
 */
export async function cacheAudiobookForOffline(bookId, onProgress = null, signal = null) {
    if (!('caches' in window)) {
        throw new Error('Offline-Audio-Speicherung wird von diesem Browser nicht unterstützt.');
    }
    const apiPrefix = `/api/books/${bookId}`;
    const info = await api(`${apiPrefix}/audiobook`);
    const tracks = info.tracks || [];
    if (tracks.length === 0) {
        throw new Error('Dieses Buch enthält keine Hörbuch-Kapitel.');
    }

    const cache = await caches.open(AUDIOBOOK_CACHE_NAME);
    let savedBytes = 0;

    for (let i = 0; i < tracks.length; i++) {
        if (signal?.aborted) {
            throw new Error('Download abgebrochen.');
        }
        const t = tracks[i];
        const audioUrl = t.audio_url || apiUrl(`${apiPrefix}/audio/${t.chapter_index}`);
        const res = await fetch(audioUrl, { credentials: 'same-origin', signal });
        if (!res.ok) {
            throw new Error(`Kapitel ${i + 1} konnte nicht geladen werden.`);
        }
        await cache.put(audioUrl, res.clone());
        savedBytes += Number(t.file_size || 0);

        // Sync-Daten ebenfalls sichern
        await fetchSyncDataCached(apiPrefix, bookId, t.chapter_index).catch(() => {});

        if (onProgress) {
            onProgress(i + 1, tracks.length, savedBytes);
        }
    }

    await idbPut('audio_meta', {
        bookId,
        data: info,
        complete: true,
        trackUrls: tracks.map(t => t.audio_url || apiUrl(`${apiPrefix}/audio/${t.chapter_index}`)),
        savedBytes,
        savedAt: Date.now(),
    });

    return { count: tracks.length, savedBytes };
}

export async function removeAudiobookFromOffline(bookId) {
    const meta = await idbGet('audio_meta', bookId);
    if ('caches' in window) {
        try {
            const cache = await caches.open(AUDIOBOOK_CACHE_NAME);
            const urls = meta?.trackUrls || [];
            for (const u of urls) {
                await cache.delete(u);
            }
            // Fallback: auch nach URL-Pattern aufräumen
            const keys = await cache.keys();
            const needle = `/api/books/${bookId}/audio/`;
            for (const req of keys) {
                if (req.url.includes(needle)) {
                    await cache.delete(req);
                }
            }
        } catch { /* ignore */ }
    }
    await idbDelete('audio_meta', bookId);
    const allSync = await idbGetAll('audio_sync');
    for (const s of allSync) {
        if (s.bookId === bookId) {
            await idbDelete('audio_sync', s.key);
        }
    }
}

export async function getOfflineAudiobookIds() {
    const all = await idbGetAll('audio_meta');
    return new Set(all.filter(x => x.complete).map(x => x.bookId));
}

/**
 * Liefert für eine Audio-URL entweder die direkte URL (wenn SW aktiv oder online)
 * oder eine lokale ObjectURL aus der Cache API, falls der Service Worker gerade nicht greift.
 */
export async function resolvePlayableAudioUrl(audioUrl) {
    if (navigator.onLine) {
        return { url: audioUrl, revoke: null };
    }
    if ('caches' in window) {
        try {
            const cache = await caches.open(AUDIOBOOK_CACHE_NAME);
            const match = await cache.match(audioUrl);
            if (match) {
                const blob = await match.blob();
                const objUrl = URL.createObjectURL(blob);
                return { url: objUrl, revoke: () => URL.revokeObjectURL(objUrl) };
            }
        } catch { /* ignore */ }
    }
    return { url: audioUrl, revoke: null };
}
