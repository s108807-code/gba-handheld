// 有網路就用最新版，沒網路用上次存下的版本。只快取網站程式，不碰遊戲與存檔。
const C = 'gba-app-v1';
const FILES = ['./', 'index.html', 'app.js', 'style.css', 'player.html', 'player.js', 'core/mgba_libretro.js', 'core/mgba_libretro.wasm', 'brickbounce-rom.txt', 'manifest.json', 'icon-180.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); caches.open(C).then(c => c.put(e.request, k)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
