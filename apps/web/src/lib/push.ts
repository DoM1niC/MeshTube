// Push aktivieren/deaktivieren — ein API für beide Welten:
//  - Browser (Web): Service Worker (/push-sw.js) + PushManager mit VAPID-Key,
//    Subscription (endpoint + Schlüssel) wird als kind='webpush' registriert.
//  - App (Capacitor): native UnifiedPush-Registrierung (Distributor, z. B. ntfy);
//    der Endpoint kommt als 'meshtube:push-endpoint'-Event und wird von
//    initAppBridge als kind='unifiedpush' registriert.
import { apiFetch, isApp } from '$lib/api';
import {
  nativeGetPushEndpoint,
  nativePushCapabilities,
  nativeRegisterFcm,
  nativeRegisterPush,
  nativeUnregisterPush,
} from '$lib/native';

export interface PushStatus {
  /** Gerät/Browser kann Push (API vorhanden bzw. App) */
  supported: boolean;
  /** Auf diesem Gerät aktiv (Subscription existiert und ist am Server registriert) */
  active: boolean;
}

// Zustellweg in der App: FCM (Firebase) oder UnifiedPush (Distributor wie ntfy).
export type PushMethod = 'fcm' | 'unifiedpush';
const PUSH_METHOD_KEY = 'mt_push_method';

/** Vom Nutzer gewählter Zustellweg (Default FCM). */
export function getPreferredPushMethod(): PushMethod {
  try {
    return localStorage.getItem(PUSH_METHOD_KEY) === 'unifiedpush' ? 'unifiedpush' : 'fcm';
  } catch {
    return 'fcm';
  }
}

export function setPreferredPushMethod(method: PushMethod): void {
  try {
    localStorage.setItem(PUSH_METHOD_KEY, method);
  } catch {
    /* localStorage nicht verfügbar */
  }
}

/**
 * Welche Zustellwege bietet dieses Gerät? Nur in der App relevant; im Browser
 * gibt es Web-Push (kein FCM/UnifiedPush-Wahl). Wird für die Auswahl in den
 * Einstellungen genutzt — die Auswahl erscheint nur, wenn BEIDE verfügbar sind.
 */
export async function getPushCapabilities(): Promise<{ fcm: boolean; unifiedpush: boolean }> {
  if (!isApp()) return { fcm: false, unifiedpush: false };
  return nativePushCapabilities();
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
  if (isApp()) {
    const endpoint = await nativeGetPushEndpoint();
    if (!endpoint) return { supported: true, active: false };
    return { supported: true, active: await serverHasEndpoint(endpoint) };
  }
  if (!webPushSupported()) return { supported: false, active: false };
  const sub = await currentWebSubscription();
  if (!sub) return { supported: true, active: false };
  return { supported: true, active: await serverHasEndpoint(sub.endpoint) };
}

// Auf den asynchron eintreffenden UnifiedPush-Endpoint warten (der Distributor
// meldet ihn nach der Registrierung über das 'meshtube:push-endpoint'-Event).
function waitForPushEndpoint(timeoutMs: number): {
  promise: Promise<string | null>;
  cancel: () => void;
} {
  let cleanup = () => {};
  const promise = new Promise<string | null>((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, timeoutMs);
    const onEvent = (event: Event) => {
      const endpoint = (event as CustomEvent<{ endpoint?: string | null }>).detail?.endpoint;
      if (typeof endpoint === 'string' && endpoint) {
        cleanup();
        resolve(endpoint);
      }
    };
    cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('meshtube:push-endpoint', onEvent);
    };
    window.addEventListener('meshtube:push-endpoint', onEvent);
  });
  return { promise, cancel: () => cleanup() };
}

/**
 * Push auf diesem Gerät aktivieren. Wirft Error mit deutscher Meldung bei
 * Ablehnung. `method` überschreibt den gewählten Zustellweg (sonst Präferenz,
 * Default FCM). Ist FCM gewählt, aber nicht verfügbar, wird auf UnifiedPush
 * zurückgefallen. Rückgabe (nur App): der TATSÄCHLICH registrierte Weg — damit
 * der Aufrufer die Auswahl mit dem Fallback abgleichen kann.
 */
