// „Auf dem Fernseher abspielen" (Cast): Kopplung, Rechte und die Auflösung der
// Inhalte. Den Nachrichtenverkehr übernimmt der Hub in plugins/cast.ts, die
// Endpunkte stehen in routes/cast.ts. Doku: docs/cast.md.
//
// Rollen:
//   BILDSCHIRM = ein Fernseher (TV-App oder ein Browser mit Fernseher-
//                Oberfläche). Registriert sich einmal und bekommt eine ID plus
//                ein Geheimnis, das nur er kennt (localStorage). Damit weist er
//                sich beim Verbinden aus — unabhängig davon, ob dort gerade
//                jemand angemeldet ist.
//   STEUERUNG  = ein angemeldetes Handy (oder ein Browser). Darf einen
//                Bildschirm steuern, wenn der mit DEMSELBEN Konto verbunden ist
//                ('account') oder das Konto per Code gekoppelt wurde ('linked').
//
// Kopplung per Code (wie YouTubes „Mit TV-Code verknüpfen"): Der Fernseher
// zeigt 8 Ziffern plus QR-Code, das Handy gibt sie unter /tv ein — dieselbe
// Seite, auf der auch der Anmeldecode des Fernsehers bestätigt wird. Ein Code
// gilt 10 Minuten und nur EINMAL: Wer ihn über die Schulter abliest, kommt zu
// spät, der Fernseher zeigt danach einen neuen.
//
// Sicherheit:
//   - In der DB liegt nur der SHA-256 des Geräte-Geheimnisses; verglichen wird
//     nach dem Lookup per ID zeitkonstant.
//   - Titel und Bilder, die ein Handy über den Fernseher erfährt, löst der
//     Server mit den Rechten DIESES Handys auf. Ein gekoppelter Gast sieht die
//     privaten Videos des Fernseher-Kontos also nie — nur „Wiedergabe läuft".
//   - Was ein Handy startet, muss es selbst sehen dürfen. Ob der Fernseher es
//     ebenfalls darf, entscheidet dessen eigene Sitzung beim Laden der Seite
//     (sonst meldet er NOT_AVAILABLE zurück).
import { randomInt, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, lt, notExists } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type {
  CastItem,
  CastItemRef,
  CastLinkedUser,
  CastReport,
  CastState,
  CastUserInfo,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { castLinks, castScreens, deviceLogins, users } from '../db/schema.js';
import { randomToken, sha256hex } from '../lib/crypto.js';
import { runWithViewer } from '../lib/requestContext.js';
import { canViewChannel } from './channelAccess.js';
import { findChannelByHandle, findChannelById } from './channels.js';
import { findStreamByChannelId } from './liveStreams.js';
import { mediaUrl } from './media.js';
import { findRemoteVideoWithActor } from './remoteInteractions.js';
import { getSettings } from './settings.js';
import type { DbUser } from './users.js';
import { canViewVideoRecord, findVideoById, toPublicVideo } from './videos.js';

export type DbCastScreen = typeof castScreens.$inferSelect;
export type CastRelation = 'account' | 'linked';

/** Gültigkeit eines Kopplungscodes. */
export const CAST_LINK_CODE_TTL_MS = 10 * 60 * 1000;
/** Gekoppelte Fernseher, die ein halbes Jahr nicht verbunden waren, räumt die Wartung weg. */
const STALE_SCREEN_MS = 180 * 24 * 3600 * 1000;
/**
 * Fernseher OHNE Kopplung zählen nur über das angemeldete Konto — und nur,
 * solange sie sich zuletzt vor höchstens 30 Tagen gemeldet haben. Wird die
 * TV-App neu installiert (neues Geräte-Geheimnis), stünde der alte Eintrag
 * sonst noch monatelang als „nicht erreichbar" in der Auswahl.
 */
const ACCOUNT_SCREEN_MS = 30 * 24 * 3600 * 1000;
const CODE_LENGTH = 8;

export function castUserInfo(
  user: Pick<DbUser, 'id' | 'displayName' | 'avatarPath'>,
): CastUserInfo {
  return { id: user.id, name: user.displayName, avatarUrl: mediaUrl(user.avatarPath) };
}

// ── Bildschirme ──────────────────────────────────────────────────────

/** Neuen Bildschirm anlegen. Das Geheimnis gibt es genau hier einmal im Klartext. */
export async function registerScreen(
  name: string,
  now = Date.now(),
): Promise<{ screen: DbCastScreen; secret: string }> {
  const secret = randomToken();
  const screen: DbCastScreen = {
    id: uuidv7(),
    secretHash: sha256hex(secret),
    name,
    userId: null,
    linkCode: null,
    linkCodeExpiresAt: null,
    createdAt: now,
    lastSeenAt: now,
  };
  await db.insert(castScreens).values(screen);
  return { screen, secret };
}

export async function findScreenById(id: string): Promise<DbCastScreen | null> {
  return (await db.select().from(castScreens).where(eq(castScreens.id, id)).get()) ?? null;
}

/** ID + Geheimnis prüfen. null = unbekannt oder falsches Geheimnis. */
export async function authenticateScreen(
  screenId: unknown,
  secret: unknown,
): Promise<DbCastScreen | null> {
  if (typeof screenId !== 'string' || typeof secret !== 'string') return null;
  if (!screenId || screenId.length > 64 || !secret || secret.length > 200) return null;
  const screen = await findScreenById(screenId);
  if (!screen) return null;
  const given = Buffer.from(sha256hex(secret), 'hex');
  const stored = Buffer.from(screen.secretHash, 'hex');
  if (given.length !== stored.length || !timingSafeEqual(given, stored)) return null;
  return screen;
}

/**
 * Beim Verbinden: angemeldetes Konto des Fernsehers übernehmen (null =
 * abgemeldet) und „zuletzt gesehen" setzen. Das Konto steuert, wessen Handys
 * den Fernseher ohne Kopplung sehen.
 */
export async function touchScreen(
  screenId: string,
  userId: string | null,
  now = Date.now(),
): Promise<void> {
  await db.update(castScreens).set({ userId, lastSeenAt: now }).where(eq(castScreens.id, screenId));
}

/** Nur „zuletzt gesehen" nachziehen (Trennen, stündlich im Betrieb). */
export async function markScreenSeen(screenId: string, now = Date.now()): Promise<void> {
  await db.update(castScreens).set({ lastSeenAt: now }).where(eq(castScreens.id, screenId));
}

export async function renameScreen(screenId: string, name: string): Promise<void> {
  await db.update(castScreens).set({ name }).where(eq(castScreens.id, screenId));
}

// ── Kopplung per Code ────────────────────────────────────────────────

function randomCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += String(randomInt(10));
  return code;
}

