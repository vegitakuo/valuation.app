// App 外殼快取（離線可開）；/api 一律走網路，不快取
const CACHE = 'valuation-shell-v13';
const SHELL = ['/', '/index.html', '/styles.css', '/manifest.webmanifest', '/icon.svg', '/icon-192.png',
  '/js/app.js', '/js/api.js', '/js/calc.js', '/js/charts.js', '/js/crypto.js', '/js/idb.js', '/js/jp.js', '/js/jpdiff.js', '/js/jpview.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/cdn-cgi/')) return;
  if (e.request.method !== 'GET') return;
  // 網路優先：有網路時取最新版並更新快取；Access 導向登入頁時不寫入快取
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok && !r.redirected && r.type === 'basic') {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return r;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html')))
  );
});
