// Push im Browser aktivieren/deaktivieren: Service Worker (/push-sw.js) +
// PushManager mit VAPID-Key, die Subscription (endpoint + Schlüssel) wird als
// kind='webpush' am Server registriert. Die native Android-App meldet ihre
// Push-Endpunkte selbst über die REST-API an — mit dieser Seite hat sie nichts zu tun.
import { apiFetch } from '#lib/api.ts';

import { t } from '#lib/i18n/index.svelte.ts';
export interface PushStatus {
  /** Browser kann Push (Service Worker + PushManager + Notification vorhanden) */
  supported: boolean;
  /** Auf diesem Gerät aktiv (Subscription existiert und ist am Server registriert) */
  active: boolean;
}

function webPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

// base64url (VAPID-Key) → Uint8Array für PushManager.subscribe
function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function currentWebSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration('/push-sw.js');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

async function serverHasEndpoint(endpoint: string): Promise<boolean> {
  try {
    const res = await apiFetch(
      `/api/v1/push/subscriptions/status?endpoint=${encodeURIComponent(endpoint)}`,
    );
    if (!res.ok) return false;
    return ((await res.json()) as { active: boolean }).active;
  } catch {
    return false;
  }
}

export async function getPushStatus(): Promise<PushStatus> {
  if (!webPushSupported()) return { supported: false, active: false };
  const sub = await currentWebSubscription();
  if (!sub) return { supported: true, active: false };
  return { supported: true, active: await serverHasEndpoint(sub.endpoint) };
}

/**
 * Push in diesem Browser aktivieren. Wirft einen Error mit übersetzter Meldung
 * (Toast), wenn der Browser es nicht kann, der Nutzer ablehnt oder der Server
 * die Subscription nicht annimmt.
 */
export async function enablePush(): Promise<void> {
  if (!webPushSupported()) {
    throw new Error(t('settings.pushUnsupported'));
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(t('settings.pushBlocked'));
  }

  const keyRes = await apiFetch('/api/v1/push/vapid-public-key');
  if (!keyRes.ok) throw new Error(t('settings.pushConfigUnavailable'));
  const { publicKey } = (await keyRes.json()) as { publicKey: string };

  const reg = await navigator.serviceWorker.register('/push-sw.js');
  await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
    }));

  const json = sub.toJSON();
  const res = await apiFetch('/api/v1/push/subscriptions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'webpush',
      endpoint: sub.endpoint,
      keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
    }),
  });
  if (!res.ok) {
    await sub.unsubscribe().catch(() => {});
    throw new Error(t('settings.pushServerFailed'));
  }
}

/** Push in diesem Browser deaktivieren (Server-Subscription + lokale Registrierung). */
export async function disablePush(): Promise<void> {
  const sub = await currentWebSubscription();
  if (!sub) return;
  await apiFetch('/api/v1/push/subscriptions', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: sub.endpoint }),
  }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
