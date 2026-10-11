import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';
import type {
  ChatMember,
  ChatMessage,
  ChatModerator,
  ChatRestrictionInfo,
  ChatRole,
  ChatWhisper,
} from '@meshtube/shared';
import { CHAT_GUEST_PREFIX, chatTimeoutDurations } from '@meshtube/shared';
import { db } from '../db/index.js';
import {
  channelEditors,
  channelModerators,
  channels,
  chatGuests,
  chatMessageReactions,
  chatMessages,
  chatRestrictions,
  chatWhispers,
  liveStreams,
  users,
} from '../db/schema.js';
import { randomToken, sha256hex } from '../lib/crypto.js';
import { ApiError } from '../lib/errors.js';
import { mediaUrl } from './media.js';
import { isChannelEditor, type DbChannel } from './channels.js';
import type { DbUser } from './users.js';

import { msg, type Msg } from '../lib/i18n.js';
export type DbChatMessage = typeof chatMessages.$inferSelect;
export type DbChatRestriction = typeof chatRestrictions.$inferSelect;
export type DbChatGuest = typeof chatGuests.$inferSelect;

// Deterministische, gut lesbare Anzeigefarbe aus der User-ID.
const CHAT_COLORS = [
  '#f87171',
  '#fb923c',
  '#fbbf24',
  '#a3e635',
  '#34d399',
  '#22d3ee',
  '#60a5fa',
  '#818cf8',
  '#c084fc',
  '#f472b6',
  '#fb7185',
  '#2dd4bf',
];
export function chatColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  return CHAT_COLORS[Math.abs(hash) % CHAT_COLORS.length]!;
}

// Stream + Kanal laden (Chat hängt am Stream, Moderation am Kanal).
export async function getStreamContext(
  streamId: string,
): Promise<{ stream: typeof liveStreams.$inferSelect; channel: DbChannel } | null> {
  const row = await db
    .select({ stream: liveStreams, channel: channels })
    .from(liveStreams)
    .innerJoin(channels, eq(liveStreams.channelId, channels.id))
    .where(eq(liveStreams.id, streamId))
    .get();
  return row ?? null;
}

export async function isModerator(channelId: string, userId: string): Promise<boolean> {
  const row = await db
    .select({ userId: channelModerators.userId })
    .from(channelModerators)
    .where(and(eq(channelModerators.channelId, channelId), eq(channelModerators.userId, userId)))
    .get();
  if (row !== undefined) return true;
  // Kanal-Bearbeiter sind automatisch Chat-Moderatoren
  return isChannelEditor(channelId, userId);
}

// Rolle eines Nutzers im Chat eines Kanals.
export async function resolveChatRole(channel: DbChannel, user: DbUser): Promise<ChatRole> {
  if (channel.userId === user.id) return 'streamer';
  if (user.role === 'admin') return 'admin';
  // Instanz-Moderatoren moderieren in JEDEM Chat (wie vom Kanal ernannte Mods)
  if (user.role === 'moderator') return 'moderator';
  if (await isModerator(channel.id, user.id)) return 'moderator';
  return 'user';
}

export function canModerateRole(role: ChatRole): boolean {
  return role === 'streamer' || role === 'admin' || role === 'moderator';
}

/** Gast-ID aus einer Autor-Kennung (`guest:<id>`), sonst null. */
export function guestIdOf(authorId: string): string | null {
  return authorId.startsWith(CHAT_GUEST_PREFIX) ? authorId.slice(CHAT_GUEST_PREFIX.length) : null;
}

/** Autor-Kennung einer Nachricht: Nutzer-ID oder `guest:<id>`. */
export function chatAuthorId(msg: Pick<DbChatMessage, 'id' | 'userId' | 'guestId'>): string {
  if (msg.userId) return msg.userId;
  // Den Gast hat die Aufbewahrung längst entfernt: eine eigene Kennung je
  // Nachricht — Purge und Bann gehen dann ohnehin ins Leere.
  return `${CHAT_GUEST_PREFIX}${msg.guestId ?? msg.id}`;
}

export function toChatMessage(
  msg: DbChatMessage,
  displayName: string,
  role: ChatRole,
): ChatMessage {
  const authorId = chatAuthorId(msg);
  return {
    id: msg.id,
    userId: authorId,
    displayName,
    color: chatColor(authorId),
    role,
    text: msg.text,
    createdAt: msg.createdAt,
  };
}

