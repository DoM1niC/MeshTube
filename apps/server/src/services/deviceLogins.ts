// Anmeldung am Fernseher über ein zweites Gerät („Mit dem Smartphone anmelden").
//
// Ablauf wie das Device-Authorization-Verfahren (RFC 8628), das YouTube & Co.
// auf Fernsehern nutzen:
//   1. Der Fernseher fordert einen Code an und bekommt zwei Werte: den kurzen
//      NUTZER-Code (8 Ziffern zum Abtippen, dazu ein QR-Code) und ein langes
//      GERÄTE-Geheimnis, mit dem nur er selbst später nachfragen kann.
//   2. Auf einem angemeldeten Handy/Computer gibt der Nutzer den Code unter /tv
//      ein („Gerät verbinden" im Nutzermenü) und bestätigt.
//   3. Der Fernseher fragt alle paar Sekunden nach; nach der Bestätigung bekommt
//      er EINMAL eine eigene Session.
//
// Warum überhaupt: Auf dem Fernseher ist Tippen mit der Fernbedienung mühsam,
// und die OIDC-Anmeldung braucht einen Browser — den haben die meisten
// Android-TV-Geräte gar nicht.
//
// Sicherheit: Der Nutzer-Code allein ist wertlos — er öffnet nur die
// Bestätigungsseite eines bereits ANGEMELDETEN Nutzers (nachschlagen: 20/min),
// 10^8 Möglichkeiten, 10 Minuten Laufzeit. Wer einen fremden offenen Code
// erriete, könnte damit nur den fremden Fernseher in SEIN Konto holen. Das
// Geräte-Geheimnis liegt nur als Hash in der DB. Bestätigen/Ablehnen und
// Einlösen sind atomar (UPDATE mit Status-Bedingung).
import { randomInt } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { castScreens, deviceLogins } from '../db/schema.js';
import { randomToken, sha256hex } from '../lib/crypto.js';

export const DEVICE_LOGIN_TTL_MS = 10 * 60 * 1000;
/** Abfrage-Takt des Fernsehers in Sekunden */
export const DEVICE_LOGIN_POLL_S = 5;
const APPROVED_GRACE_MS = 60 * 1000;

// Nur Ziffern: Der Code wird vom Fernseher abgelesen und am Handy über den
// Ziffernblock eingetippt — ohne Groß/klein, ohne verwechselbare Buchstaben.
const CODE_LENGTH = 8;

/** Nutzer-Code aus einer Eingabe („1234-5678", „1234 5678" …) oder null. */
export function normalizeUserCode(raw: string): string | null {
  const code = raw.replace(/\D/g, '');
  return code.length === CODE_LENGTH ? code : null;
}

/** Anzeigeform mit Bindestrich in der Mitte: „1234-5678". */
export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function randomUserCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += String(randomInt(10));
  return code;
}

export interface StartedDeviceLogin {
  deviceCode: string;
  userCode: string;
  expiresAt: number;
}

/** Schritt 1 (Fernseher): neuen Anmeldevorgang anlegen. */
export async function startDeviceLogin(
  deviceName: string,
  now = Date.now(),
): Promise<StartedDeviceLogin> {
  const deviceCode = randomToken();
  const expiresAt = now + DEVICE_LOGIN_TTL_MS;
  // Kollisionen sind bei 10^8 Codes praktisch ausgeschlossen, der Unique-Index
  // fängt sie trotzdem — dann einfach neu würfeln.
  for (let attempt = 0; ; attempt++) {
    const userCode = randomUserCode();
    // Kopplungscodes für „Auf dem Fernseher abspielen" (services/cast.ts) landen
    // auf derselben Eingabeseite /tv — ein Code darf dort nie zweideutig sein.
    const castCode = await db
      .select({ id: castScreens.id })
      .from(castScreens)
      .where(eq(castScreens.linkCode, userCode))
      .get();
    if (castCode) {
      if (attempt >= 4) throw new Error('Kein freier Anmeldecode gefunden');
      continue;
    }
    try {
      await db.insert(deviceLogins).values({
        id: uuidv7(),
        userCode,
        deviceCodeHash: sha256hex(deviceCode),
        deviceName,
        status: 'pending',
        createdAt: now,
        expiresAt,
      });
      return { deviceCode, userCode, expiresAt };
    } catch (err) {
      if (attempt >= 4) throw err;
    }
  }
}

/** Offener, noch gültiger Vorgang zu einem Nutzer-Code (Bestätigungsseite). */
export async function findPendingDeviceLogin(userCode: string, now = Date.now()) {
  return (
    (await db
      .select()
      .from(deviceLogins)
      .where(
        and(
          eq(deviceLogins.userCode, userCode),
          eq(deviceLogins.status, 'pending'),
          gt(deviceLogins.expiresAt, now),
        ),
      )
      .get()) ?? null
  );
}

/**
 * Schritt 2 (zweites Gerät): bestätigen oder ablehnen. false, wenn der Code
 * nicht (mehr) offen ist — abgelaufen, schon entschieden oder nie vergeben.
 */
export async function decideDeviceLogin(
  userCode: string,
  userId: string,
  approve: boolean,
  now = Date.now(),
): Promise<boolean> {
  const result = await db
    .update(deviceLogins)
    .set({ status: approve ? 'approved' : 'denied', userId, decidedAt: now })
    .where(
      and(
        eq(deviceLogins.userCode, userCode),
        eq(deviceLogins.status, 'pending'),
        gt(deviceLogins.expiresAt, now),
      ),
    );
  return result.rowsAffected === 1;
}

export type DeviceLoginPoll =
  | { status: 'pending' }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'approved'; userId: string };

/**
 * Schritt 3 (Fernseher): nachfragen. Eine Bestätigung lässt sich genau EINMAL
 * einlösen — ein zweiter Abruf mit demselben Geheimnis bekommt keine Session.
 */
export async function pollDeviceLogin(
  deviceCode: string,
  now = Date.now(),
): Promise<DeviceLoginPoll> {
  const row = await db
    .select()
    .from(deviceLogins)
    .where(eq(deviceLogins.deviceCodeHash, sha256hex(deviceCode)))
    .get();
  if (!row || row.status === 'consumed') return { status: 'expired' };
  if (row.status === 'denied') return { status: 'denied' };
  if (row.status === 'pending') {
    return row.expiresAt > now ? { status: 'pending' } : { status: 'expired' };
  }
  // Eine Bestätigung kurz vor Ablauf darf der Fernseher noch abholen — aber
  // nicht mehr, wenn er längst aus ist und jemand das Geheimnis später findet.
  if (row.expiresAt + APPROVED_GRACE_MS < now) return { status: 'expired' };
  const claimed = await db
    .update(deviceLogins)
    .set({ status: 'consumed' })
    .where(and(eq(deviceLogins.id, row.id), eq(deviceLogins.status, 'approved')));
  if (claimed.rowsAffected !== 1 || !row.userId) return { status: 'expired' };
  return { status: 'approved', userId: row.userId };
}

/** Wartung: Vorgänge, die seit einer Stunde abgelaufen sind, entsorgen. */
export async function cleanupExpiredDeviceLogins(now = Date.now()): Promise<void> {
  await db.delete(deviceLogins).where(lt(deviceLogins.expiresAt, now - 60 * 60 * 1000));
}
