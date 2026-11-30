const CACHE_NAME = 'crescent-owner-pwa-v1';
const OWNER_SHELL_ASSETS = [
  '/owner-manifest.webmanifest',
  '/owner-icon-192.png',
  '/owner-icon-512.png',
  '/owner-icon-maskable-512.png',
  '/owner-apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(OWNER_SHELL_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) {
    return;
  }

  if (OWNER_SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  if (req.mode === 'navigate' && (url.pathname === '/owner' || url.pathname.startsWith('/owner/'))) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/owner', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/owner'))
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {
    title: 'New CRESCENT Order',
    body: 'A customer submitted a new CRESCENT order.',
    tag: 'crescent-order-' + Date.now(),
    url: '/owner',
    orderId: '',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      data = {
        title: parsed.title || data.title,
        body: parsed.body || data.body,
        tag: parsed.tag || (parsed.orderId ? 'order-' + parsed.orderId : data.tag),
        url: parsed.url || (parsed.orderId ? '/owner?orderId=' + encodeURIComponent(parsed.orderId) : '/owner'),
        orderId: parsed.orderId || '',
      };
    } catch {
      const txt = event.data.text();
      if (txt) data.body = txt;
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/owner-icon-192.png',
      badge: '/owner-icon-192.png',
      tag: data.tag,
      renotify: false,
      vibrate: [150, 80, 150],
      data: {
        url: data.url,
        orderId: data.orderId,
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || '/owner';
  const orderId = (event.notification.data && event.notification.data.orderId) || '';
  const targetUrl = new URL(rawUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        try {
          const clientPath = new URL(client.url).pathname;
          if (clientPath === '/owner' || clientPath.startsWith('/owner/')) {
            client.postMessage({ type: 'OPEN_ORDER', orderId, url: targetUrl });
            if ('navigate' in client && typeof client.navigate === 'function') {
              return client.navigate(targetUrl).then((navigated) => (navigated || client).focus()).catch(() => client.focus());
            }
            return client.focus();
          }
        } catch {
          // continue checking other windows
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
