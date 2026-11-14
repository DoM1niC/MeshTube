// MeshTube Web-Push Service Worker: zeigt eingehende Push-Nachrichten als
// System-Notification an und öffnet beim Klick die Ziel-URL (Payload: {kind,
// title, body, url, image?, notificationId?, commentId?} — dasselbe Format wie
// UnifiedPush/FCM an die native App; image ist eine absolute URL, nur bei
// öffentlichen Videos).
// Kommentar-Benachrichtigungen bekommen Aktions-Buttons (Gelesen / Liken), die
// direkt im Worker per API-Call ausgeführt werden — ohne ein Fenster zu öffnen.
// Bewusst minimal, kein Caching/Offline.

// Updates sofort übernehmen (kein Asset-Caching → skipWaiting ist gefahrlos);
// sonst bliebe eine neue SW-Version bis zum Schließen aller Tabs im Wartestand.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = { title: 'MeshTube', body: '', url: '/' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    if (event.data) data.body = event.data.text();
  }

  // Dismiss-Signal: In der Glocke gelesene/gelöschte Benachrichtigungen auch
  // hier schließen (einzeln per notificationId oder alle) — nichts anzeigen.
  if (data.type === 'dismiss') {
    event.waitUntil(
      (async () => {
        const shown = await self.registration.getNotifications();
        for (const n of shown) {
          if (data.all || (data.notificationId && n.data?.notificationId === data.notificationId)) {
            n.close();
          }
        }
        // Offene Tabs informieren → Glocken-Badge aktualisiert ohne Poll-Lag
        const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const win of wins) win.postMessage({ type: 'meshtube-push' });
      })(),
    );
    return;
  }

  // Der Worker hat weder Cookie noch localStorage — die Knöpfe folgen deshalb
  // der Browser-Sprache (wie die Oberfläche ohne gespeicherte Wahl: sonst Englisch)
  const german = (self.navigator.language || '').toLowerCase().startsWith('de');
  const actions = [];
  if (data.notificationId) {
    actions.push({ action: 'read', title: german ? 'Gelesen' : 'Mark as read' });
  }
  if (data.commentId) actions.push({ action: 'like', title: german ? '👍 Liken' : '👍 Like' });
  event.waitUntil(
    (async () => {
      // Offene Tabs sofort informieren → die Glocke aktualisiert ohne Poll-Lag
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const win of wins) win.postMessage({ type: 'meshtube-push' });
      // MeshTube ist gerade fokussiert → keine System-Notification, die
      // Glocke in der Topbar zeigt es ohnehin (Standard-Verhalten à la YouTube).
      if (wins.some((c) => c.focused)) return;
      await self.registration.showNotification(data.title, {
        body: data.body,
        icon: '/favicon.svg',
        ...(data.image ? { image: data.image } : {}),
        // tag = In-App-ID → dedupliziert und macht die Notification gezielt schließbar
        ...(data.notificationId ? { tag: data.notificationId } : {}),
        data: { url: data.url, notificationId: data.notificationId, commentId: data.commentId },
        actions,
      });
    })(),
  );
});

async function markRead(notificationId) {
  if (!notificationId) return;
  await fetch(`/api/v1/notifications/${notificationId}/read`, { method: 'POST' }).catch(() => {});
}

async function likeComment(commentId) {
  if (!commentId) return;
  await fetch(`/api/v1/comments/${commentId}/reaction`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // toggle:false SETZT das Like — der Knopf kennt den Stand nicht und nähme
    // ein schon gesetztes Like sonst wieder zurück
    body: JSON.stringify({ type: 'like', toggle: false }),
  }).catch(() => {});
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, notificationId, commentId } = event.notification.data ?? {};

  // Aktions-Buttons: API-Call im Worker, kein Fenster öffnen
  if (event.action === 'read') {
    event.waitUntil(markRead(notificationId));
    return;
  }
  if (event.action === 'like') {
    event.waitUntil(Promise.all([likeComment(commentId), markRead(notificationId)]));
    return;
  }

  // Klick auf die Notification selbst → Ziel öffnen (vorhandenes Fenster nutzen)
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of all) {
        if ('focus' in client) {
          await client.focus();
          if ('navigate' in client) await client.navigate(url ?? '/');
          return;
        }
      }
      await self.clients.openWindow(url ?? '/');
    })(),
  );
});
