/* OTATAM service worker: keeps the app shell available offline. Trips themselves live in local storage. */
/* Asset version: must match the ?v= on every page. Bump this one number; the cache name and precache list follow it. */
const V = 68;
const CACHE = 'otatam-shell-v' + V;
const SHELL = ['/app', ...['otatam.css', 'app.css', 'i18n.js', 'core.js', 'calendar.js', 'map.js', 'destinations.js', 'app.js', 'trip.js'].map(f => `/assets/${f}?v=${V}`), '/otatam-logo.webp', '/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/_vercel/')) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(r => { if (r.ok && r.headers.get('content-type')?.includes('text/html') && (url.pathname === '/app' || url.pathname.startsWith('/app/') || url.pathname.startsWith('/t/'))) { const copy = r.clone(); caches.open(CACHE).then(c => c.put('/app', copy)); } return r; })
      .catch(() => caches.match(url.pathname.startsWith('/t/') || url.pathname.startsWith('/app') ? '/app' : req).then(r => r || caches.match('/app'))));
    return;
  }
  e.respondWith(caches.match(req).then(hit => {
    const net = fetch(req).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return r; }).catch(() => hit);
    return hit || net;
  }));
});
