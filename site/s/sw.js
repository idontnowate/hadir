/*
 * حاضر - عامل خدمة صفحة الطالب.
 * يحفظ ملفات الصفحة في الهاتف لتفتح بدون إنترنت، ويرسل التسجيلات المحفوظة في الخلفية عند عودة الاتصال
 * (Background Sync) حتى لو أغلق الطالب الصفحة.
 */
importScripts('../version.js', 'outbox.js');
const CACHE = `hadir-student-v3-${self.HADIR_BUILD}`; // v3: the pages with personal codes
const ASSETS = [
  './', 'index.html', 'student.css', 'student.js', 'demo.js', 'icons.js', 'outbox.js', 'scanner.js', 'qr-worker.js', 'manifest.webmanifest',
  '../config.js', '../js/core/absence.js', '../js/demo-data.js', '../vendor/jsQR.min.js',
  '../fonts/cairo-arabic-wght-normal.woff2', '../fonts/cairo-latin-wght-normal.woff2', '../fonts/reem-kufi-arabic-wght-normal.woff2',
  '../assets/logo.svg', '../assets/icon-192.png', '../assets/icon-512.png', '../assets/icon-maskable-512.png', '../assets/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()), // the page keeps no state that an update could break
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const old = (await caches.keys()).filter((k) => k.startsWith('hadir-student-') && k !== CACHE);
    for (const k of old) await caches.delete(k);
    await self.clients.claim();
    if (old.some((k) => !k.startsWith('hadir-student-v3-'))) await reopenPages();
  })());
});

/**
 * Pages from before the personal codes are open from the old copy, where nobody can sign in any more: open them again.
 * The address keeps the attendance code it was opened with. Not awaited: the page is served only when this worker is active.
 */
async function reopenPages() {
  for (const c of await self.clients.matchAll({ type: 'window' })) {
    const url = new URL(c.url);
    url.search = '?v=3'; // the same address with another # would not load the page again
    c.navigate(url.href).catch(() => {});
  }
}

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

/** The site's settings: fresh when the network answers quickly, otherwise the saved copy. */
async function networkFirst(req) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const res = await fetch(req, { cache: 'no-store', signal: ctrl.signal });
    if (res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      return res;
    }
    return (await fromCache(req)) || res;
  } catch (e) {
    const hit = await fromCache(req);
    if (hit) return hit;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // the database is always reached directly
  const scope = new URL(self.registration.scope);
  const site = new URL('../', scope).pathname;
  if (url.pathname === site + 'config.js') {
    e.respondWith(networkFirst(req));
    return;
  }
  if (req.mode === 'navigate') {
    // the page opens from the phone even without internet (the code is in the part after #, never sent to the server)
    if (url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html') {
      e.respondWith(fromCache(new URL('index.html', scope).href).then((hit) => hit || fetch(req)));
    }
    return;
  }
  if (url.pathname.startsWith(site + 'api/') || url.pathname.endsWith('/sw.js') || url.pathname.endsWith('/version.js')) return;
  const mine = ASSETS.some((a) => new URL(a, scope).pathname === url.pathname);
  if (mine) e.respondWith(cacheFirst(req));
});

async function tellPages(r) {
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const c of list) c.postMessage({ type: 'outbox', changed: r.changed.length, queued: r.queued, results: r.results });
}

self.addEventListener('sync', (e) => {
  if (e.tag !== 'hadir-outbox') return;
  e.waitUntil((async () => {
    const r = await self.HadirOutbox.flush();
    if (r.changed.length || r.account) await tellPages(r);
    // no connection yet, the page is still sending, or nobody can sign in yet: the browser tries again later
    if (r.offline || r.sending || r.later) throw new Error('retry later');
  })());
});
