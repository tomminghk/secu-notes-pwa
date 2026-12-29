'use strict';
/* Offline cache for the app program only. Notes live in IndexedDB and are
   never touched by cache updates. Bump VERSION every release and keep it in
   sync with APP_VERSION in app.js, the version in index.html, and ?v= params.
   Strategy (from expense app v24): program files network-first with
   cache:'no-cache' so GitHub Pages' HTTP cache cannot pin an old version;
   cache is the offline fallback. */
const VERSION = 'v1';
const CACHE = 'secu-notes-' + VERSION;
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=1',
  './i18n.js?v=1',
  './core.js?v=1',
  './fallback.js?v=1',
  './app.js?v=1',
  './vendor/argon2.umd.min.js?v=1',
  './vendor/purify.min.js?v=1',
  './vendor/zip.min.js?v=1',
  './manifest.webmanifest',
  './icons/icon.svg'
];
/* PNG icons are cached best-effort so a missing icon can never block the
   service worker (and therefore offline use) from installing. */
const OPTIONAL_ASSETS = [
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(ASSETS)
      .then(() => Promise.allSettled(OPTIONAL_ASSETS.map(u => c.add(u)))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const isCode = e.request.mode === 'navigate' ||
    /\.(html|js|css|webmanifest)$/.test(url.pathname) || url.pathname.endsWith('/');
  if (isCode) {
    e.respondWith(
      fetch(e.request, { cache: 'no-cache' }).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      }).catch(() => caches.match(e.request, { ignoreSearch: true })
        .then(hit => hit || caches.match('./index.html', { ignoreSearch: true })))
    );
  } else {
    e.respondWith(
      caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
        }
        return res;
      }))
    );
  }
});