/** Moderatoren eines Kanals = ernannte Mods + Kanal-Bearbeiter (automatisch). */
async function channelModeratorIds(channelId: string): Promise<Set<string>> {
  const [mods, editors] = await Promise.all([
    db
      .select({ userId: channelModerators.userId })
      .from(channelModerators)
      .where(eq(channelModerators.channelId, channelId))
      .all(),
    db
      .select({ userId: channelEditors.userId })
      .from(channelEditors)
      .where(eq(channelEditors.channelId, channelId))
      .all(),
  ]);
  return new Set([...mods, ...editors].map((r) => r.userId));
}

/** Rolle des Autors einer gespeicherten Nachricht (History, Replay). */
function storedMessageRole(
  msg: DbChatMessage,
  userRole: string | null,
  channel: DbChannel,
  modIds: Set<string>,
): ChatRole {
  if (!msg.userId) return 'guest';
  if (msg.userId === channel.userId) return 'streamer';
  if (userRole === 'admin') return 'admin';
  return modIds.has(msg.userId) ? 'moderator' : 'user';
}

/** Anzeigename einer gespeicherten Nachricht — Gäste mit ihrem Namen von damals. */
function storedMessageName(msg: DbChatMessage, displayName: string | null): string {
  return displayName ?? msg.guestName ?? '';
}

// Die letzten n nicht-gelöschten Nachrichten (chronologisch) mit Rollen/Namen.
export async function loadHistory(
  channel: DbChannel,
  streamId: string,
  limit = 50,
  viewerId: string | null = null,
): Promise<ChatMessage[]> {
  const rows = await db
    .select({ msg: chatMessages, displayName: users.displayName, userRole: users.role })
    .from(chatMessages)
    // LEFT: Gast-Nachrichten haben kein Konto
    .leftJoin(users, eq(chatMessages.userId, users.id))
    // `clearedAt` blendet die Nachrichten der vorigen Session aus, ohne sie zu
    // löschen — das Chat-Replay des VODs zeigt sie weiterhin.
    .where(
      and(
        eq(chatMessages.streamId, streamId),
        isNull(chatMessages.deletedAt),
        isNull(chatMessages.clearedAt),
      ),
    )
    .orderBy(desc(chatMessages.createdAt))
    .limit(limit)
    .all();

  const modIds = await channelModeratorIds(channel.id);
  const messages = rows
    .reverse()
    .map(({ msg, displayName, userRole }) =>
      toChatMessage(
        msg,
        storedMessageName(msg, displayName),
        storedMessageRole(msg, userRole, channel, modIds),
      ),
    );
  return attachReactions(messages, viewerId);
}

export async function findChatMessage(id: string): Promise<DbChatMessage | undefined> {
  return db.select().from(chatMessages).where(eq(chatMessages.id, id)).get();
}

// Angepinnte Nachricht je Stream (in-memory; wird beim Join mitgeschickt).
const pinnedMessages = new Map<string, ChatMessage>();

export function getPinnedMessage(streamId: string): ChatMessage | null {
  return pinnedMessages.get(streamId) ?? null;
}

export function setPinnedMessage(streamId: string, message: ChatMessage | null): void {
  if (message) pinnedMessages.set(streamId, message);
  else pinnedMessages.delete(streamId);
}

// ── Pro-Nutzer-Drosselung (Rate-Limit + Slow-Mode + Dublettenschutz) ──
// Bewusst PRO NUTZER (nicht pro Verbindung), damit mehrere Tabs die Limits nicht
// umgehen. In-memory pro Instanz (Multi-Instanz-Fan-out über Valkey; die
// Drosselung ist dort best effort pro Instanz).
interface UserThrottle {
  tokens: number;
  last: number;
  lastText: string;
  lastSendAt: number;
}
const throttles = new Map<string, UserThrottle>();

