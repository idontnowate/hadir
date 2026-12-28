/* حاضر - عامل خدمة صفحة الأستاذ: يحفظ ملفات الموقع في الجهاز لتعمل الصفحة بدون إنترنت */
importScripts('version.js');
const CACHE = `hadir-teacher-${self.HADIR_BUILD}`;
const ASSETS = [
  './', 'index.html', 'projector.html', 'about.html', 'manifest.webmanifest', 'config.js',
  'css/app.css', 'css/about.css',
  'js/app.js', 'js/api.js', 'js/about.js', 'js/demo.js', 'js/demo-data.js', 'js/dept.js', 'js/icons.js', 'js/pwa.js', 'js/projector.js', 'js/qr.js', 'js/remote.js', 'js/sync.js', 'js/idb.js', 'js/xlsx.js',
  'js/ui/store.js', 'js/ui/parts.js', 'js/ui/print.js', 'js/ui/guides.js',
  'js/views/auth.js', 'js/views/shell.js', 'js/views/home.js', 'js/views/section.js', 'js/views/students.js', 'js/views/codes.js', 'js/views/live.js',
  'js/views/reports.js', 'js/views/dept.js', 'js/views/forms.js', 'js/views/settings.js', 'js/views/help.js',
  'js/core/absence.js', 'js/core/dept.js', 'js/core/model.js', 'js/core/evaluator.js', 'js/core/tokens.js', 'js/core/util.js', 'js/core/arabic.js', 'js/core/sha256.js',
  'vendor/vue.global.prod.js', 'vendor/qrcode.js', 'vendor/exceljs.min.js',
  'fonts/cairo-arabic-wght-normal.woff2', 'fonts/cairo-latin-wght-normal.woff2', 'fonts/reem-kufi-arabic-wght-normal.woff2',
  'assets/logo.svg', 'assets/icon-192.png', 'assets/icon-512.png', 'assets/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('hadir-teacher-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

// only this worker's own cache: the student page's worker keeps its own copy of shared files
const fromCache = (req) => caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: true }));

async function cacheFirst(req) {
  const hit = await fromCache(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
  }
  return res;
}

async function networkFirst(req) {
  try {
    const res = await fetch(req, { cache: 'no-store' });
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  } catch (e) {
    const hit = await fromCache(req);
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // the database and anything else outside the site
  const base = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(base)) return;
  const rel = url.pathname.slice(base.length);
  // live data, the student page (it has its own worker) and update checks always go to the network
  if (rel.startsWith('api/') || rel.startsWith('s/') || rel === 's' || rel === 'version.js' || rel === 'sw.js') return;
  if (rel === 'config.js') {
    e.respondWith(networkFirst(req));
    return;
  }
  if (req.mode === 'navigate') {
    const page = rel === '' || rel === 'index.html' ? 'index.html' : rel === 'projector.html' || rel === 'about.html' ? rel : null;
    if (page) e.respondWith(fromCache(new URL(page, self.registration.scope).href).then((hit) => hit || fetch(req)));
    return;
  }
  e.respondWith(cacheFirst(req));
});
