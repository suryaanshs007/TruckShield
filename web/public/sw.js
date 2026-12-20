// Minimal offline shell for the phone PWA: caches the app shell and map data; live data always
// comes from the local bridge and is never served from cache.
const CACHE = 'truckshield-phone-v1';
const SHELL = ['/phone.html', '/manifest.webmanifest', '/icons/icon.svg', '/data/route.json', '/data/context.geojson'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.pathname.startsWith('/mqtt') || u.pathname.startsWith('/engine') || u.pathname.startsWith('/server')) return;
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