export function checkSendAllowed(
  streamId: string,
  userId: string,
  text: string,
  slowModeSeconds: number,
  exemptSlowMode: boolean,
): { ok: boolean; error?: Msg } {
  const key = `${streamId}:${userId}`;
  const now = Date.now();
  let t = throttles.get(key);
  if (!t) {
    t = { tokens: 3, last: now, lastText: '', lastSendAt: 0 };
    throttles.set(key, t);
    if (throttles.size > 5000) {
      // grobe Bereinigung sehr alter Einträge
      for (const [k, v] of throttles) if (now - v.last > 600_000) throttles.delete(k);
    }
  }
  // Token-Bucket: Burst 3, ~1/s
  t.tokens = Math.min(3, t.tokens + (now - t.last) / 1000);
  t.last = now;
  if (t.tokens < 1) return { ok: false, error: msg('Zu schnell — bitte kurz warten.') };
  // Slow-Mode (Mods/Streamer/Admin ausgenommen)
  if (!exemptSlowMode && slowModeSeconds > 0 && now - t.lastSendAt < slowModeSeconds * 1000) {
    const wait = Math.ceil((slowModeSeconds * 1000 - (now - t.lastSendAt)) / 1000);
    return { ok: false, error: msg('Slow-Mode: noch {wait} s.', { wait }) };
  }
  // Dublettenschutz
  if (text === t.lastText)
    return { ok: false, error: msg('Bitte nicht dieselbe Nachricht wiederholen.') };
  t.tokens -= 1;
  t.lastSendAt = now;
  t.lastText = text;
  return { ok: true };
}

export async function persistMessage(
  streamId: string,
  author: { userId: string } | { guest: Pick<DbChatGuest, 'id' | 'name'> },
  text: string,
): Promise<DbChatMessage> {
  const row: typeof chatMessages.$inferInsert = {
    id: uuidv7(),
    streamId,
    ...('userId' in author
      ? { userId: author.userId }
      : { guestId: author.guest.id, guestName: author.guest.name }),
    text,
    createdAt: Date.now(),
  };
  await db.insert(chatMessages).values(row);
  return (await db.select().from(chatMessages).where(eq(chatMessages.id, row.id)).get())!;
}

// Nachricht als gelöscht markieren (bleibt getilgt in der Historie).
export async function softDeleteMessage(
  messageId: string,
  byUserId: string,
): Promise<DbChatMessage | null> {
  const msg = await db.select().from(chatMessages).where(eq(chatMessages.id, messageId)).get();
  if (!msg || msg.deletedAt !== null) return null;
  await db
    .update(chatMessages)
    .set({ deletedAt: Date.now(), deletedBy: byUserId })
    .where(eq(chatMessages.id, messageId));
  return msg;
}

// Beim Timeout/Ban: bisherige Nachrichten des Nutzers (bzw. Gastes) im Stream tilgen.
export async function purgeUserMessages(
  streamId: string,
  authorId: string,
  byUserId: string,
): Promise<void> {
  const guestId = guestIdOf(authorId);
  await db
    .update(chatMessages)
    .set({ deletedAt: Date.now(), deletedBy: byUserId })
    .where(
      and(
        eq(chatMessages.streamId, streamId),
        guestId ? eq(chatMessages.guestId, guestId) : eq(chatMessages.userId, authorId),
        isNull(chatMessages.deletedAt),
      ),
    );
}

// Chat leeren (Mod-Aktion): alle Nachrichten eines Streams tilgen. Das ist eine
// MODERATIONS-Entscheidung — die Nachrichten sind damit auch aus dem Replay weg.
export async function clearMessages(streamId: string, byUserId: string): Promise<void> {
  await db
    .update(chatMessages)
    .set({ deletedAt: Date.now(), deletedBy: byUserId })
    .where(and(eq(chatMessages.streamId, streamId), isNull(chatMessages.deletedAt)));
}

/**
 * Chat für die nächste Session leeren (Streamende mit `clearChatOnEnd`).
 *
 * Bewusst NICHT `clearMessages`: das wäre eine Löschung und würde das
 * Chat-Replay des gerade aufgezeichneten VODs gleich mit vernichten — also
 * genau die Aufzeichnung, für die `recordVod` eingeschaltet wurde. `clearedAt`
 * nimmt die Nachrichten nur aus der LIVE-Ansicht; das Replay liest sie weiter.
 */
export async function clearMessagesForNewSession(streamId: string): Promise<void> {
  await db
    .update(chatMessages)
    .set({ clearedAt: Date.now() })
    .where(
      and(
        eq(chatMessages.streamId, streamId),
        isNull(chatMessages.deletedAt),
        isNull(chatMessages.clearedAt),
      ),
    );
}

