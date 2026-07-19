import { and, asc, desc, eq, gt, gte, isNull, lte, or } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { ChatMessage, ChatModerator, ChatRestrictionInfo, ChatRole } from '@meshtube/shared';
import { chatTimeoutDurations } from '@meshtube/shared';
import { db } from '../db/index.js';
import {
  channelEditors,
  channelModerators,
  channels,
  chatMessages,
  chatRestrictions,
  liveStreams,
  users,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { mediaUrl } from './media.js';
import { isChannelEditor, type DbChannel } from './channels.js';
import type { DbUser } from './users.js';

export type DbChatMessage = typeof chatMessages.$inferSelect;
export type DbChatRestriction = typeof chatRestrictions.$inferSelect;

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

export function toChatMessage(
  msg: DbChatMessage,
  displayName: string,
  role: ChatRole,
): ChatMessage {
  return {
    id: msg.id,
    userId: msg.userId,
    displayName,
    color: chatColor(msg.userId),
    role,
    text: msg.text,
    createdAt: msg.createdAt,
  };
}

// Die letzten n nicht-gelöschten Nachrichten (chronologisch) mit Rollen/Namen.
export async function loadHistory(
  channel: DbChannel,
  streamId: string,
  limit = 50,
): Promise<ChatMessage[]> {
  const rows = await db
    .select({ msg: chatMessages, displayName: users.displayName, userRole: users.role })
    .from(chatMessages)
    .innerJoin(users, eq(chatMessages.userId, users.id))
    .where(and(eq(chatMessages.streamId, streamId), isNull(chatMessages.deletedAt)))
    .orderBy(desc(chatMessages.createdAt))
    .limit(limit)
    .all();

  // Moderatoren = explizite Mods + Kanal-Bearbeiter (automatisch)
  const [mods, editors] = await Promise.all([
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

  return rows
    .reverse()
    .map(({ msg, displayName, userRole }) => {
      const role: ChatRole =
        msg.userId === channel.userId
          ? 'streamer'
          : userRole === 'admin'
            ? 'admin'
            : modIds.has(msg.userId)
              ? 'moderator'
              : 'user';
      return toChatMessage(msg, displayName, role);
    });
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
): { ok: boolean; error?: string } {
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
  if (t.tokens < 1) return { ok: false, error: 'Zu schnell — bitte kurz warten.' };
  // Slow-Mode (Mods/Streamer/Admin ausgenommen)
  if (!exemptSlowMode && slowModeSeconds > 0 && now - t.lastSendAt < slowModeSeconds * 1000) {
    const wait = Math.ceil((slowModeSeconds * 1000 - (now - t.lastSendAt)) / 1000);
    return { ok: false, error: `Slow-Mode: noch ${wait} s.` };
  }
  // Dublettenschutz
  if (text === t.lastText) return { ok: false, error: 'Bitte nicht dieselbe Nachricht wiederholen.' };
  t.tokens -= 1;
  t.lastSendAt = now;
  t.lastText = text;
  return { ok: true };
}

export async function persistMessage(
  streamId: string,
  userId: string,
  text: string,
): Promise<DbChatMessage> {
  const row: typeof chatMessages.$inferInsert = {
    id: uuidv7(),
    streamId,
    userId,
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

// Beim Timeout/Ban: bisherige Nachrichten des Nutzers im Stream tilgen.
export async function purgeUserMessages(
  streamId: string,
  userId: string,
  byUserId: string,
): Promise<void> {
  await db
    .update(chatMessages)
    .set({ deletedAt: Date.now(), deletedBy: byUserId })
    .where(
      and(
        eq(chatMessages.streamId, streamId),
        eq(chatMessages.userId, userId),
        isNull(chatMessages.deletedAt),
      ),
    );
}

// Chat leeren: alle Nachrichten eines Streams tilgen.
export async function clearMessages(streamId: string, byUserId: string): Promise<void> {
  await db
    .update(chatMessages)
    .set({ deletedAt: Date.now(), deletedBy: byUserId })
    .where(and(eq(chatMessages.streamId, streamId), isNull(chatMessages.deletedAt)));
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

// Timeout/Ban setzen — ersetzt eine evtl. bestehende Sperre desselben Nutzers.
export async function setRestriction(
  channelId: string,
  userId: string,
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
  await db
    .delete(chatRestrictions)
    .where(and(eq(chatRestrictions.channelId, channelId), eq(chatRestrictions.userId, userId)));
  const row: typeof chatRestrictions.$inferInsert = {
    id: uuidv7(),
    channelId,
    userId,
    type,
    expiresAt: type === 'timeout' && durationSeconds ? Date.now() + durationSeconds * 1000 : null,
    reason: reason?.slice(0, 200) ?? null,
    createdBy,
    createdAt: Date.now(),
  };
  await db.insert(chatRestrictions).values(row);
  return row as DbChatRestriction;
}

export async function removeRestriction(channelId: string, userId: string): Promise<void> {
  await db
    .delete(chatRestrictions)
    .where(and(eq(chatRestrictions.channelId, channelId), eq(chatRestrictions.userId, userId)));
}

export async function listRestrictions(channelId: string): Promise<ChatRestrictionInfo[]> {
  const now = Date.now();
  const rows = await db
    .select({ r: chatRestrictions, displayName: users.displayName })
    .from(chatRestrictions)
    .innerJoin(users, eq(chatRestrictions.userId, users.id))
    .where(
      and(
        eq(chatRestrictions.channelId, channelId),
        or(isNull(chatRestrictions.expiresAt), gt(chatRestrictions.expiresAt, now)),
      ),
    )
    .orderBy(desc(chatRestrictions.createdAt))
    .all();
  return rows.map(({ r, displayName }) => ({
    id: r.id,
    userId: r.userId,
    displayName,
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
    liveStartedAt + (durationSeconds !== null ? (durationSeconds + 120) * 1000 : 12 * 60 * 60 * 1000);
  const rows = await db
    .select({ msg: chatMessages, displayName: users.displayName, userRole: users.role })
    .from(chatMessages)
    .innerJoin(users, eq(chatMessages.userId, users.id))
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

  const [mods, editors] = await Promise.all([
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

  return rows.map(({ msg, displayName, userRole }) => {
    const role: ChatRole =
      msg.userId === channel.userId
        ? 'streamer'
        : userRole === 'admin'
          ? 'admin'
          : modIds.has(msg.userId)
            ? 'moderator'
            : 'user';
    return {
      ...toChatMessage(msg, displayName, role),
      offsetSeconds: Math.max(0, Math.floor((msg.createdAt - liveStartedAt) / 1000)),
    };
  });
}