/**
 * Ist der Code schon vergeben — hier ODER als Anmeldecode eines Fernsehers?
 * Beide landen auf derselben Eingabeseite (/tv); ein Code darf dort nie
 * zweideutig sein.
 */
async function codeTaken(code: string): Promise<boolean> {
  const screen = await db
    .select({ id: castScreens.id })
    .from(castScreens)
    .where(eq(castScreens.linkCode, code))
    .get();
  if (screen) return true;
  const login = await db
    .select({ id: deviceLogins.id })
    .from(deviceLogins)
    .where(eq(deviceLogins.userCode, code))
    .get();
  return login !== undefined;
}

/** Neuen Kopplungscode für einen Bildschirm (ersetzt einen noch offenen). */
export async function createLinkCode(
  screenId: string,
  now = Date.now(),
): Promise<{ code: string; expiresAt: number }> {
  const expiresAt = now + CAST_LINK_CODE_TTL_MS;
  // Kollisionen sind bei 10^8 Codes praktisch ausgeschlossen; der Unique-Index
  // fängt einen Wettlauf trotzdem ab — dann einfach neu würfeln.
  for (let attempt = 0; ; attempt++) {
    const code = randomCode();
    if (await codeTaken(code)) {
      if (attempt >= 4) throw new Error('Kein freier Kopplungscode gefunden');
      continue;
    }
    try {
      await db
        .update(castScreens)
        .set({ linkCode: code, linkCodeExpiresAt: expiresAt })
        .where(eq(castScreens.id, screenId));
      return { code, expiresAt };
    } catch (err) {
      if (attempt >= 4) throw err;
    }
  }
}

