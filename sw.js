const SHELL_CACHE = 'edh-lite-shell-v1.0.4';
const SYM_CACHE = 'edh-lite-symbols-v1';
const ART_CACHE = 'edh-lite-art-v1';
const MAX_ART_ENTRIES = 350;

const SHELL_FILES = [
  './index.html',
  './staple-roles.js?v=2',
  './offline-engine.js?v=38',
  './manifest.json?v=9',
  './icon.svg?v=8',
  './icon-maskable.svg?v=8',
  './apple-touch-icon.png?v=1'
];

function parseSemVer(v) {
  const m = String(v || '').match(/(\d+(?:\.\d+)*)/);
  if (!m) return [0];
  return m[1].split('.').map((n) => parseInt(n, 10) || 0);
}

function compareSemVer(a, b) {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function isAppShellRequest(url) {
  const p = url.pathname;
  if (url.searchParams.has('_check')) return false;
  if (p.endsWith('-slim.json') || p.endsWith('/meta.json')) return false;
  return (
    p.endsWith('/') ||
    p.endsWith('/index.html') ||
    p.endsWith('/staple-roles.js') ||
    p.endsWith('/offline-engine.js') ||
    p.endsWith('/manifest.json') ||
    p.endsWith('.svg') ||
    p.endsWith('.png') ||
    p.endsWith('.css')
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.allSettled(
        SHELL_FILES.map(async (u) => {
          const freshReq = new Request(u, { cache: 'reload' });
          const res = await fetch(freshReq);
          if (res.ok) await cache.put(u, res);
        })
      )
    )
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => ![SHELL_CACHE, SYM_CACHE, ART_CACHE].includes(k))
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

let artWritesSinceTrim = 0;
async function trimCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxItems) {
    await Promise.all(keys.slice(0, keys.length - maxItems).map((k) => cache.delete(k)));
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.hostname === 'svgs.scryfall.io') {
    event.respondWith(
      caches.open(SYM_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const net = await fetch(req);
        if (net.ok) event.waitUntil(cache.put(req, net.clone()));
        return net;
      })
    );
    return;
  }

  if (url.hostname === 'cards.scryfall.io') {
    event.respondWith(
      caches.open(ART_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const net = await fetch(req);
        if (net.ok) {
          const copy = net.clone();
          event.waitUntil(
            cache.put(req, copy).then(() => {
              artWritesSinceTrim++;
              if (artWritesSinceTrim >= 25) {
                artWritesSinceTrim = 0;
                return trimCache(ART_CACHE, MAX_ART_ENTRIES);
              }
            })
          );
        }
        return net;
      })
    );
    return;
  }

  if (url.origin === self.location.origin && isAppShellRequest(url)) {
    const isManualReload = req.cache === 'reload' || req.headers.get('pragma') === 'no-cache';
    const isHtmlNav = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
    const isBaseIcon = url.pathname.endsWith('/icon.svg') && !url.search;
    const cacheKey = isHtmlNav ? './index.html' : (isBaseIcon ? './icon.svg?v=8' : req);
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached = await cache.match(cacheKey) || (cacheKey !== req ? await cache.match(req) : null);
        const netPromise = fetch(req, { cache: 'no-store' })
          .then(async (net) => {
            if (net.ok) {
              if (isHtmlNav && cached) {
                const oldEtag = cached.headers.get('etag');
                const newEtag = net.headers.get('etag');
                if (!oldEtag || !newEtag || oldEtag !== newEtag) {
                  try {
                    const [oldTxt, newTxt] = await Promise.all([cached.clone().text(), net.clone().text()]);
                    const oldVer = (oldTxt.match(/const\s+APP_SHELL_VERSION\s*=\s*['"]([^'"]+)['"]/) || [])[1] || '';
                    const newVer = (newTxt.match(/const\s+APP_SHELL_VERSION\s*=\s*['"]([^'"]+)['"]/) || [])[1] || '';
                    if (newVer && compareSemVer(newVer, oldVer) > 0) {
                      const clients = await self.clients.matchAll({ type: 'window' });
                      clients.forEach((c) => c.postMessage({ type: 'SHELL_UPDATED', version: newVer }));
                    }
                  } catch (_) {}
                }
              }
              await cache.put(cacheKey, net.clone());
            }
            return net;
          })
          .catch(() => null);

        if (cached && !isManualReload) {
          event.waitUntil(netPromise);
          return cached;
        }
        return (await netPromise) || cached || Response.error();
      })
    );
  }
});
