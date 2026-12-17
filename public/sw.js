// Service worker: guarda la "carcasa" de la app para que abra al instante (y sin conexión).
// La música y los datos de las APIs no se cachean aquí.
const VERSION = 'sonora-v4';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/api.js', 'js/player.js', 'js/engine.js', 'js/yt-player.js', 'js/icons.js', 'js/config.js',
  'js/match.js', 'js/net.js', 'js/catalog.js', 'js/resolve.js', 'js/store.js', 'js/sources/local.js', 'js/sources/audius.js',
  'js/sources/archive.js', 'js/sources/youtube.js', 'icon.svg', 'manifest.webmanifest', 'icons/apple-touch-icon.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Mismo origen: responde desde la caché y actualiza en segundo plano (stale-while-revalidate)
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || e.request.headers.has('range')) return;
  e.respondWith(caches.open(VERSION).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
