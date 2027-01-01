/* Shows messages while the page is closed. It keeps nothing and answers no requests. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => {
  let news = {};
  try { news = event.data.json(); } catch { /* A message without a text still says that something happened. */ }
  event.waitUntil(self.registration.showNotification(String(news.title || 'LM Code'), {
    body: String(news.body || ''), icon: '/icon.png', badge: '/icon.png', tag: String(news.thread || 'lmcode'), renotify: true, data: { thread: news.thread || '' },
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const thread = event.notification.data && event.notification.data.thread;
  const path = thread ? `/#/t/${encodeURIComponent(thread)}` : '/';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async pages => {
    const page = pages[0];
    if (!page) return self.clients.openWindow(path);
    await page.focus();
    return page.navigate(path);
  }));
});