/** Offener, noch gültiger Kopplungscode → Bildschirm (Bestätigungsseite). */
export async function findScreenByLinkCode(
  code: string,
  now = Date.now(),
): Promise<DbCastScreen | null> {
  return (
    (await db
      .select()
      .from(castScreens)
      .where(and(eq(castScreens.linkCode, code), gt(castScreens.linkCodeExpiresAt, now)))
      .get()) ?? null
  );
}

/**
 * Code einlösen: koppelt das Konto und macht den Code sofort wertlos (atomar —
 * zwei gleichzeitige Einlöser bekommen nicht beide eine Kopplung).
 * null = ungültig, abgelaufen oder schon eingelöst.
 */
export async function redeemLinkCode(
  code: string,
  userId: string,
  now = Date.now(),
): Promise<DbCastScreen | null> {
  const screen = await findScreenByLinkCode(code, now);
  if (!screen) return null;
  const claimed = await db
    .update(castScreens)
    .set({ linkCode: null, linkCodeExpiresAt: null })
    .where(
      and(
        eq(castScreens.id, screen.id),
        eq(castScreens.linkCode, code),
        gt(castScreens.linkCodeExpiresAt, now),
      ),
    );
  if (claimed.rowsAffected !== 1) return null;
  await db
    .insert(castLinks)
    .values({ screenId: screen.id, userId, createdAt: now, lastUsedAt: null })
    .onConflictDoNothing();
  return screen;
}

// ── Rechte ───────────────────────────────────────────────────────────

/** Darf `userId` diesen Bildschirm steuern — und warum? null = nein. */
export async function castRelation(
  screen: Pick<DbCastScreen, 'id' | 'userId'>,
  userId: string,
): Promise<CastRelation | null> {
  if (screen.userId === userId) return 'account';
  const link = await db
    .select({ userId: castLinks.userId })
    .from(castLinks)
    .where(and(eq(castLinks.screenId, screen.id), eq(castLinks.userId, userId)))
    .get();
  return link ? 'linked' : null;
}

/** Alle Bildschirme, die ein Konto steuern darf (zuletzt gesehen zuerst). */
export async function listScreensForUser(
  userId: string,
  now = Date.now(),
): Promise<{ screen: DbCastScreen; relation: CastRelation }[]> {
  const own = await db
    .select()
    .from(castScreens)
    .where(and(eq(castScreens.userId, userId), gt(castScreens.lastSeenAt, now - ACCOUNT_SCREEN_MS)))
    .all();
  const linked = await db
    .select({ screen: castScreens })
    .from(castLinks)
    .innerJoin(castScreens, eq(castLinks.screenId, castScreens.id))
    .where(eq(castLinks.userId, userId))
    .all();
  const byId = new Map<string, { screen: DbCastScreen; relation: CastRelation }>();
  for (const screen of own) byId.set(screen.id, { screen, relation: 'account' });
  for (const { screen } of linked) {
    if (!byId.has(screen.id)) byId.set(screen.id, { screen, relation: 'linked' });
  }
  return [...byId.values()].sort((a, b) => b.screen.lastSeenAt - a.screen.lastSeenAt);
}

/** Kopplung eines Kontos lösen (vom Handy aus). false = gab es nicht. */
export async function unlinkScreen(screenId: string, userId: string): Promise<boolean> {
  const result = await db
    .delete(castLinks)
    .where(and(eq(castLinks.screenId, screenId), eq(castLinks.userId, userId)));
  return result.rowsAffected > 0;
}

