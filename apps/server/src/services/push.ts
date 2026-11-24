// Push-Zustellung an Browser + App-Geräte über drei Wege:
//  - webpush:     echter Web Push (RFC 8291) an Browser-Subscriptions, VAPID-signiert
//  - unifiedpush: kleiner JSON-Body per POST an den vom Gerät gemeldeten Endpoint
//                 (Gateway des Nutzers, z. B. push-gateway.messenger.3dns.eu)
//  - fcm:         Firebase Cloud Messaging HTTP v1 — nur wenn im Admin ein
//                 Service-Account-JSON hinterlegt ist (optional)
import { createSign } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import * as webpush from 'web-push';
import { db } from '../db/index.js';
import { instanceSettings, pushSubscriptions, users } from '../db/schema.js';
import { env } from '../env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { msg, tr, type Msg } from '../lib/i18n.js';
import { getSettings } from './settings.js';
import type { DbUser } from './users.js';

/**
 * Art der Benachrichtigung. Die native App legt je Art einen eigenen
 * Android-Benachrichtigungskanal an — der Nutzer kann dort z. B. Live-Alarme
 * lauter stellen oder Kommentare stummschalten, ohne alles abzuschalten.
 */
export type PushKind =
  'new-video' | 'new-short' | 'live' | 'comment' | 'mention' | 'vod-ready' | 'collab';

export interface PushPayload {
  kind: PushKind;
  /**
   * Feste Texte als Meldung (`msg(...)`, lib/i18n) — sie werden in die gemerkte
   * Sprache des EMPFÄNGERS übersetzt (users.locale; ein Push kennt keine
   * Anfrage). Nutzerinhalte (Videotitel, Kommentar) als Zeichenkette bleiben,
   * wie sie sind.
   */
  title: string | Msg;
  body: string | Msg;
  /** relativer Pfad in der App, z. B. /watch/<id> */
  url: string;
  /** ABSOLUTE URL des Vorschaubilds — nur für öffentliche Videos, siehe videoPushImage() */
  image?: string;
  /** In-App-Benachrichtigungs-ID → „Gelesen"-Button in der Notification */
  notificationId?: string;
  /** Kommentar-ID → „Liken"-Button in der Notification */
  commentId?: string;
}

/**
 * Stilles Aufräum-Signal an die Geräte: die System-Notification zur (bereits
 * gelesenen/gelöschten) In-App-Benachrichtigung schließen — statt eine neue
 * anzuzeigen. Clients (push-sw.js, die native Android-App) erkennen es am
 * type-Feld; FCM verschickt es als Data-only-Message (kein notification-Objekt,
 * sonst würde Android eine sichtbare Notification daraus machen).
 */
export interface PushDismiss {
  type: 'dismiss';
  /** einzelne Benachrichtigung schließen … */
  notificationId?: string;
  /** … oder alle MeshTube-Notifications des Geräts (read-all / alle löschen) */
  all?: boolean;
}

export type PushMessage = PushPayload | PushDismiss;

/**
 * Was tatsächlich verschickt wird: alle Texte fertig übersetzt — auch die
 * Beschriftung der Knöpfe. Der Service Worker im Browser hat weder Cookie noch
 * localStorage und riete die Sprache sonst aus `navigator.language`; ältere
 * Clients ignorieren die beiden Felder.
 */
export type OutgoingPush =
  | (Omit<PushPayload, 'title' | 'body'> & {
      title: string;
      body: string;
      /** Knopf „Gelesen" — nur mit notificationId */
      readLabel?: string;
      /** Knopf „Liken" — nur mit commentId */
      likeLabel?: string;
    })
  | PushDismiss;

const READ_LABEL = msg('Gelesen');
const LIKE_LABEL = msg('Liken');

function isDismiss(payload: PushMessage | OutgoingPush): payload is PushDismiss {
  return 'type' in payload && payload.type === 'dismiss';
}