// ── Sperren (Timeout/Ban) ────────────────────────────────────────────

export async function getActiveRestriction(
  channelId: string,
  userId: string,
): Promise<DbChatRestriction | null> {
  const now = Date.now();
  const row = await db
    .select()
    .from(chatRestrictions)
    .where(
      and(
        eq(chatRestrictions.channelId, channelId),
        eq(chatRestrictions.userId, userId),
        or(isNull(chatRestrictions.expiresAt), gt(chatRestrictions.expiresAt, now)),
      ),
    )
    .orderBy(desc(chatRestrictions.createdAt))
    .get();
  return row ?? null;
}

/**
 * Sperre eines Gastes: über seine ID ODER das Netz, aus dem er zuletzt kam.
 * Ohne das Netz höbe ein geleerter localStorage jeden Bann auf; umgekehrt trifft
 * die Netz-Sperre nur Gäste — angemeldete Nutzer prüfen `getActiveRestriction`.
 */
export async function getActiveGuestRestriction(
  channelId: string,
  guestId: string | null,
  ipHash: string,
): Promise<DbChatRestriction | null> {
  const now = Date.now();
  const row = await db
    .select()
    .from(chatRestrictions)
    .where(
      and(
        eq(chatRestrictions.channelId, channelId),
        guestId
          ? or(eq(chatRestrictions.guestId, guestId), eq(chatRestrictions.ipHash, ipHash))
          : eq(chatRestrictions.ipHash, ipHash),
        or(isNull(chatRestrictions.expiresAt), gt(chatRestrictions.expiresAt, now)),
      ),
    )
    .orderBy(desc(chatRestrictions.createdAt))
    .get();
  return row ?? null;
}

/** Bedingung „Sperre genau dieses Autors" (Nutzer-ID oder `guest:<id>`). */
function restrictionOf(channelId: string, authorId: string) {
  const guestId = guestIdOf(authorId);
  return and(
    eq(chatRestrictions.channelId, channelId),
    guestId ? eq(chatRestrictions.guestId, guestId) : eq(chatRestrictions.userId, authorId),
  );
}

// Timeout/Ban setzen — ersetzt eine evtl. bestehende Sperre desselben Nutzers.
// `authorId` ist eine Nutzer-ID oder `guest:<id>`; ein Gast wird zusätzlich
// über sein letztes Netz gesperrt (siehe getActiveGuestRestriction).
export async function setRestriction(
  channelId: string,
  authorId: string,
  type: 'timeout' | 'ban',
  durationSeconds: number | null,
  createdBy: string,
  reason: string | null,
): Promise<DbChatRestriction> {
  if (type === 'timeout') {
    if (durationSeconds === null || !chatTimeoutDurations.includes(durationSeconds as never)) {
      throw new ApiError(400, 'INVALID_DURATION', 'Ungültige Timeout-Dauer.');
    }
  }
  const guestId = guestIdOf(authorId);
  const guest = guestId ? await findChatGuest(guestId) : undefined;
  if (guestId && !guest) throw new ApiError(404, 'NOT_FOUND', 'Nutzer nicht gefunden.');
  await db.delete(chatRestrictions).where(restrictionOf(channelId, authorId));
  const row: typeof chatRestrictions.$inferInsert = {
    id: uuidv7(),
    channelId,
    ...(guest ? { guestId: guest.id, ipHash: guest.ipHash } : { userId: authorId }),
    type,
    expiresAt: type === 'timeout' && durationSeconds ? Date.now() + durationSeconds * 1000 : null,
    reason: reason?.slice(0, 200) ?? null,
    createdBy,
    createdAt: Date.now(),
  };
  await db.insert(chatRestrictions).values(row);
  return row as DbChatRestriction;
}

export async function removeRestriction(channelId: string, authorId: string): Promise<void> {
  await db.delete(chatRestrictions).where(restrictionOf(channelId, authorId));
}

