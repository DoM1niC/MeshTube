// MeshTube Web-Push Service Worker: zeigt eingehende Push-Nachrichten als
// System-Notification an und öffnet beim Klick die Ziel-URL (Payload: {title,
// body, url} — dasselbe Format wie UnifiedPush/FCM). Bewusst minimal, kein
// Caching/Offline — nur für Push registriert (Registrierung in $lib/push.ts).
self.addEventListener('push', (event) => {
  let data = { title: 'MeshTube', body: '', url: '/' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    if (event.data) data.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/favicon.svg',
      data: { url: data.url },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url ?? '/';
  event.waitUntil(
    (async () => {
      const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Offenes MeshTube-Fenster wiederverwenden, sonst neues öffnen
      for (const client of all) {
        if ('focus' in client) {
          await client.focus();
          if ('navigate' in client) await client.navigate(url);
          return;
        }
      }
      await clients.openWindow(url);
    })(),
  );
});
