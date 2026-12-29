// Bookly – Offline-fähiger PWA Service Worker (App-Shell, JS-Module, CSS & Fonts)
const CACHE_NAME = 'bookly-shell-v13';
const AUDIO_CACHE_NAME = 'bookly-audio-v1';
const AUDIOBOOK_CACHE_NAME = 'bookly-audiobooks-v1';
const STATIC_URLS = [
    './',
    './assets/css/tokens.css',
    './assets/css/app.css',
    './assets/css/reader.css',
    './assets/css/immersion.css',
    './assets/css/audiobook.css',
    './assets/icons/bookly-icon.svg',
    './assets/icons/bookly-icon-small.svg',
    './assets/js/app.js',
    './assets/js/theme.js',
    './assets/js/api.js',
    './assets/js/library.js',
    './assets/js/reader.js',
    './assets/js/page-overview.js',
    './assets/js/highlights.js',
    './assets/js/admin.js',
    './assets/js/typography.js',
    './assets/js/ambient.js',
    './assets/js/audiobook.js',
    './assets/js/audiobook-sync.js',
    './assets/js/audiobook-offline.js',
    './assets/js/audiobook-manager.js',
    './assets/js/offline.js',
    './assets/js/reader-extras.js',
    './assets/js/commonplace.js',
    './assets/js/feedback.js',
    './assets/js/style-profile.js',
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
            Promise.all(
                keys
                    .filter((k) => k !== CACHE_NAME && k !== AUDIO_CACHE_NAME && k !== AUDIOBOOK_CACHE_NAME)
                    .map((k) => caches.delete(k))
            )
        )
    );
    self.clients.claim();
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    const url = new URL(req.url);

    // Offline gespeicherte Hörbuch-Audiodateien mit voller HTTP-Range-Unterstützung aus Cache API ausliefern
    if (req.method === 'GET' && /\/api\/(?:books\/\d+|share\/[a-f0-9]+)\/audio\/\d+$/i.test(url.pathname)) {
        event.respondWith((async () => {
            try {
                const cache = await caches.open(AUDIOBOOK_CACHE_NAME);
                const cached = await cache.match(req.url);
                if (cached) {
                    const rangeHeader = req.headers.get('range');
                    if (rangeHeader) {
                        const blob = await cached.blob();
                        const total = blob.size;
                        const m = /bytes=(\d*)-(\d*)/i.exec(rangeHeader);
                        if (m) {
                            const start = m[1] === '' ? Math.max(0, total - Number(m[2])) : Number(m[1]);
                            const end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
                            if (start <= end && start < total) {
                                const sliced = blob.slice(start, end + 1);
                                return new Response(sliced, {
                                    status: 206,
                                    statusText: 'Partial Content',
                                    headers: {
                                        'Content-Type': cached.headers.get('Content-Type') || 'audio/mp4',
                                        'Content-Range': `bytes ${start}-${end}/${total}`,
                                        'Content-Length': String(sliced.size),
                                        'Accept-Ranges': 'bytes',
                                    },
                                });
                            }
                        }
                    }
                    return cached;
                }
            } catch { /* fallback to network */ }
            return fetch(req);
        })());
        return;
    }

    // API-Aufrufe niemals im Service-Worker cachen (Bücher-Offline-Cache läuft über IndexedDB)
    if (req.method !== 'GET' || url.pathname.includes('/api/')) {
        return;
    }

    // Natur- & Lese-Audio: Eigener persistenter Cache (bleibt über App-Updates erhalten)
    if (url.pathname.includes('/assets/audio/')) {
        event.respondWith(
            caches.match(req).then((cached) => cached || fetch(req).then((res) => {
                if (res && res.ok) {
                    const clone = res.clone();
                    caches.open(AUDIO_CACHE_NAME).then((c) => c.put(req, clone));
                }
                return res;
            }))
        );
        return;
    }

    // Fonts: Cache-First im App-Shell-Cache
    if (url.pathname.includes('/assets/fonts/')) {
        event.respondWith(
            caches.match(req).then((cached) => cached || fetch(req).then((res) => {
                if (res && res.ok) {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, clone));
                }
                return res;
            }))
        );
        return;
    }

    // HTML-Shell, CSS, JS & Icons: Network-First mit Offline-Cache-Fallback
    if (
        req.mode === 'navigate'
        || url.pathname.includes('/assets/css/')
        || url.pathname.includes('/assets/js/')
        || url.pathname.includes('/assets/icons/')
        || url.pathname.includes('/assets/images/')
    ) {
        event.respondWith(
            fetch(req).then((res) => {
                if (res && res.ok) {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, clone));
                }
                return res;
            }).catch(() => caches.match(req).then((cached) => cached || caches.match('./')))
        );
    }
});