export async function listRestrictions(channelId: string): Promise<ChatRestrictionInfo[]> {
  const now = Date.now();
  const rows = await db
    .select({ r: chatRestrictions, displayName: users.displayName, guestName: chatGuests.name })
    .from(chatRestrictions)
    .leftJoin(users, eq(chatRestrictions.userId, users.id))
    .leftJoin(chatGuests, eq(chatRestrictions.guestId, chatGuests.id))
    .where(
      and(
        eq(chatRestrictions.channelId, channelId),
        or(isNull(chatRestrictions.expiresAt), gt(chatRestrictions.expiresAt, now)),
      ),
    )
    .orderBy(desc(chatRestrictions.createdAt))
    .all();
  return rows.map(({ r, displayName, guestName }) => ({
    id: r.id,
    userId: r.userId ?? `${CHAT_GUEST_PREFIX}${r.guestId}`,
    displayName: displayName ?? guestName ?? '',
    guest: r.userId === null,
    type: r.type,
    expiresAt: r.expiresAt,
    reason: r.reason,
    createdAt: r.createdAt,
  }));
}

// ── Moderatoren ──────────────────────────────────────────────────────

export async function listModerators(channelId: string): Promise<ChatModerator[]> {
  const rows = await db
    .select({ user: users })
    .from(channelModerators)
    .innerJoin(users, eq(channelModerators.userId, users.id))
    .where(eq(channelModerators.channelId, channelId))
    .all();
  return rows.map(({ user }) => ({
    userId: user.id,
    displayName: user.displayName,
    avatarUrl: mediaUrl(user.avatarPath),
  }));
}

export async function addModerator(channel: DbChannel, targetUserId: string): Promise<void> {
  if (targetUserId === channel.userId) {
    throw new ApiError(400, 'ALREADY_OWNER', 'Der Kanal-Inhaber ist bereits Moderator.');
  }
  await db
    .insert(channelModerators)
    .values({ channelId: channel.id, userId: targetUserId, createdAt: Date.now() })
    .onConflictDoNothing();
}

export async function removeModerator(channelId: string, targetUserId: string): Promise<void> {
  await db
    .delete(channelModerators)
    .where(
      and(eq(channelModerators.channelId, channelId), eq(channelModerators.userId, targetUserId)),
    );
}

// ── Slow-Mode ────────────────────────────────────────────────────────

export async function setSlowMode(channelId: string, seconds: number): Promise<number> {
  const clamped = Math.max(0, Math.min(120, Math.round(seconds)));
  await db
    .update(liveStreams)
    .set({ chatSlowModeSeconds: clamped })
    .where(eq(liveStreams.channelId, channelId));
  return clamped;
}

export async function getStreamSlowMode(streamId: string): Promise<number> {
  const row = await db
    .select({ s: liveStreams.chatSlowModeSeconds })
    .from(liveStreams)
    .where(eq(liveStreams.id, streamId))
    .get();
  return row?.s ?? 0;
}

// ── Reaktionen auf Chatnachrichten ───────────────────────────────────

/**
 * Reaktion setzen, wechseln oder zurücknehmen. Rückgabe ist der NEUE Zählstand
 * dieser Nachricht — der Aufrufer verteilt ihn an alle Clients, damit niemand
 * die Zahlen selbst hochrechnen muss (und zwei gleichzeitige Klicks nicht
 * auseinanderlaufen).
 */
export async function setMessageReaction(
  messageId: string,
  userId: string,
  emoji: string | null,
): Promise<Record<string, number>> {
  if (emoji === null) {
    await db
      .delete(chatMessageReactions)
      .where(
        and(eq(chatMessageReactions.messageId, messageId), eq(chatMessageReactions.userId, userId)),
      );
  } else {
    // Ein Nutzer hat je Nachricht genau EINE Reaktion — dasselbe Emoji erneut
    // nimmt sie zurück, ein anderes ersetzt sie.
    const existing = await db
      .select({ emoji: chatMessageReactions.emoji })
      .from(chatMessageReactions)
      .where(
        and(eq(chatMessageReactions.messageId, messageId), eq(chatMessageReactions.userId, userId)),
      )
      .get();
    if (existing?.emoji === emoji) {
      await db
        .delete(chatMessageReactions)
        .where(
          and(
            eq(chatMessageReactions.messageId, messageId),
            eq(chatMessageReactions.userId, userId),
          ),
        );
    } else {
      await db
        .insert(chatMessageReactions)
        .values({ messageId, userId, emoji, createdAt: Date.now() })
        .onConflictDoUpdate({
          target: [chatMessageReactions.messageId, chatMessageReactions.userId],
          set: { emoji, createdAt: Date.now() },
        });
    }
  }
  return (await loadReactions([messageId]))[messageId] ?? {};
}

