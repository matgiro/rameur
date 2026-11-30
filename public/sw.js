// Cache de l'interface pour un démarrage rapide ; l'API passe toujours par le réseau
const CACHE = 'rameur-v16';
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'ftms.js', 'workout.js', 'overlay.js', 'native.js', 'charts.js', 'voice.js', 'manifest.json', 'icon.svg', 'icon-192.png'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS))));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
));
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).pathname.includes('/api/')) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
