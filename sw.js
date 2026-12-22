// 有網路就用最新版，沒網路用上次存下的版本。只快取網站程式，不碰遊戲與存檔。
const C = 'gba-app-v1';
const FILES = ['./', 'index.html', 'app.js', 'style.css', 'player.html', 'player.js', 'core/mgba_libretro.js', 'core/mgba_libretro.wasm', 'brickbounce-rom.txt', 'manifest.json', 'icon-180.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const cached = await caches.match(e.request, { ignoreSearch: true });
    // no-cache：每次都問伺服器有沒有新版，沒變就不會重新下載
    const net = fetch(e.request, { cache: 'no-cache' }).then(async r => { if (r.ok) { const c = await caches.open(C); await c.put(e.request, r.clone()); } return r; });
    if (!cached) return net;
    e.waitUntil(net.catch(() => {}));
    // 訊號太弱時最多等 4 秒，就先用手機裡存好的版本
    return Promise.race([net.then(r => r.ok ? r : cached).catch(() => cached), new Promise(r => setTimeout(() => r(cached), 4000))]);
  })());
});