export async function enablePush(method?: PushMethod): Promise<PushMethod | undefined> {
  if (isApp()) {
    // Explizite Wahl (aus der Auswahl) vs. Default-Präferenz (Toggle): bei
    // expliziter FCM-Wahl NICHT still auf UnifiedPush zurückfallen, sondern klar
    // melden — sonst wirkt es, als „nähme er immer wieder UnifiedPush".
    const explicit = method !== undefined;
    const preferred = method ?? getPreferredPushMethod();
    if (preferred === 'fcm') {
      const fcm = await nativeRegisterFcm();
      if (fcm.token) {
        const res = await apiFetch('/api/v1/push/subscriptions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'fcm', endpoint: fcm.token }),
        });
        if (!res.ok) throw new Error('Push-Registrierung am Server fehlgeschlagen.');
        return 'fcm';
      }
      // FCM nicht verfügbar — bei EXPLIZITER Wahl den konkreten nativen Grund
      // zeigen (nicht konfiguriert vs. keine Google-Dienste), statt still auf
      // UnifiedPush umzuschalten.
      if (explicit) {
        throw new Error(
          `Firebase (FCM) konnte nicht aktiviert werden: ${fcm.error ?? 'unbekannter Grund'} Alternativ UnifiedPush (z. B. ntfy) nutzen.`,
        );
      }
      // Default-Präferenz → still auf UnifiedPush zurückfallen (Best effort).
    }

    // Listener VOR der Registrierung aufsetzen (das Endpoint-Event kann sofort
    // feuern). registerPush liefert nur einen bereits bekannten Endpoint —
    // beim ersten Mal kommt er asynchron vom Distributor (z. B. ntfy).
    const waiter = waitForPushEndpoint(20_000);
    let endpoint: string | null;
    try {
      endpoint = await nativeRegisterPush();
    } catch (err) {
      waiter.cancel();
      throw new Error(
        err instanceof Error && err.message ? err.message : 'Push-Registrierung fehlgeschlagen.',
        { cause: err },
      );
    }
    if (!endpoint) endpoint = await waiter.promise;
    else waiter.cancel();
    if (!endpoint) {
      throw new Error('Der Push-Dienst hat nicht geantwortet — bitte erneut versuchen.');
    }
    const res = await apiFetch('/api/v1/push/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'unifiedpush', endpoint }),
    });
    if (!res.ok) throw new Error('Push-Registrierung am Server fehlgeschlagen.');
    return 'unifiedpush';
  }

  if (!webPushSupported()) {
    throw new Error('Dieser Browser unterstützt keine Push-Benachrichtigungen.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Benachrichtigungen wurden im Browser blockiert.');
  }

  const keyRes = await apiFetch('/api/v1/push/vapid-public-key');
  if (!keyRes.ok) throw new Error('Push-Konfiguration nicht abrufbar.');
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
    throw new Error('Push-Registrierung am Server fehlgeschlagen.');
  }
}

/** Push auf diesem Gerät deaktivieren (Server-Subscription + lokale Registrierung). */
export async function disablePush(): Promise<void> {
  if (isApp()) {
    const endpoint = await nativeGetPushEndpoint();
    if (endpoint) {
      // Fehler NICHT verschlucken: Beim Zustellweg-Wechsel muss das Entfernen
      // der alten Subscription bestätigt sein, sonst blieben zwei am Server
      // (→ doppelte Zustellung). Der Aufrufer bricht dann ab / revertet.
      const res = await apiFetch('/api/v1/push/subscriptions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint }),
      }).catch(() => null);
      if (!res || !res.ok) {
        throw new Error(
          'Bisherige Registrierung konnte nicht entfernt werden — bitte erneut versuchen.',
        );
      }
    }
    await nativeUnregisterPush();
    return;
  }
  const sub = await currentWebSubscription();
  if (!sub) return;
  await apiFetch('/api/v1/push/subscriptions', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: sub.endpoint }),
  }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
