const cacheName = 'point-wallet-__VERSION__';
const assets = __ASSETS__;
// A failed precache must leave the active worker intact. Let the browser wait
// for its last tab to close before replacing any lazy chunks used by that tab.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(assets)));
});
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys().catch(() => []))
        if (name.startsWith('point-wallet-') && name !== cacheName)
          await caches.delete(name).catch(() => false);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/mock/') ||
    url.pathname.startsWith('/api/')
  )
    return;
  const path = event.request.mode === 'navigate' ? '/index.html' : url.pathname;
  if (assets.includes(path))
    event.respondWith(
      caches
        .open(cacheName)
        .then((cache) => cache.match(path))
        .catch(() => undefined)
        .then((cached) => cached || fetch(event.request)),
    );
});
