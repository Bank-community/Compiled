
/* Code Compiler — Production Service Worker (sw.js)
 *
 * Portable relative scoping: works in /compiled_tool2.1/, /Amp_tool/, or any GitHub Pages subpath.
 * - Uses app-specific versioned cache prefix ("code-compiler-shell-") so other repos on the same origin are untouched.
 * - Pre-caches index.html, script.js, manifest.webmanifest, and local PNG icons.
 * - Waits for user-approved SKIP_WAITING message so unsaved editor code is never lost.
 */
'use strict';

const CACHE_PREFIX = 'code-compiler-shell-';
const CACHE_VERSION = 'v3';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;

const SCOPE_URL = self.registration.scope;
const APP_SHELL_HTML = new URL('index.html', SCOPE_URL).href;

const CORE_ASSETS = [
  APP_SHELL_HTML,
  new URL('script.js', SCOPE_URL).href,
  new URL('manifest.webmanifest', SCOPE_URL).href
];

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

const ALLOWED_PATHNAMES = new Set(
  [...CORE_ASSETS, ...OPTIONAL_ICON_ASSETS].map((u) => new URL(u).pathname)
);

function isCacheableResponse(response) {
  return Boolean(
    response &&
    response.ok &&
    response.status === 200 &&
    response.type === 'basic'
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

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

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let reqUrl;
  try {
    reqUrl = new URL(request.url);
  } catch (err) {
    return;
  }

  if (reqUrl.protocol !== 'https:' && reqUrl.protocol !== 'http:') return;
  if (reqUrl.origin !== self.location.origin) return;
  if (!reqUrl.href.startsWith(SCOPE_URL)) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const networkRes = await fetch(request);
          if (isCacheableResponse(networkRes)) {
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

  if (!ALLOWED_PATHNAMES.has(reqUrl.pathname)) return;
  const canonicalUrl = reqUrl.origin + reqUrl.pathname;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cachedRes = await cache.match(canonicalUrl);

      if (cachedRes) {
        event.waitUntil(
          fetch(canonicalUrl)
            .then((freshRes) => {
              if (isCacheableResponse(freshRes)) {
                return cache.put(canonicalUrl, freshRes);
              }
            })
            .catch(() => {})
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