/**
 * Stempel-Tracker PWA – Service Worker
 * Strategie: Cache-First mit Hintergrund-Aktualisierung & Offline-Fallback (100 % lokal & DSGVO-konform)
 */

const CACHE_NAME = 'stempel-tracker-cache-v6';

const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './qr.js',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

// Installation: Alle Kern-Assets frisch in den Cache legen und sofort aktivieren
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        PRECACHE_ASSETS.map((url) =>
          fetch(url, { cache: 'reload' })
            .then((response) => {
              if (response && response.ok) {
                return cache.put(url, response);
              }
            })
            .catch(() => cache.add(url).catch(() => {}))
        )
      )
    )
  );
});

// Aktivierung: Alte Caches restlos löschen und sofort Kontrolle übernehmen
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

// Fetch: Cache-First-Strategie (inkl. ignoreSearch für ?v=3) für 100 % Offline-Fähigkeit
self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') {
    return;
  }

  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(request, { ignoreSearch: true }).then((cachedResponse) => {
        const networkFetch = fetch(request)
          .then((networkResponse) => {
            if (
              networkResponse &&
              networkResponse.status === 200 &&
              networkResponse.type === 'basic'
            ) {
              // Unter bereinigtem Pfad (ohne Query-String) aktualisieren
              const cleanUrl = requestUrl.origin + requestUrl.pathname;
              cache.put(cleanUrl, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(() => null);

        if (cachedResponse) {
          return cachedResponse;
        }

        return networkFetch.then((networkResponse) => {
          if (networkResponse) {
            return networkResponse;
          }
          if (request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html')) {
            return cache.match('./index.html', { ignoreSearch: true });
          }
          return new Response('Offline – Ressource nicht im lokalen Cache verfügbar.', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        });
      })
    )
  );
});
