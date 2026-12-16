// Bookly – Auto-Offline-Buchcache (IndexedDB), Kapitel-Prefetching & Sync-Queue (#14, #19)

import { api } from './api.js';

const DB_NAME = 'bookly_offline_v1';
const DB_VERSION = 1;

const memChapters = new Map(); // `${apiPrefix}:${idx}` -> html
let dbPromise = null;

function openDb() {
    if (dbPromise) return dbPromise;
    if (!('indexedDB' in window)) return Promise.resolve(null);
    dbPromise = new Promise((resolve) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('books_meta')) {
                db.createObjectStore('books_meta', { keyPath: 'bookId' });
            }
            if (!db.objectStoreNames.contains('chapters')) {
                db.createObjectStore('chapters', { keyPath: 'key' });
            }
            if (!db.objectStoreNames.contains('sync_queue')) {
                db.createObjectStore('sync_queue', { keyPath: 'id', autoIncrement: true });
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
        } catch {
            resolve(null);
        }
    });
}

async function idbPut(storeName, value) {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).put(value);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
        } catch {
            resolve(false);
        }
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
        } catch {
            resolve([]);
        }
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
        } catch {
            resolve();
        }
    });
}

/**
 * Lädt ein Kapitel aus RAM -> IndexedDB -> Netzwerk (und legt es direkt im Cache ab).
 */
export async function fetchChapterCached(apiPrefix, bookId, chapterIndex) {
    const memKey = `${apiPrefix}:${chapterIndex}`;
    if (memChapters.has(memKey)) {
        return { html: memChapters.get(memKey), fromCache: true };
    }

    const dbKey = `${bookId || apiPrefix}:${chapterIndex}`;
    try {
        const res = await api(`${apiPrefix}/chapters/${chapterIndex}`);
        memChapters.set(memKey, res.html);
        if (bookId) {
            idbPut('chapters', { key: dbKey, bookId, chapterIndex, html: res.html, savedAt: Date.now() });
        }
        return { html: res.html, fromCache: false };
    } catch (err) {
        const cached = await idbGet('chapters', dbKey);
        if (cached && typeof cached.html === 'string') {
            memChapters.set(memKey, cached.html);
            return { html: cached.html, fromCache: true };
        }
        throw err;
    }
}

/**
 * Lädt das nächste (und vorherige) Kapitel still im Hintergrund vor (#14).
 */
export function prefetchAdjacentChapters(apiPrefix, bookId, currentIdx, totalChapters) {
    const targets = [];
    if (currentIdx + 1 < totalChapters) targets.push(currentIdx + 1);
    if (currentIdx - 1 >= 0) targets.push(currentIdx - 1);

    for (const idx of targets) {
        const memKey = `${apiPrefix}:${idx}`;
        if (memChapters.has(memKey)) continue;
        setTimeout(() => {
            fetchChapterCached(apiPrefix, bookId, idx).catch(() => {});
        }, 250);
    }
}

/**
 * Lädt ein Manifest mit Offline-Fallback aus IndexedDB.
 */
export async function fetchManifestCached(apiPrefix, bookId) {
    try {
        const res = await api(`${apiPrefix}/manifest`);
        if (bookId) {
            idbPut('books_meta', { bookId, data: res, savedAt: Date.now(), complete: false });
        }
        return res;
    } catch (err) {
        if (bookId) {
            const cached = await idbGet('books_meta', bookId);
            if (cached?.data) return cached.data;
        }
        throw err;
    }
}

/**
 * Sichert ein komplettes Buch still im Hintergrund für den Offline-/Flugmodus (#19).
 */
export async function cacheBookForOffline(bookId, onProgress = null) {
    const apiPrefix = `/api/books/${bookId}`;
    const manifestRes = await api(`${apiPrefix}/manifest`);
    const chapters = manifestRes.manifest?.chapters || [];

    for (let i = 0; i < chapters.length; i++) {
        await fetchChapterCached(apiPrefix, bookId, i);
        if (onProgress) onProgress(i + 1, chapters.length);
    }

    await idbPut('books_meta', {
        bookId,
        data: manifestRes,
        savedAt: Date.now(),
        complete: true,
        chapterCount: chapters.length,
    });
    return chapters.length;
}

export async function getOfflineBookIds() {
    const all = await idbGetAll('books_meta');
    return new Set(all.filter(x => x.complete).map(x => x.bookId));
}

export async function removeBookFromOffline(bookId) {
    await idbDelete('books_meta', bookId);
    const allCh = await idbGetAll('chapters');
    for (const ch of allCh) {
        if (ch.bookId === bookId) {
            await idbDelete('chapters', ch.key);
        }
    }
}

/* ---------- Offline Sync Queue ---------- */

export async function enqueueOfflineSync(path, method, body) {
    await idbPut('sync_queue', { path, method, body, createdAt: Date.now() });
}

export async function flushOfflineSyncQueue() {
    if (!navigator.onLine) return 0;
    const items = await idbGetAll('sync_queue');
    let synced = 0;
    for (const item of items) {
        try {
            await api(item.path, { method: item.method, body: item.body });
            await idbDelete('sync_queue', item.id);
            synced++;
        } catch (err) {
            // Bei Netzwerkfehler abbrechen und später erneut versuchen
            if (!err.status) break;
            // Bei 4xx verwerfen, damit die Queue nicht blockiert
            if (err.status >= 400 && err.status < 500) {
                await idbDelete('sync_queue', item.id);
            }
        }
    }
    return synced;
}