/** Gekoppelte Konten eines Bildschirms (Anzeige am Fernseher). */
export async function listScreenLinks(screenId: string): Promise<CastLinkedUser[]> {
  const rows = await db
    .select({ link: castLinks, user: users })
    .from(castLinks)
    .innerJoin(users, eq(castLinks.userId, users.id))
    .where(eq(castLinks.screenId, screenId))
    .orderBy(desc(castLinks.createdAt))
    .all();
  return rows.map(({ link, user }) => ({
    ...castUserInfo(user),
    linkedAt: link.createdAt,
    lastUsedAt: link.lastUsedAt,
  }));
}

/**
 * Kopplungen am Fernseher lösen — ein Konto oder (ohne userId) alle.
 * Liefert die betroffenen Konten, damit deren offene Fernbedienungen fliegen.
 */
export async function removeScreenLinks(screenId: string, userId?: string): Promise<string[]> {
  const where = userId
    ? and(eq(castLinks.screenId, screenId), eq(castLinks.userId, userId))
    : eq(castLinks.screenId, screenId);
  const affected = await db.select({ userId: castLinks.userId }).from(castLinks).where(where).all();
  await db.delete(castLinks).where(where);
  return affected.map((row) => row.userId);
}

export async function markLinkUsed(
  screenId: string,
  userId: string,
  now = Date.now(),
): Promise<void> {
  await db
    .update(castLinks)
    .set({ lastUsedAt: now })
    .where(and(eq(castLinks.screenId, screenId), eq(castLinks.userId, userId)));
}

// ── Inhalte auflösen ─────────────────────────────────────────────────

/**
 * Verweis → Element mit Titel und Bild, aufgelöst mit den Rechten von
 * `viewer`. null = gibt es nicht (mehr) bzw. darf `viewer` nicht sehen.
 * Nur abspielbare Videos zählen: Ein Entwurf in der Transkodierung ist für
 * seinen Inhaber zwar sichtbar, auf dem Fernseher aber nicht startbar.
 */
export async function resolveCastItem(
  ref: CastItemRef,
  viewer: DbUser | null,
): Promise<CastItem | null> {
  // Geschützte Vorschaubilder werden für GENAU diesen Nutzer signiert — der
  // WebSocket läuft außerhalb eines Requests, ohne das bliebe die URL leer.
  return runWithViewer(viewer, async () => {
    if (ref.kind === 'video') {
      const video = await findVideoById(ref.id);
      if (!video || video.status !== 'ready') return null;
      const channel = await findChannelById(video.channelId);
      if (!channel || !(await canViewVideoRecord(video, channel, viewer))) return null;
      const pub = await toPublicVideo(video, channel);
      if (!pub.hlsUrl) return null;
      return {
        kind: 'video',
        id: pub.id,
        title: pub.title,
        thumbnailUrl: pub.thumbnailUrl,
        channelName: pub.channel.name,
        channelHandle: pub.channel.handle,
        durationSeconds: pub.durationSeconds,
        isShort: pub.isShort,
      };
    }
    if (ref.kind === 'remote') {
      const row = await findRemoteVideoWithActor(ref.id).catch(() => null);
      if (!row || !row.video.hlsUrl) return null;
      return {
        kind: 'remote',
        id: row.video.id,
        title: row.video.title,
        thumbnailUrl: row.video.thumbnailUrl,
        channelName: row.actor.name || row.actor.handle,
        channelHandle: row.actor.handle,
        durationSeconds: row.video.durationSeconds,
        isShort: row.video.isShort,
      };
    }
    // Live: `id` ist der Kanal-Handle. Dieselben Regeln wie GET /live/:handle —
    // der Stream-eigene Schutz (Passwort, Kreis) greift erst am Fernseher.
    const settings = await getSettings();
    if (!settings.livestreamingEnabled) return null;
    const channel = await findChannelByHandle(ref.id.replace(/^@/, ''));
    if (!channel) return null;
    const isOwner = viewer !== null && (channel.userId === viewer.id || viewer.role === 'admin');
    if (channel.bannedAt !== null && !isOwner) return null;
    if (!(await canViewChannel(channel, viewer))) return null;
    const stream = await findStreamByChannelId(channel.id);
    return {
      kind: 'live',
      id: channel.handle,
      title: stream?.title || channel.name,
      thumbnailUrl: mediaUrl(channel.avatarPath),
      channelName: channel.name,
      channelHandle: channel.handle,
      durationSeconds: null,
      isShort: false,
    };
  });
}