/** Zählstände für mehrere Nachrichten in EINER Abfrage (History-Aufbau). */
async function loadReactions(
  messageIds: string[],
): Promise<Record<string, Record<string, number>>> {
  if (messageIds.length === 0) return {};
  const rows = await db
    .select({
      messageId: chatMessageReactions.messageId,
      emoji: chatMessageReactions.emoji,
      count: sql<number>`count(*)`,
    })
    .from(chatMessageReactions)
    .where(inArray(chatMessageReactions.messageId, messageIds))
    .groupBy(chatMessageReactions.messageId, chatMessageReactions.emoji)
    .all();
  const result: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    (result[row.messageId] ??= {})[row.emoji] = Number(row.count);
  }
  return result;
}

/** Eigene Reaktionen des abrufenden Nutzers (damit sein Emoji hervorgehoben ist). */
async function loadOwnReactions(
  messageIds: string[],
  userId: string,
): Promise<Record<string, string>> {
  if (messageIds.length === 0) return {};
  const rows = await db
    .select({ messageId: chatMessageReactions.messageId, emoji: chatMessageReactions.emoji })
    .from(chatMessageReactions)
    .where(
      and(
        inArray(chatMessageReactions.messageId, messageIds),
        eq(chatMessageReactions.userId, userId),
      ),
    )
    .all();
  return Object.fromEntries(rows.map((r) => [r.messageId, r.emoji]));
}

/** Reaktionen an eine bereits gebaute Nachrichtenliste anheften. */
async function attachReactions(
  messages: ChatMessage[],
  viewerId: string | null,
): Promise<ChatMessage[]> {
  const ids = messages.map((m) => m.id);
  const [counts, own] = await Promise.all([
    loadReactions(ids),
    viewerId ? loadOwnReactions(ids, viewerId) : Promise.resolve({} as Record<string, string>),
  ]);
  for (const message of messages) {
    const reactions = counts[message.id];
    if (reactions) message.reactions = reactions;
    const mine = own[message.id];
    if (mine) message.myReaction = mine;
  }
  return messages;
}

// ── Gäste-Chat (live_streams.anonymousChat) ─────────────────────────

export async function findChatGuest(id: string): Promise<DbChatGuest | undefined> {
  return db.select().from(chatGuests).where(eq(chatGuests.id, id)).get();
}

/**
 * Als Gast mitschreiben: einen gemerkten Token wieder aufnehmen (Name und Netz
 * nachziehen) oder eine neue Identität ausstellen. Den Klartext-Token gibt es
 * nur bei der Neuausstellung — die Datenbank kennt nur seinen Hash.
 */
export async function claimChatGuest(
  name: string,
  token: string | null,
  ipHash: string,
): Promise<{ guest: DbChatGuest; token: string | null } | { limited: true }> {
  const now = Date.now();
  if (token) {
    const known = await db
      .select()
      .from(chatGuests)
      .where(eq(chatGuests.tokenHash, sha256hex(token)))
      .get();
    if (known) {
      await db
        .update(chatGuests)
        .set({ name, ipHash, lastSeenAt: now })
        .where(eq(chatGuests.id, known.id));
      return { guest: { ...known, name, ipHash, lastSeenAt: now }, token: null };
    }
  }
  if (!allowGuestCreation(ipHash, now)) return { limited: true };
  const fresh = `mtg_${randomToken()}`;
  const guest: DbChatGuest = {
    id: uuidv7(),
    name,
    tokenHash: sha256hex(fresh),
    ipHash,
    createdAt: now,
    lastSeenAt: now,
  };
  await db.insert(chatGuests).values(guest);
  return { guest, token: fresh };
}

// Neue Gast-Identitäten je Netz begrenzen. Das ist die eigentliche Bremse gegen
// Spam mit Wegwerf-Namen: Slow-Mode und Rate-Limit gelten je Gast, und jede
// neue Identität finge dort wieder bei null an. In-memory pro Instanz wie die
// übrigen Drosseln.
const GUEST_CREATIONS_PER_NETWORK = 5;
const GUEST_CREATION_WINDOW_MS = 10 * 60_000;
const guestCreations = new Map<string, number[]>();

