const CACHE = 'statesync-shell-v3';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', (event) => event.waitUntil(
  caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith('statesync-shell-') && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()),
));
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws' || request.method !== 'GET') return;
  event.respondWith(caches.open(CACHE).then((cache) => {
    if (request.mode === 'navigate') {
      return fetch(request).then((response) => {
        if (response.ok) void cache.put('/', response.clone());
        return response;
      }).catch(() => cache.match('/'));
    }
    return cache.match(request).then((cached) => cached ?? fetch(request).then((response) => {
      if (response.ok && url.origin === self.location.origin) void cache.put(request, response.clone());
      return response;
    }).catch(() => cache.match('/')));
  }));
});
