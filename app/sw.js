/* 缓存应用外壳，离线也能开。注意：种子数据不进缓存，缺失时按空库启动 */
const CACHE = 'ledger-v2';
const SHELL = [
  './',
  'index.html',
  'css/app.css',
  'js/db.js',
  'js/store.js',
  'js/sync.js',
  'js/chart.js',
  'js/ui.js',
  'js/app.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // 单个资源失败不要拖垮整次安装
      .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // 种子数据永远走网络，不缓存（换了数据不该读旧的）
  if (url.pathname.endsWith('ledger.json')) return;

  // ⚠️ 代码（html/js/css）必须 network-first。
  // 以前 cache-first + 后台更新：刚发版时刷新一次，浏览器仍然执行**旧缓存的 js**，
  // 要刷第二次才是新的 —— 会让人以为修复没生效（1.3.6.12 的删账 bug 就是这么撞上的）。
  // 现在：网络优先，拿到就回写缓存；断网才用缓存兜底。
  const isCode = req.mode === 'navigate' || /\/(?:$|[^/]*\.(?:js|css|html)$)/.test(url.pathname);
  if (isCode) {
    e.respondWith(
      fetch(req).then((r) => {
        if (r && r.ok) {
          const cp = r.clone();
          caches.open(CACHE).then((c) => c.put(req, cp));
        }
        return r;
      }).catch(() => caches.match(req).then((hit) => hit || caches.match('index.html')))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((r) => {
        if (r && r.ok && r.type === 'basic') {
          const cp = r.clone();
          caches.open(CACHE).then((c) => c.put(req, cp));
        }
        return r;
      }).catch(() => caches.match('index.html'));
    })
  );
});
