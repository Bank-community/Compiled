
/* Code Compiler — Production Service Worker (sw.js)
 *
 * Hosting Scope: /Amp_tool/ (GitHub Pages)
 * Security & Reliability Guarantees:
 * - Uses an app-specific versioned cache prefix ("code-compiler-shell-") so
 *   unrelated apps hosted on the same GitHub Pages origin are NEVER touched.
 * - Pre-caches strictly allowlisted local app-shell files; prevents cache poisoning.
 * - Never caches user-generated Blob downloads, cross-origin requests, or non-GET calls.
 * - Does NOT auto-force skipWaiting() during install; waits for user-approved
 *   "SKIP_WAITING" message from scriptC.js so unsaved editor code is never lost.
 */
'use strict';

const CACHE_PREFIX = 'code-compiler-shell-';
const CACHE_VERSION = 'v1';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;

// Dynamically derive exact base scope (e.g. "https://bank-community.github.io/Amp_tool/")
const SCOPE_URL = self.registration.scope;
const APP_SHELL_HTML = new URL('compiled.html', SCOPE_URL).href;

// Essential files that MUST be cached for offline startup
const CORE_ASSETS = [
  APP_SHELL_HTML,
  new URL('scriptC.js', SCOPE_URL).href,
  new URL('manifest.webmanifest', SCOPE_URL).href
];

// Local PWA icon assets (cached gracefully so missing icons never block SW install)
const OPTIONAL_ICON_ASSETS = [
  'icons/icon-48.png',
  'icons/icon-72.png',
  'icons/icon-96.png',
  'icons/icon-128.png',
  'icons/icon-144.png',
  'icons/icon-152.png',
  'icons/icon-192.png',
  'icons/icon-256.png',
  'icons/icon-384.png',
  'icons/icon-512.png',
  'icons/icon-maskable-192.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png'
].map((rel) => new URL(rel, SCOPE_URL).href);

// Strict allowlist of same-origin pathnames eligible for runtime cache storage
const ALLOWED_PATHNAMES = new Set(
  [...CORE_ASSETS, ...OPTIONAL_ICON_ASSETS].map((u) => new URL(u).pathname)
);

/**
 * Helper: Only cache valid, same-origin HTTP 200 responses.
 */
function isCacheableResponse(response) {
  return Boolean(
    response &&
    response.ok &&
    response.status === 200 &&
    response.type === 'basic'
  );
}

/* ==========================================================================
   INSTALL — Pre-cache core app shell + gracefully pre-cache local icons
   ========================================================================== */
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      // 1. Atomic core app-shell cache (bypasses stale HTTP cache during SW update)
      await Promise.all(
        CORE_ASSETS.map(async (assetUrl) => {
          const req = new Request(assetUrl, { cache: 'reload' });
          const res = await fetch(req);
          if (!isCacheableResponse(res)) {
            throw new Error('Failed to cache core asset: ' + assetUrl);
          }
          await cache.put(assetUrl, res);
        })
      );

      // 2. Best-effort local icon caching (won't break SW install if icons are uploaded later)
      await Promise.allSettled(
        OPTIONAL_ICON_ASSETS.map(async (iconUrl) => {
          const res = await fetch(iconUrl, { cache: 'reload' });
          if (isCacheableResponse(res)) {
            await cache.put(iconUrl, res);
          }
        })
      );
    })()
  );
});

/* ==========================================================================
   ACTIVATE — Remove ONLY obsolete caches belonging to Code Compiler
   ========================================================================== */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      );
      await self.clients.claim();
    })()
  );
});

/* ==========================================================================
   MESSAGE — Controlled update activation (zero unexpected reloads)
   ========================================================================== */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/* ==========================================================================
   FETCH — Safe offline app-shell delivery with cache-poisoning protection
   ========================================================================== */
self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Ignore non-GET methods (POST, PUT, etc.)
  if (request.method !== 'GET') return;

  let reqUrl;
  try {
    reqUrl = new URL(request.url);
  } catch (err) {
    return;
  }

  // Strictly ignore non-HTTP(S) schemes (blob:, data:, chrome-extension:) and cross-origin URLs
  if (reqUrl.protocol !== 'https:' && reqUrl.protocol !== 'http:') return;
  if (reqUrl.origin !== self.location.origin) return;
  if (!reqUrl.href.startsWith(SCOPE_URL)) return;

  // 1. Navigation requests (opening / refreshing the app)
  // Network-first when online so fresh HTML is fetched; instant offline fallback to cached compiled.html
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkRes = await fetch(request);
          if (isCacheableResponse(networkRes) && reqUrl.pathname === new URL(APP_SHELL_HTML).pathname) {
            cache.put(APP_SHELL_HTML, networkRes.clone());
          }
          return networkRes;
        } catch (err) {
          const cachedHtml = await cache.match(APP_SHELL_HTML);
          if (cachedHtml) return cachedHtml;
          return new Response('Code Compiler is offline. Connect once to cache the application.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        }
      })()
    );
    return;
  }

  // 2. Allowlisted static app-shell assets & local icons (Cache-first with background refresh)
  if (!ALLOWED_PATHNAMES.has(reqUrl.pathname)) return;

  const canonicalUrl = reqUrl.origin + reqUrl.pathname;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cachedRes = await cache.match(canonicalUrl);

      if (cachedRes) {
        // Silently revalidate in the background when online
        event.waitUntil(
          fetch(canonicalUrl)
            .then((freshRes) => {
              if (isCacheableResponse(freshRes)) {
                return cache.put(canonicalUrl, freshRes);
              }
            })
            .catch(() => {
              // Offline — ignore background refresh error
            })
        );
        return cachedRes;
      }

      try {
        const networkRes = await fetch(request);
        if (isCacheableResponse(networkRes)) {
          cache.put(canonicalUrl, networkRes.clone());
        }
        return networkRes;
      } catch (err) {
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })()
  );
});
