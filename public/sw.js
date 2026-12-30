// Swarm Finder's offline-resilient service worker.
// 1. Displays browser watchlist alerts requested by open pages (no push server).
// 2. Caches verified saved edition assets (HTML, content-hashed search index,
//    model shards, and status) so the browser remains functional offline after
//    loading verified saved data.

const CACHE_NAME = 'swarm-finder-edition-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('swarm-finder-edition-') && k !== CACHE_NAME).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Content-hashed search assets and model shards: cache-first
  if (url.pathname.startsWith('/data/search-index.') || url.pathname.startsWith('/assets/search-runtime.') || url.pathname.startsWith('/assets/saved-search.') || url.pathname.startsWith('/assets/edition-page.') || url.pathname.startsWith('/assets/edition-icon.')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // Versioned shards are immutable; legacy unversioned shards must be refreshed.
  if (url.pathname.startsWith('/data/models/')) {
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      if (url.searchParams.has('edition')) {
        const cached = await cache.match(req);
        if (cached) return cached;
      }
      try {
        const res = await fetch(req);
        if (res.ok) await cache.put(req, res.clone());
        return res;
      } catch {
        return (await cache.match(req)) || new Response('Offline', {status:503});
      }
    }));
    return;
  }

  // Static pages & saved JSON views: network-first with offline cache fallback
  if (url.pathname === '/' || ['/sources/', '/worth-saving/', '/docs/', '/privacy/'].includes(url.pathname) || url.pathname === '/popular/' || url.pathname === '/at-risk/' || url.pathname.startsWith('/data/') || url.pathname.startsWith('/model/') || url.pathname.startsWith('/exports/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const res = await fetch(req);
          if (res.ok) cache.put(req, res.clone());
          return res;
        } catch {
          const cached = await cache.match(req);
          if (cached) return cached;
          if (req.mode === 'navigate' && ['/', '/popular/', '/at-risk/'].includes(url.pathname)) {
            const savedPage = await cache.match(url.origin + url.pathname);
            if (savedPage) return savedPage;
          }
          return new Response('Offline: saved edition data not yet cached for this route.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
      }),
    );
  }
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data?.type === 'cache-saved-search' && Array.isArray(data.urls)) {
    event.waitUntil(caches.open(CACHE_NAME).then(async cache => {
      for (const value of data.urls) {
        try {
          const url = new URL(value, self.location.origin);
          if (url.origin !== self.location.origin) continue;
          if (url.pathname.startsWith('/assets/') && await cache.match(url.href)) continue;
          const res = await fetch(url.href);
          if (res.ok) await cache.put(url.href, res);
        } catch { /* Existing cached data remains available offline. */ }
      }
    }));
    return;
  }
  if (!data || data.type !== 'notify' || !Array.isArray(data.notifications)) return;
  for (const n of data.notifications) {
    self.registration.showNotification(n.title, {
      body: n.body,
      tag: n.tag,
      icon: '/favicon.png',
      data: n.data || {},
    });
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url;
  event.waitUntil(self.clients.openWindow(url || '/'));
});
