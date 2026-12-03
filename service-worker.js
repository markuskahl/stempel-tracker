/**
 * Stempel-Tracker PWA – Service Worker
 * Strategie: Network-First (mit kurzem Timeout & Offline-Fallback) für App-Code,
 * Stale-While-Revalidate für Icons – 100 % offline-fähig & automatische Updates bei Deployments.
 */

const CACHE_NAME = 'stempel-tracker-cache-v7';
const NETWORK_TIMEOUT_MS = 2500;
const NETWORK_FAILURE_COOLDOWN_MS = 10000;

const CORE_UPDATE_ASSETS = [
  './index.html',
  './styles.css',
  './qr.js',
  './app.js',
  './manifest.json'
];

const PRECACHE_ASSETS = [
  ...CORE_UPDATE_ASSETS,
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

let lastNetworkFailureAt = 0;

/**
 * Normalisiert eine URL ohne Query-String (z. B. ?v=7)
 */
function getCleanUrl(url) {
  const parsed = new URL(url, self.registration.scope);
  return parsed.origin + parsed.pathname;
}

/**
 * Prüft, ob eine Server-Antwort valide ist und nicht von einem Captive Portal stammt
 */
function isValidAssetResponse(urlString, response) {
  if (!response || !response.ok || response.status !== 200 || response.type !== 'basic') {
    return false;
  }

  const pathname = new URL(urlString, self.registration.scope).pathname.toLowerCase();
  const contentType = (response.headers.get('content-type') || '').toLowerCase();

  if (pathname.endsWith('.js')) {
    return contentType.includes('javascript') || contentType.includes('ecmascript');
  }
  if (pathname.endsWith('.css')) {
    return contentType.includes('text/css');
  }
  if (pathname.endsWith('.json')) {
    return contentType.includes('json');
  }
  if (pathname.endsWith('.html') || pathname.endsWith('/')) {
    return contentType.includes('text/html');
  }
  return true;
}

/**
 * Fetch mit Timeout, damit hängendes WLAN den Offline-Start nicht blockiert
 */
function fetchWithTimeout(url, options = {}, timeoutMs = NETWORK_TIMEOUT_MS) {
  if (typeof AbortController === 'undefined') {
    return fetch(url, options);
  }

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);

  return fetch(url, { ...options, signal: controller.signal })
    .then((response) => {
      clearTimeout(timerId);
      return response;
    })
    .catch((err) => {
      clearTimeout(timerId);
      throw err;
    });
}

/**
 * Speichert eine validierte Antwort im Cache und hält ./ und ./index.html synchron
 */
function storeInCache(cache, urlString, response, isNavigate = false) {
  const cleanUrl = getCleanUrl(urlString);
  const scopeUrl = getCleanUrl(self.registration.scope);
  const indexUrl = getCleanUrl('./index.html');

  const writes = [cache.put(cleanUrl, response.clone())];

  if (isNavigate || cleanUrl === scopeUrl || cleanUrl === indexUrl) {
    if (cleanUrl !== scopeUrl) {
      writes.push(cache.put(scopeUrl, response.clone()));
    }
    if (cleanUrl !== indexUrl) {
      writes.push(cache.put(indexUrl, response.clone()));
    }
  }

  return Promise.all(writes);
}

/**
 * Sucht eine passende gecachte Antwort (inkl. Fallback auf index.html bei Navigation)
 */
async function matchFromCache(cache, request, cleanUrl) {
  const exact = await cache.match(cleanUrl, { ignoreSearch: true });
  if (exact) return exact;

  const byRequest = await cache.match(request, { ignoreSearch: true });
  if (byRequest) return byRequest;

  if (request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html')) {
    const indexMatch = await cache.match(getCleanUrl('./index.html'), { ignoreSearch: true });
    if (indexMatch) return indexMatch;
  }

  return null;
}

/**
 * Prüft aktiv gegen den Server, ob sich Kern-Dateien seit dem letzten Cache geändert haben
 */
async function checkForCoreAssetUpdates() {
  const cache = await caches.open(CACHE_NAME);
  let hasUpdates = false;
  let networkSucceededCount = 0;

  for (const assetPath of CORE_UPDATE_ASSETS) {
    const assetUrl = getCleanUrl(assetPath);
    try {
      const networkResponse = await fetchWithTimeout(
        assetUrl,
        { cache: 'no-cache', credentials: 'same-origin' },
        4000
      );

      if (!isValidAssetResponse(assetUrl, networkResponse)) {
        continue;
      }

      networkSucceededCount += 1;
      lastNetworkFailureAt = 0;

      const cachedResponse = await cache.match(assetUrl, { ignoreSearch: true });

      if (!cachedResponse) {
        await storeInCache(cache, assetUrl, networkResponse);
        continue;
      }

      const [newText, oldText] = await Promise.all([
        networkResponse.clone().text(),
        cachedResponse.clone().text()
      ]);

      if (newText !== oldText) {
        hasUpdates = true;
        await storeInCache(cache, assetUrl, networkResponse);
      }
    } catch (_) {
      // Offline oder Timeout für diese Datei – still weiterprüfen
    }
  }

  return {
    hasUpdates,
    offline: networkSucceededCount === 0,
    checkedAt: Date.now()
  };
}