/** Platzhalter für ein Element, das der Betrachter nicht sehen darf. */
function restrictedItem(ref: CastItemRef): CastItem {
  return {
    kind: ref.kind,
    id: ref.id,
    title: '',
    thumbnailUrl: null,
    channelName: '',
    channelHandle: null,
    durationSeconds: null,
    isShort: false,
    restricted: true,
  };
}

// Kurzer Cache für die Auflösung: Der Fernseher meldet während der Wiedergabe
// alle paar Sekunden seinen Zustand, und jede Meldung geht an jedes steuernde
// Handy — ohne Cache wären das bei einer vollen Warteschlange Dutzende
// Abfragen pro Meldung für immer dieselben Titel.
const ITEM_CACHE_TTL_MS = 30_000;
const ITEM_CACHE_MAX = 2000;
const itemCache = new Map<string, { item: CastItem | null; at: number }>();

async function resolveCached(ref: CastItemRef, viewer: DbUser): Promise<CastItem | null> {
  const key = `${viewer.id}|${ref.kind}|${ref.id}`;
  const hit = itemCache.get(key);
  if (hit && Date.now() - hit.at < ITEM_CACHE_TTL_MS) return hit.item;
  const item = await resolveCastItem(ref, viewer);
  itemCache.delete(key);
  itemCache.set(key, { item, at: Date.now() });
  // Map hält die Einfüge-Reihenfolge → der erste Schlüssel ist der älteste
  if (itemCache.size > ITEM_CACHE_MAX) {
    const oldest = itemCache.keys().next().value;
    if (oldest !== undefined) itemCache.delete(oldest);
  }
  return item;
}

/** Nach Rechteänderungen (Kopplung gelöst …) nichts Veraltetes ausliefern. */
export function clearCastItemCache(): void {
  itemCache.clear();
}

/**
 * Zustandsmeldung des Fernsehers für EIN steuerndes Konto aufbereiten: das
 * laufende Element und die Warteschlange mit dessen Rechten auflösen. Was es
 * nicht sehen darf, bleibt als `restricted` stehen (laufendes Element) bzw.
 * fällt aus der Warteschlange.
 */
export async function renderCastState(report: CastReport, viewer: DbUser): Promise<CastState> {
  const item = report.item
    ? ((await resolveCached(report.item, viewer)) ?? restrictedItem(report.item))
    : null;
  const queue = (
    await Promise.all(report.queue.map((id) => resolveCached({ kind: 'video', id }, viewer)))
  ).filter((entry): entry is CastItem => entry !== null);
  return { ...report, item, queue };
}

// ── Wartung ──────────────────────────────────────────────────────────

/**
 * Abgelaufene Codes leeren und verwaiste Fernseher entsorgen: ohne Kopplung
 * nach 30 Tagen Funkstille (sie tauchen dann ohnehin nirgends mehr auf), mit
 * Kopplung nach einem halben Jahr.
 */
export async function cleanupCast(now = Date.now()): Promise<void> {
  await db
    .update(castScreens)
    .set({ linkCode: null, linkCodeExpiresAt: null })
    .where(lt(castScreens.linkCodeExpiresAt, now));
  await db
    .delete(castScreens)
    .where(
      and(
        lt(castScreens.lastSeenAt, now - ACCOUNT_SCREEN_MS),
        notExists(
          db
            .select({ one: castLinks.screenId })
            .from(castLinks)
            .where(eq(castLinks.screenId, castScreens.id)),
        ),
      ),
    );
  await db.delete(castScreens).where(lt(castScreens.lastSeenAt, now - STALE_SCREEN_MS));
}
