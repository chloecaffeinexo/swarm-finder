// Swarm Finder's alert service worker. The page owns the checking: watchlists
// live in the browser, the page fetches the catalogue and history while it is
// open, and this worker only displays what the page asks it to. No push
// server, no accounts, nothing leaves the browser.
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'notify' || !Array.isArray(data.notifications)) return;
  for (const n of data.notifications) {
    self.registration.showNotification(n.title, {
      body: n.body,
      tag: n.tag,
      icon: '/favicon.png',
      data: n.data || {}
    });
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url;
  event.waitUntil(self.clients.openWindow(url || '/'));
});