// Installation: Alle Kern-Assets frisch in den Cache legen und sofort aktivieren
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        PRECACHE_ASSETS.map((url) => {
          const cleanUrl = getCleanUrl(url);
          return fetchWithTimeout(cleanUrl, { cache: 'reload', credentials: 'same-origin' }, 5000)
            .then((response) => {
              if (isValidAssetResponse(cleanUrl, response)) {
                return storeInCache(cache, cleanUrl, response);
              }
            })
            .catch(() => cache.add(cleanUrl).catch(() => {}));
        })
      )
    )
  );
});

// Aktivierung: Alte Caches restlos löschen und sofort Kontrolle übernehmen
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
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

// Nachrichten vom Client (sofort aktivieren / aktive Update-Prüfung)
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') {
    return;
  }

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'CHECK_FOR_UPDATES') {
    const replyPort = event.ports && event.ports[0];
    const sourceClient = event.source;

    event.waitUntil(
      checkForCoreAssetUpdates().then((result) => {
        const payload = { type: 'UPDATE_CHECK_RESULT', ...result };
        if (replyPort) {
          replyPort.postMessage(payload);
        } else if (sourceClient && typeof sourceClient.postMessage === 'function') {
          sourceClient.postMessage(payload);
        }
      })
    );
  }
});

// Fetch: Network-First für App-Code (sofortige Updates wenn online), Cache-Fallback für 100 % Offline-Fähigkeit
self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') {
    return;
  }

  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  // Service Worker selbst niemals aus dem SW-Cache bedienen
  if (requestUrl.pathname.endsWith('/service-worker.js')) {
    return;
  }

  const cleanUrl = requestUrl.origin + requestUrl.pathname;
  const isImageAsset = /\.(png|svg|ico|webp|jpg|jpeg)$/i.test(requestUrl.pathname);

  // Icons & Bilder: Stale-While-Revalidate mit event.waitUntil
  if (isImageAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cachedResponse = await matchFromCache(cache, request, cleanUrl);
        const networkPromise = fetchWithTimeout(
          cleanUrl,
          { cache: 'no-cache', credentials: 'same-origin' },
          NETWORK_TIMEOUT_MS
        )
          .then((networkResponse) => {
            if (isValidAssetResponse(cleanUrl, networkResponse)) {
              lastNetworkFailureAt = 0;
              return storeInCache(cache, cleanUrl, networkResponse).then(() => networkResponse);
            }
            return null;
          })
          .catch(() => null);

        if (cachedResponse) {
          event.waitUntil(networkPromise);
          return cachedResponse;
        }

        const networkResponse = await networkPromise;
        if (networkResponse) {
          return networkResponse;
        }

        return new Response('', { status: 503, statusText: 'Service Unavailable' });
      })
    );
    return;
  }

  // Kern-Assets (HTML, CSS, JS, Manifest): Network-First mit kurzem Timeout & sicherem Cache-Fallback
  const isNavigate = request.mode === 'navigate';

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cachedResponse = await matchFromCache(cache, request, cleanUrl);
      const recentlyFailed =
        !isNavigate &&
        cachedResponse &&
        lastNetworkFailureAt > 0 &&
        Date.now() - lastNetworkFailureAt < NETWORK_FAILURE_COOLDOWN_MS;

      const networkPromise = fetchWithTimeout(
        cleanUrl,
        { cache: 'no-cache', credentials: 'same-origin' },
        NETWORK_TIMEOUT_MS
      )
        .then(async (networkResponse) => {
          if (isValidAssetResponse(cleanUrl, networkResponse)) {
            lastNetworkFailureAt = 0;
            await storeInCache(cache, cleanUrl, networkResponse, isNavigate);
            return networkResponse;
          }
          return null;
        })
        .catch(() => {
          lastNetworkFailureAt = Date.now();
          return null;
        });

      // Bei gerade erst fehlgeschlagenem Netzwerk Sub-Ressourcen sofort aus Cache liefern
      if (recentlyFailed) {
        event.waitUntil(networkPromise);
        return cachedResponse;
      }

      const networkResponse = await networkPromise;
      if (networkResponse) {
        return networkResponse;
      }

      if (cachedResponse) {
        return cachedResponse;
      }

      return new Response('Offline – Ressource nicht im lokalen Cache verfügbar.', {
        status: 503,
        statusText: 'Service Unavailable',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    })
  );
});
