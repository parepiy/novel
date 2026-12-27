/* ห้องสมุดนิยาย — service worker

   - Navigations (opening the app): network-first with a 3.5 s timeout, then the
     cached page. Fresh code on every online launch, and still opens offline /
     on a slow network (no more "A problem repeatedly occurred"). A slow answer
     still lands in the cache, so the next launch has the new version.
   - Cover pictures (this site's and other sites'): shown straight from their own
     cache (IMG) and refreshed in the background. That cache is kept across
     deploys and holds at most IMG_MAX pictures (the longest unseen go first).
   - Apps Script replies (they hold your notes) are never cached.
   - Everything else (the Sheet CSV, …): network-first with a cache fallback. */
const CACHE = 'novel-v60';
const IMG = 'novel-img-v1';   // covers: NOT tied to the app version, so a deploy keeps them
const IMG_MAX = 400;          // ≈ 10–20 MB: every small cover + the other sites' covers you see
const SCOPE = self.registration.scope, SM = SCOPE + 'covers-sm/';   // small covers: covers-sm/<original>.webp
const SHELL = ['./index.html', './manifest.json'];   // './' is served from './index.html'

self.addEventListener('install', e => {
  self.skipWaiting();
  // no-cache: past the browser's HTTP cache (GitHub Pages lets it keep a file for 10 min)
  e.waitUntil(caches.open(CACHE).then(c => Promise.allSettled(SHELL.map(u => c.add(new Request(u, { cache: 'no-cache' }))))));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== IMG).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;

  /* App-shell navigations: network-first with a short timeout, falling back
     to cache. This loads freshly-deployed code on every online launch while
     still opening instantly (from cache) when offline or on a slow network. */
  // only the app's own page ('./', './index.html', './?url=…' from sharing); opening another
  // file of this site in a tab (an image, Code.gs) must not replace the stored app page
  if (req.mode === 'navigate' && /\/(index\.html)?$/.test(new URL(req.url).pathname)) {
    const netP = fetch(req, { cache: 'no-cache' });
    // a good answer is stored even when it comes after the 3.5 s timeout (the page shown was the cached one)
    e.waitUntil(netP.then(res => {
      if (!res.ok) return;
      const copy = res.clone();
      return caches.open(CACHE).then(c => c.put('./index.html', copy));
    }).catch(() => {}));
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const net = await Promise.race([
          netP,
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500))
        ]);
        if (net && net.ok) return net;
        throw new Error('bad status');
      } catch (_) {
        const cached = (await cache.match('./index.html')) || (await cache.match('./'));
        return cached || new Response(
          '<h1>ออฟไลน์</h1><p>เชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่</p>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }
    })());
    return;
  }

  const url = new URL(req.url);
  /* Apps Script (your library with notes, reminders, …): straight to the network, never stored. */
  if (/(^|\.)script\.google(usercontent)?\.com$/.test(url.hostname)) return;
  /* GitHub's API (⏰ is the reminder sender running?): always fresh, never stored. */
  if (url.hostname === 'api.github.com') return;

  /* Pictures (covers from this site, raw.githubusercontent, Drive, ReadAWrite, Wattpad …):
     from the cover cache at once, refreshed in the background. Another site's picture comes
     back "opaque" (status 0, unreadable) — it's stored as it is, the <img> can still show it. */
  if (req.destination === 'image') {
    e.respondWith(caches.open(IMG).then(c => c.match(req).then(hit => {
      const net = fetch(req).then(res => res.status === 404 && req.url.startsWith(SM)
        // no small copy of this cover yet (added after the last covers-sm run): the original instead,
        // so the page needn't ask again (its own fallback covFb is still there when no SW runs)
        ? fetch(SCOPE + req.url.slice(SM.length).replace(/\.webp$/, '')) : res).then(res => {
        if (res && (res.ok || res.type === 'opaque')) {
          const copy = res.clone();
          e.waitUntil(c.put(req, copy).then(() => imgTrim(c)).catch(() => {}));
        }
        return res;
      });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    })));
    return;
  }

  /* Everything else (the Sheet CSV, …): network-first, cache fallback. */
  e.respondWith(
    fetch(req).then(res => {
      if (res && res.ok) {
        const clone = res.clone();
        caches.open(CACHE).then(c => c.put(req, clone));
      }
      return res;
    }).catch(() => caches.match(req).then(r => r || Response.error()))
  );
});

/* Keep IMG at IMG_MAX pictures. A picture is stored again each time it's shown (above), which
   moves it to the end of the list, so the ones first in line are the longest unseen. */
let trimming = null, trimAgain = false;
function imgTrim(c) {
  if (trimming) { trimAgain = true; return trimming; }   // pictures stored meanwhile: one more round after this one
  trimming = (async () => {
    do {
      trimAgain = false;
      const keys = await c.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - IMG_MAX)).map(k => c.delete(k)));
    } while (trimAgain);
  })().finally(() => { trimming = null; });
  return trimming;
}

/* ===== PUSH NOTIFICATIONS (reading reminders) ===== */
self.addEventListener('push', e => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; }
  catch (_) { data = { title: 'ถึงเวลาอ่านนิยาย 📖', body: e.data ? e.data.text() : '' }; }
  const title = data.title || 'ถึงเวลาอ่านนิยาย 📖';
  const options = {
    body: data.body || '',
    data: { url: data.url || './' },
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: data.tag || ('novel-' + Date.now()),
    renotify: false   // the same reminder sent twice (a retry) replaces the first one quietly
  };
  e.waitUntil(self.registration.showNotification(title, options));
});

/* The browser replaced this device's push subscription (it expired or was renewed):
   subscribe again with the same key and tell any open page, which saves it on the server.
   The secret is not available here, so if no page is open, the page notices the new
   subscription the next time the app opens (pushResync in index.html) and saves it then. */
self.addEventListener('pushsubscriptionchange', e => {
  e.waitUntil((async () => {
    let sub = e.newSubscription || await self.registration.pushManager.getSubscription();
    const key = e.oldSubscription && e.oldSubscription.options && e.oldSubscription.options.applicationServerKey;
    if (!sub && key) sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => null);
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    pages.forEach(c => c.postMessage({ type: 'pushsubchange' }));
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const c of list) {
        if ('focus' in c) { try { c.navigate(url); } catch (_) {} return c.focus(); }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    })
  );
});