/**
 * Vorschaubild für einen Push zu diesem Video — oder nichts. Nur ÖFFENTLICHE
 * Videos, die auch ein Gast sehen dürfte (fertig, veröffentlicht, Kanal
 * offen): Die URL geht an fremde Push-Gateways und landet im Sperrbildschirm,
 * ein Medien-Token für geschützte Inhalte hätte dort nichts verloren. Auch
 * „nicht gelistet" nicht — Gäste lesen dessen Medien zwar, aber die Video-ID
 * im Bild-Link wäre genau der geheime Direktlink. Sensibel markierte Videos
 * ebenfalls nicht: Die Oberfläche verschleiert ihr Standbild, die
 * Benachrichtigung auf dem Sperrbildschirm täte es nicht.
 */
export async function videoPushImage(videoId: string): Promise<string | undefined> {
  // Dynamisch: mediaAccess → videos → notifications → push wäre sonst ein Zyklus
  const { findVideoById } = await import('./videos.js');
  const { canReadVideoMedia } = await import('./mediaAccess.js');
  const { absoluteMediaUrl } = await import('./media.js');
  const video = await findVideoById(videoId);
  if (!video?.thumbnailPath || video.visibility !== 'public' || video.sensitiveType !== null) {
    return undefined;
  }
  if (!(await canReadVideoMedia(video.id, null, { original: false }))) return undefined;
  return absoluteMediaUrl(video.thumbnailPath) ?? undefined;
}

/**
 * Obergrenze je Nachricht: UnifiedPush sichert 4096 Bytes zu, Web Push nach
 * der Verschlüsselung knapp darunter, FCM 4 KB Data — mit etwas Luft.
 */
export const PUSH_MAX_BYTES = 4000;

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Auf `keep` Zeichen kürzen (nach Codepoints — ein Emoji wird nie halbiert). */
function shorten(text: string, keep: number): string {
  const chars = Array.from(text);
  if (chars.length <= keep) return text;
  return keep <= 0 ? '' : `${chars.slice(0, keep - 1).join('')}…`;
}

/**
 * Nachricht passend machen: erst den Text kürzen, dann den Titel, zuletzt das
 * Bild weglassen. Früher wurde das fertige JSON bei 4000 Zeichen abgeschnitten
 * — kaputtes JSON, das Gerät konnte die Nachricht nicht lesen und zeigte nichts.
 */
export function fitPushMessage(message: OutgoingPush, maxBytes = PUSH_MAX_BYTES): OutgoingPush {
  if (isDismiss(message) || jsonBytes(message) <= maxBytes) return message;
  const fitted = { ...message };
  for (const field of ['body', 'title'] as const) {
    if (jsonBytes(fitted) <= maxBytes) break;
    // Längste Fassung, die passt — binär gesucht, weil ein Zeichen im JSON
    // 1 bis 12 Bytes kostet (Emoji, Escapes) und sich nicht hochrechnen lässt
    const original = fitted[field];
    let lo = 0;
    let hi = Array.from(original).length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      fitted[field] = shorten(original, mid);
      if (jsonBytes(fitted) <= maxBytes) lo = mid;
      else hi = mid - 1;
    }
    fitted[field] = shorten(original, lo);
  }
  if (jsonBytes(fitted) > maxBytes) delete fitted.image;
  return fitted;
}

// ── VAPID-Schlüssel (Web Push) ───────────────────────────────────────
// Lazy erzeugt und in instance_settings abgelegt (Muster wie die AP-Instanz-Keys).
const VAPID_PUB_KEY = 'webPushVapidPublicKey';
const VAPID_PRIV_KEY = 'webPushVapidPrivateKeyEnc';

let vapidCache: { publicKey: string; privateKey: string } | null = null;

export async function ensureVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  if (vapidCache) return vapidCache;
  const rows = await db.select().from(instanceSettings).all();
  const pub = rows.find((r) => r.key === VAPID_PUB_KEY);
  const priv = rows.find((r) => r.key === VAPID_PRIV_KEY);
  if (pub && priv) {
    vapidCache = {
      publicKey: JSON.parse(pub.value) as string,
      privateKey: decryptSecret(JSON.parse(priv.value) as string),
    };
    return vapidCache;
  }
  const pair = webpush.generateVAPIDKeys();
  const now = Date.now();
  await db
    .insert(instanceSettings)
    .values([
      { key: VAPID_PUB_KEY, value: JSON.stringify(pair.publicKey), updatedAt: now },
      {
        key: VAPID_PRIV_KEY,
        value: JSON.stringify(encryptSecret(pair.privateKey)),
        updatedAt: now,
      },
    ])
    .onConflictDoNothing();
  vapidCache = pair;
  return pair;
}

