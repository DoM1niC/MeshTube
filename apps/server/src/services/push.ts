// Push-Zustellung an App-Clients. Im Test-Setup UnifiedPush: die Notification
// wird als kleiner JSON-Body per POST an den vom Gerät gemeldeten Endpoint
// geschickt (Gateway des Nutzers, z. B. push-gateway.messenger.3dns.eu).
// FCM nutzt später denselben Mechanismus mit kind='fcm'.
import { eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { pushSubscriptions } from '../db/schema.js';
import type { DbUser } from './users.js';

export interface PushPayload {
  title: string;
  body: string;
  /** relativer Pfad in der App, z. B. /watch/<id> */
  url: string;
}

export async function registerPushSubscription(
  user: DbUser,
  kind: 'unifiedpush' | 'fcm',
  endpoint: string,
): Promise<void> {
  const now = Date.now();
  await db
    .insert(pushSubscriptions)
    .values({ id: uuidv7(), userId: user.id, kind, endpoint, createdAt: now, lastSeenAt: now })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId: user.id, kind, lastSeenAt: now },
    });
}

export async function removePushSubscription(user: DbUser, endpoint: string): Promise<void> {
  await db
    .delete(pushSubscriptions)
    .where(eq(pushSubscriptions.endpoint, endpoint))
    .then(() => undefined);
}

/**
 * Fire-and-forget-Zustellung an alle Endpoints eines Nutzers. Fehler brechen
 * nie den Aufrufer; tote Endpoints (404/410) werden aufgeräumt.
 */
export async function sendPushToUser(userId: string, payload: PushPayload): Promise<void> {
  const subs = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId))
    .all();
  if (subs.length === 0) return;

  const body = JSON.stringify(payload).slice(0, 4000);
  await Promise.all(
    subs.map(async (sub) => {
      try {
        const res = await fetch(sub.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', TTL: '86400' },
          body,
          signal: AbortSignal.timeout(5000),
        });
        if (res.status === 404 || res.status === 410) {
          await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
        }
      } catch {
        // Endpoint gerade nicht erreichbar — beim nächsten Ereignis erneut
      }
    }),
  );
}