function allowGuestCreation(ipHash: string, now: number): boolean {
  const recent = (guestCreations.get(ipHash) ?? []).filter(
    (at) => now - at < GUEST_CREATION_WINDOW_MS,
  );
  if (recent.length >= GUEST_CREATIONS_PER_NETWORK) {
    guestCreations.set(ipHash, recent);
    return false;
  }
  recent.push(now);
  guestCreations.set(ipHash, recent);
  if (guestCreations.size > 5000) {
    for (const [k, v] of guestCreations) {
      if (v.every((at) => now - at >= GUEST_CREATION_WINDOW_MS)) guestCreations.delete(k);
    }
  }
  return true;
}

// Gemeinsames Budget aller Gäste aus einem Netz (Burst 5, ~1/s): Mehrere
// Identitäten von dort vervielfachen das Rate-Limit sonst einfach. Bewusst nur
// ein Token-Bucket, ohne Slow-Mode und Dublettenschutz — hinter einem NAT
// sitzen oft mehrere echte Menschen, die auch mal dasselbe „gg" schreiben.
const networkBuckets = new Map<string, { tokens: number; last: number }>();

export function checkGuestNetwork(streamId: string, ipHash: string): boolean {
  const key = `${streamId}:${ipHash}`;
  const now = Date.now();
  const bucket = networkBuckets.get(key) ?? { tokens: 5, last: now };
  bucket.tokens = Math.min(5, bucket.tokens + (now - bucket.last) / 1000);
  bucket.last = now;
  networkBuckets.set(key, bucket);
  if (networkBuckets.size > 5000) {
    for (const [k, v] of networkBuckets) if (now - v.last > 600_000) networkBuckets.delete(k);
  }
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

/**
 * Darf ein Gast diesen Namen tragen? Kanalname, Handle und Name des Inhabers
 * sind tabu — sonst schriebe „Streamer XY" als Gast mit, und das kleine
 * Gast-Abzeichen übersieht man im schnellen Chat leicht.
 */
export function isReservedGuestName(
  name: string,
  channel: DbChannel,
  ownerName: string | null,
): boolean {
  const normalize = (value: string) =>
    value.normalize('NFKC').toLocaleLowerCase('de').replace(/^@/, '').replace(/\s+/g, ' ').trim();
  const wanted = normalize(name);
  return [channel.name, channel.handle, ownerName ?? '']
    .filter((value) => value.length > 0)
    .some((value) => normalize(value) === wanted);
}

// ── Memberliste (Twitch-Stil) ────────────────────────────────────────
//
// Die Präsenz selbst hält der Hub (plugins/chat.ts) — hier wird sie nur mit
// Namen, Avataren und Rollen angereichert. Die Rollen kommen gebündelt aus
// ZWEI Abfragen statt einer pro Mitglied: bei 200 Anwesenden wären das sonst
// 200 Rundreisen für eine Liste, die im Sekundentakt aktualisiert wird.
export async function describeChatMembers(
  channel: DbChannel,
  userIds: string[],
): Promise<ChatMember[]> {
  if (userIds.length === 0) return [];
  const [rows, mods, editors] = await Promise.all([
    db
      .select({
        id: users.id,
        displayName: users.displayName,
        role: users.role,
        avatarPath: users.avatarPath,
      })
      .from(users)
      .where(inArray(users.id, userIds))
      .all(),
    db
      .select({ userId: channelModerators.userId })
      .from(channelModerators)
      .where(eq(channelModerators.channelId, channel.id))
      .all(),
    db
      .select({ userId: channelEditors.userId })
      .from(channelEditors)
      .where(eq(channelEditors.channelId, channel.id))
      .all(),
  ]);
  const modIds = new Set([...mods, ...editors].map((r) => r.userId));

  const ROLE_ORDER: Record<ChatRole, number> = {
    streamer: 0,
    admin: 1,
    moderator: 2,
    user: 3,
    guest: 4,
  };
  return rows
    .map((u) => {
      const role: ChatRole =
        u.id === channel.userId
          ? 'streamer'
          : u.role === 'admin'
            ? 'admin'
            : u.role === 'moderator' || modIds.has(u.id)
              ? 'moderator'
              : 'user';
      return {
        userId: u.id,
        displayName: u.displayName,
        color: chatColor(u.id),
        role,
        avatarUrl: mediaUrl(u.avatarPath),
      };
    })
    .sort(
      (a, b) =>
        ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
        a.displayName.localeCompare(b.displayName, 'de', { sensitivity: 'base' }),
    );
}

// ── Flüstern (private Nachrichten) ───────────────────────────────────

export async function persistWhisper(
  streamId: string,
  from: DbUser,
  to: DbUser,
  text: string,
): Promise<ChatWhisper> {
  const row: typeof chatWhispers.$inferInsert = {
    id: uuidv7(),
    streamId,
    fromUserId: from.id,
    toUserId: to.id,
    text,
    createdAt: Date.now(),
  };
  await db.insert(chatWhispers).values(row);
  return {
    id: row.id,
    fromUserId: from.id,
    fromDisplayName: from.displayName,
    fromColor: chatColor(from.id),
    toUserId: to.id,
    toDisplayName: to.displayName,
    text,
    createdAt: row.createdAt,
  };
}

/**
 * Zuletzt geflüsterte Nachrichten dieses Nutzers in diesem Stream (gesendet UND
 * empfangen), chronologisch. Sorgt dafür, dass ein Neuladen der Seite eine
 * laufende Flüster-Unterhaltung nicht verschluckt.
 */
export async function loadWhispers(
  streamId: string,
  userId: string,
  limit = 50,
): Promise<ChatWhisper[]> {
  const fromUser = alias(users, 'whisper_from');
  const toUser = alias(users, 'whisper_to');
  const rows = await db
    .select({
      w: chatWhispers,
      fromName: fromUser.displayName,
      toName: toUser.displayName,
    })
    .from(chatWhispers)
    .innerJoin(fromUser, eq(chatWhispers.fromUserId, fromUser.id))
    .innerJoin(toUser, eq(chatWhispers.toUserId, toUser.id))
    .where(
      and(
        eq(chatWhispers.streamId, streamId),
        or(eq(chatWhispers.fromUserId, userId), eq(chatWhispers.toUserId, userId)),
      ),
    )
    .orderBy(desc(chatWhispers.createdAt))
    .limit(limit)
    .all();
  return rows.reverse().map(({ w, fromName, toName }) => ({
    id: w.id,
    fromUserId: w.fromUserId,
    fromDisplayName: fromName,
    fromColor: chatColor(w.fromUserId),
    toUserId: w.toUserId,
    toDisplayName: toName,
    text: w.text,
    createdAt: w.createdAt,
  }));
}

// ── Chat-Replay für Live-VODs ────────────────────────────────────────────
// Nachrichten der aufgezeichneten Session, gemappt auf Sekunden-Offsets zur
// Wiedergabezeit. Einmalig geladen (Client blendet nach currentTime ein);
// 2000er-Limit als Schutz — reicht für typische Streams bequem.
export interface ChatReplayMessage extends ChatMessage {
  offsetSeconds: number;
}

export async function loadChatReplay(
  channel: DbChannel,
  streamId: string,
  liveStartedAt: number,
  durationSeconds: number | null,
): Promise<ChatReplayMessage[]> {
  const windowEnd =
    liveStartedAt +
    (durationSeconds !== null ? (durationSeconds + 120) * 1000 : 12 * 60 * 60 * 1000);
  const rows = await db
    .select({ msg: chatMessages, displayName: users.displayName, userRole: users.role })
    .from(chatMessages)
    .leftJoin(users, eq(chatMessages.userId, users.id))
    .where(
      and(
        eq(chatMessages.streamId, streamId),
        isNull(chatMessages.deletedAt),
        gte(chatMessages.createdAt, liveStartedAt),
        lte(chatMessages.createdAt, windowEnd),
      ),
    )
    .orderBy(asc(chatMessages.createdAt))
    .limit(2000)
    .all();

  const modIds = await channelModeratorIds(channel.id);
  const replay = rows.map(({ msg, displayName, userRole }) => ({
    ...toChatMessage(
      msg,
      storedMessageName(msg, displayName),
      storedMessageRole(msg, userRole, channel, modIds),
    ),
    offsetSeconds: Math.max(0, Math.floor((msg.createdAt - liveStartedAt) / 1000)),
  }));
  // Reaktionen gehören zur aufgezeichneten Session dazu — ohne sie wirkte das
  // Replay stiller als der Chat es war. `attachReactions` ergänzt in place.
  await attachReactions(replay, null);
  return replay;
}