// ── Subscriptions ────────────────────────────────────────────────────

export async function registerPushSubscription(
  user: DbUser,
  kind: 'unifiedpush' | 'fcm' | 'webpush',
  endpoint: string,
  keys?: { p256dh: string; auth: string },
): Promise<void> {
  const now = Date.now();
  const keysJson = kind === 'webpush' && keys ? JSON.stringify(keys) : null;
  await db
    .insert(pushSubscriptions)
    .values({
      id: uuidv7(),
      userId: user.id,
      kind,
      endpoint,
      keysJson,
      createdAt: now,
      lastSeenAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId: user.id, kind, keysJson, lastSeenAt: now },
    });
}

export async function removePushSubscription(user: DbUser, endpoint: string): Promise<void> {
  // Nur eigene Subscription löschen — sonst könnte ein Nutzer mit dem (geheimen)
  // Endpoint eines anderen dessen Push abmelden.
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, user.id)))
    .then(() => undefined);
}

// Hat der Nutzer für diesen Endpoint eine aktive Subscription? (Settings-Toggle)
export async function hasPushSubscription(user: DbUser, endpoint: string): Promise<boolean> {
  const row = await db
    .select({ userId: pushSubscriptions.userId })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, endpoint))
    .get();
  return row?.userId === user.id;
}

// ── FCM (HTTP v1, optional) ──────────────────────────────────────────
// OAuth2-Token aus dem Service-Account (RS256-JWT → Token-Endpoint), ~55 min gecacht.
interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

let fcmTokenCache: { token: string; expiresAt: number; account: string } | null = null;

function parseFcmAccount(json: string): FcmServiceAccount | null {
  try {
    const data = JSON.parse(json) as Partial<FcmServiceAccount>;
    if (!data.project_id || !data.client_email || !data.private_key) return null;
    return data as FcmServiceAccount;
  } catch {
    return null;
  }
}

async function fcmAccessToken(account: FcmServiceAccount): Promise<string | null> {
  const now = Date.now();
  if (
    fcmTokenCache &&
    fcmTokenCache.account === account.client_email &&
    fcmTokenCache.expiresAt > now + 60_000
  ) {
    return fcmTokenCache.token;
  }
  try {
    const iat = Math.floor(now / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({
        iss: account.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat,
        exp: iat + 3600,
      }),
    ).toString('base64url');
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const signature = signer.sign(account.private_key).toString('base64url');
    const jwt = `${header}.${claims}.${signature}`;

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) return null;
    fcmTokenCache = {
      token: body.access_token,
      expiresAt: now + (body.expires_in ?? 3600) * 1000,
      account: account.client_email,
    };
    return body.access_token;
  } catch {
    return null;
  }
}

