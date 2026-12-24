// The build inserts a content hash and the complete app shell list.
const SHELL = new URL('./', self.location).href;
const CACHE_PREFIX = `keyring-shell:${SHELL}:`;
const CACHE = CACHE_PREFIX + '__BUILD_VERSION__';
const ASSETS = new Set([SHELL, ...__BUILD_ASSETS__.map((path) => new URL(path, SHELL).href)]);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(
    [...ASSETS].map((url) => new Request(url, { cache: 'reload', redirect: 'error' }))
  )));
});

// The app asks for activation only when no save is pending (see "Update ready").
self.addEventListener('message', (event) => { if (event.data === 'skip-waiting') self.skipWaiting(); });

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE)
      .map((key) => caches.delete(key)));
  })());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const isShell = event.request.mode === 'navigate' && url.href.split(/[?#]/, 1)[0] === SHELL;
  if (isShell || ASSETS.has(url.href)) {
    event.respondWith(caches.open(CACHE).then((cache) => cache.match(isShell ? SHELL : url.href))
      .then((cached) => cached || fetch(event.request)));
  }
});
