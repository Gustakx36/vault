const CACHE = 'vault-v125';
const SHELL = ['/', '/index.html', '/icon.png', '/manifest.json'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Nunca cacheia: streams, API, legendas, auth
  if (url.pathname.startsWith('/stream/') ||
      url.pathname.startsWith('/hls/')    ||
      url.pathname.startsWith('/probe')   ||
      url.pathname.startsWith('/api/')    ||
      url.pathname.startsWith('/subtitle/') ||
      url.pathname.startsWith('/auth/')) {
    return;
  }
  // Network-first para o app shell: sempre pega a versão fresca do servidor
  // (reflete edições na hora) e só cai no cache quando offline.
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