async function sendFcm(deviceToken: string, payload: OutgoingPush): Promise<number | null> {
  const settings = await getSettings();
  const account = settings.fcmServiceAccountJson
    ? parseFcmAccount(settings.fcmServiceAccountJson)
    : null;
  if (!account) return null; // FCM nicht konfiguriert → still überspringen
  const token = await fcmAccessToken(account);
  if (!token) return null;
  // IMMER data-only (kein notification-Objekt): sonst zeigt das Android-FCM-SDK
  // die Notification im Hintergrund selbst an — ohne unseren Tag, ohne den
  // Kanal je `kind` — und onMessageReceived der App wird nicht gerufen. Dann
  // ließe sich die Notification später nicht gezielt schließen (Gelesen/
  // Dismiss). Data-only ruft onMessageReceived immer → die App baut sie selbst
  // mit Tag = notificationId. FCM-data-Werte müssen Strings sein.
  const message = isDismiss(payload)
    ? {
        token: deviceToken,
        data: {
          type: 'dismiss',
          ...(payload.notificationId ? { notificationId: payload.notificationId } : {}),
          ...(payload.all ? { all: '1' } : {}),
        },
        android: { priority: 'HIGH' as const },
      }
    : {
        token: deviceToken,
        data: {
          kind: payload.kind,
          title: payload.title,
          body: payload.body,
          url: payload.url,
          ...(payload.image ? { image: payload.image } : {}),
          ...(payload.notificationId ? { notificationId: payload.notificationId } : {}),
          ...(payload.commentId ? { commentId: payload.commentId } : {}),
          ...(payload.readLabel ? { readLabel: payload.readLabel } : {}),
          ...(payload.likeLabel ? { likeLabel: payload.likeLabel } : {}),
        },
        android: { priority: 'HIGH' as const },
      };
  const res = await fetch(
    `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  return res.status;
}

// ── Zustellung ───────────────────────────────────────────────────────

/**
 * Fire-and-forget-Zustellung an alle Endpoints eines Nutzers. Fehler brechen
 * nie den Aufrufer; tote Endpoints (404/410) werden aufgeräumt.
 */
export async function sendPushToUser(userId: string, payload: PushMessage): Promise<void> {
  // Die Sprache des Empfängers kommt in derselben Abfrage mit — ein Push an
  // tausend Abonnenten soll nicht tausend Extra-Abfragen kosten
  const subs = await db
    .select({ sub: pushSubscriptions, locale: users.locale })
    .from(pushSubscriptions)
    .innerJoin(users, eq(users.id, pushSubscriptions.userId))
    .where(eq(pushSubscriptions.userId, userId))
    .all();
  if (subs.length === 0) return;

  const locale = subs[0]!.locale ?? 'de';
  const text = (value: string | Msg) => (typeof value === 'string' ? value : tr(value, locale));
  const message = fitPushMessage(
    isDismiss(payload)
      ? payload
      : {
          ...payload,
          title: text(payload.title),
          body: text(payload.body),
          ...(payload.notificationId ? { readLabel: tr(READ_LABEL, locale) } : {}),
          ...(payload.commentId ? { likeLabel: tr(LIKE_LABEL, locale) } : {}),
        },
  );
  const body = JSON.stringify(message);
  await Promise.all(
    subs.map(async ({ sub }) => {
      try {
        let gone = false;
        if (sub.kind === 'webpush') {
          const keys = sub.keysJson
            ? (JSON.parse(sub.keysJson) as { p256dh: string; auth: string })
            : null;
          if (!keys) return;
          const vapid = await ensureVapidKeys();
          try {
            await webpush.sendNotification({ endpoint: sub.endpoint, keys }, body, {
              vapidDetails: {
                subject: env.PUBLIC_BASE_URL.startsWith('https')
                  ? env.PUBLIC_BASE_URL
                  : 'mailto:admin@meshtube.invalid',
                publicKey: vapid.publicKey,
                privateKey: vapid.privateKey,
              },
              TTL: 86_400,
              timeout: 5000,
            });
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            gone = status === 404 || status === 410;
            if (!gone) throw err;
          }
        } else if (sub.kind === 'fcm') {
          const status = await sendFcm(sub.endpoint, message);
          gone = status === 404; // ungültiges Geräte-Token
        } else {
          const res = await fetch(sub.endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', TTL: '86400' },
            body,
            signal: AbortSignal.timeout(5000),
          });
          gone = res.status === 404 || res.status === 410;
        }
        if (gone) {
          await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
        }
      } catch {
        // Endpoint gerade nicht erreichbar — beim nächsten Ereignis erneut
      }
    }),
  );
}

/**
 * System-Notifications auf den Geräten des Nutzers schließen, nachdem die
 * In-App-Benachrichtigung gelesen/gelöscht wurde (einzeln oder alle). Der
 * Nutzer soll auf dem Handy nichts mehr sehen, was er in der Glocke schon
 * abgehakt hat. Fire-and-forget wie sendPushToUser.
 */
export async function sendDismissToUser(
  userId: string,
  target: { notificationId: string } | { all: true },
): Promise<void> {
  await sendPushToUser(userId, { type: 'dismiss', ...target });
}
