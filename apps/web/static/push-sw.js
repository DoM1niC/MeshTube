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

  // Beschriftung der Knöpfe: Der Server schickt sie in der Sprache des Kontos
  // mit (readLabel/likeLabel). Ein älterer Server tut das nicht — der Worker hat
  // weder Cookie noch localStorage, dann bleibt nur die Browser-Sprache.
  const german = (self.navigator.language || '').toLowerCase().startsWith('de');
  const actions = [];
  if (data.notificationId) {
    actions.push({
      action: 'read',
      title: data.readLabel || (german ? 'Gelesen' : 'Mark as read'),
    });
  }
  if (data.commentId) {
    actions.push({ action: 'like', title: `👍 ${data.likeLabel || (german ? 'Liken' : 'Like')}` });
  }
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
  event.waitUntil(openTarget(url ?? '/'));
});

/**
 * Die Seite selbst navigieren lassen (#lib/pushNavigate.ts, SvelteKit-`goto`):
 * Ein `client.navigate()` lädt den Tab NEU — laufende Uploads, Miniplayer und
 * Watch Party wären weg. Antwortet die Seite nicht (alter Stand im Tab, noch
 * nicht hydratisiert), gilt das als „nicht übernommen".
 */
function askClientToNavigate(client, target) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 400);
    channel.port1.onmessage = () => {
      clearTimeout(timer);
      resolve(true);
    };
    try {
      client.postMessage({ type: 'meshtube-navigate', url: target }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

async function openTarget(url) {
  let target;
  try {
    target = new URL(url, self.location.origin);
  } catch {
    target = new URL('/', self.location.origin);
  }
  // Nur eigene Seiten in ein vorhandenes Fenster — alles andere in ein neues
  const own = target.origin === self.location.origin;
  const path = target.pathname + target.search + target.hash;
  try {
    const all = own
      ? await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      : [];
    // Zeigt ein Fenster das Ziel schon? Dann nur nach vorn holen.
    const showing = all.find((c) => c.url === target.href);
    if (showing) {
      await showing.focus();
      return;
    }
    // Sonst das Fenster, das der Nutzer zuletzt vor sich hatte
    const client =
      all.find((c) => c.focused) ?? all.find((c) => c.visibilityState === 'visible') ?? all[0];
    if (client) {
      // Sofort nach vorn — das Recht dazu gilt nur kurz nach dem Klick
      await client.focus().catch(() => {});
      if (await askClientToNavigate(client, path)) return;
      // navigate() lehnt bei Fenstern ab, die dieser Worker nicht kontrolliert
      const moved = await client.navigate(target.href).catch(() => null);
      if (moved) {
        await moved.focus().catch(() => {});
        return;
      }
    }
  } catch {
    /* unten: neues Fenster */
  }
  await self.clients.openWindow(target.href);
}
