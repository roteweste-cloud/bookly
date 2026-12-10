// Bookly – Schlanker PWA Service Worker (cached ausschließlich statische App-Shell & lokale Fonts)
const CACHE_NAME = 'bookly-shell-v2';
const STATIC_URLS = [
    './assets/css/tokens.css',
    './assets/css/app.css',
    './assets/css/reader.css',
    './assets/icons/bookly-icon.svg',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_URLS)).catch(() => {})
    );
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        )
    );
    self.clients.claim();
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    const url = new URL(req.url);

    // API-Aufrufe, Bücher, Cover & Auth niemals aus dem Cache bedienen
    if (req.method !== 'GET' || url.pathname.includes('/api/')) {
        return;
    }

    if (url.pathname.includes('/assets/fonts/')) {
        event.respondWith(
            caches.match(req).then((cached) => cached || fetch(req).then((res) => {
                const clone = res.clone();
                caches.open(CACHE_NAME).then((c) => c.put(req, clone));
                return res;
            }))
        );
        return;
    }

    if (url.pathname.includes('/assets/css/')) {
        event.respondWith(
            fetch(req).then((res) => {
                const clone = res.clone();
                caches.open(CACHE_NAME).then((c) => c.put(req, clone));
                return res;
            }).catch(() => caches.match(req))
        );
    }
});
