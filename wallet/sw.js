const cacheName = 'point-wallet-__VERSION__';
const assets = __ASSETS__;
self.addEventListener('install', (event) =>
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll(assets))
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith('point-wallet-') && name !== cacheName) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/mock/')
  )
    return;
  const path = event.request.mode === 'navigate' ? '/index.html' : url.pathname;
  if (assets.includes(path))
    event.respondWith(
      caches.open(cacheName).then(async (cache) => (await cache.match(path)) || fetch(event.request)),
    );
});
