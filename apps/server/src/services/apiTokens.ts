import { and, desc, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import {
  API_TOKEN_PREFIX,
  apiTokenScopes,
  type ApiTokenInfo,
  type ApiTokenScope,
  type CreateApiTokenRequest,
  type UpdateApiTokenRequest,
  type VideoChannelRef,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { apiTokens, channels } from '../db/schema.js';
import { randomToken, sha256hex } from '../lib/crypto.js';
import { ApiError } from '../lib/errors.js';
import { listUserChannels } from './channels.js';
import { mediaUrl } from './media.js';
import type { DbUser } from './users.js';

export type DbApiToken = typeof apiTokens.$inferSelect;

/** Wie viele Token darf ein Konto halten? Hält die Liste überschaubar. */
const MAX_TOKENS_PER_USER = 20;

// Token, die seit über einem Jahr nicht mehr benutzt wurden UND abgelaufen
// sind, räumt die Wartung weg (siehe cleanupExpiredApiTokens).
const EXPIRED_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

function parseScopes(raw: string): ApiTokenScope[] {
  try {
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((s): s is ApiTokenScope => apiTokenScopes.includes(s as ApiTokenScope));
  } catch {
    return [];
  }
}

function parseChannelIds(raw: string | null): string[] | null {
  if (raw === null) return null;
  try {
    const arr: unknown = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string') : null;
  } catch {
    return null;
  }
}

async function describeChannels(ids: string[] | null): Promise<VideoChannelRef[] | null> {
  if (ids === null) return null;
  const refs: VideoChannelRef[] = [];
  for (const id of ids) {
    const channel = await db.select().from(channels).where(eq(channels.id, id)).get();
    // Gelöschte Kanäle einfach auslassen — die Einschränkung bleibt in der DB
    // stehen und sperrt damit weiterhin alles andere aus.
    if (channel) {
      refs.push({
        id: channel.id,
        handle: channel.handle,
        name: channel.name,
        avatarUrl: mediaUrl(channel.avatarPath),
      });
    }
  }
  return refs;
}

export async function toApiTokenInfo(row: DbApiToken): Promise<ApiTokenInfo> {
  return {
    id: row.id,
    name: row.name,
    scopes: parseScopes(row.scopes),
    channels: await describeChannels(parseChannelIds(row.channelIds)),
    hint: row.hint,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

export async function listApiTokens(userId: string): Promise<ApiTokenInfo[]> {
  const rows = await db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt))
    .all();
  return Promise.all(rows.map(toApiTokenInfo));
}

/**
 * Prüft, dass die genannten Kanäle wirklich dem Nutzer gehören (bzw. er sie
 * bearbeiten darf). Ohne diese Prüfung könnte man einen Token auf einen fremden
 * Kanal ausstellen — er würde zwar an assertChannelEditor scheitern, aber die
 * Fehlermeldung käme viel zu spät und die Liste zeigte Unsinn.
 */
async function assertOwnChannels(user: DbUser, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const mine = new Set((await listUserChannels(user.id)).map(({ channel }) => channel.id));
  for (const id of ids) {
    if (!mine.has(id)) {
      throw new ApiError(403, 'FORBIDDEN', 'Kein Zugriff auf einen der gewählten Kanäle.');
    }
  }
}

export async function createApiToken(
  user: DbUser,
  input: CreateApiTokenRequest,
): Promise<{ row: DbApiToken; secret: string }> {
  const existing = await db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(eq(apiTokens.userId, user.id))
    .all();
  if (existing.length >= MAX_TOKENS_PER_USER) {
    throw new ApiError(
      400,
      'TOO_MANY_TOKENS',
      'Höchstens {max} Token pro Konto — bitte einen alten löschen.',
      { max: MAX_TOKENS_PER_USER },
    );
  }
  const channelIds = input.channelIds ?? [];
  await assertOwnChannels(user, channelIds);

  const secret = `${API_TOKEN_PREFIX}${randomToken()}`;
  const row: typeof apiTokens.$inferInsert = {
    id: uuidv7(),
    userId: user.id,
    name: input.name,
    tokenHash: sha256hex(secret),
    // Genug zum Wiedererkennen, zu wenig zum Erraten (der Rest sind 256 bit).
    hint: `${secret.slice(0, API_TOKEN_PREFIX.length + 6)}…`,
    scopes: JSON.stringify([...new Set(input.scopes)]),
    channelIds: channelIds.length > 0 ? JSON.stringify(channelIds) : null,
    expiresAt: input.expiresInDays ? Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000 : null,
    createdAt: Date.now(),
  };
  await db.insert(apiTokens).values(row);
  return {
    row: (await db.select().from(apiTokens).where(eq(apiTokens.id, row.id)).get())!,
    secret,
  };
}

export async function updateApiToken(
  user: DbUser,
  tokenId: string,
  patch: UpdateApiTokenRequest,
): Promise<DbApiToken> {
  const row = await db
    .select()
    .from(apiTokens)
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, user.id)))
    .get();
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'Token nicht gefunden.');

  const fields: Partial<typeof apiTokens.$inferInsert> = {};
  if (patch.name !== undefined) fields.name = patch.name;
  if (patch.scopes !== undefined) fields.scopes = JSON.stringify([...new Set(patch.scopes)]);
  if (patch.channelIds !== undefined) {
    if (patch.channelIds === null || patch.channelIds.length === 0) {
      fields.channelIds = null;
    } else {
      await assertOwnChannels(user, patch.channelIds);
      fields.channelIds = JSON.stringify(patch.channelIds);
    }
  }
  if (Object.keys(fields).length > 0) {
    await db.update(apiTokens).set(fields).where(eq(apiTokens.id, tokenId));
  }
  invalidateApiTokenCache();
  return (await db.select().from(apiTokens).where(eq(apiTokens.id, tokenId)).get())!;
}

export async function deleteApiToken(user: DbUser, tokenId: string): Promise<void> {
  await db.delete(apiTokens).where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, user.id)));
  invalidateApiTokenCache();
}

// ── Auflösung beim Request ───────────────────────────────────────────

export interface ResolvedApiToken {
  id: string;
  scopes: ApiTokenScope[];
  /** null = alle Kanäle des Nutzers */
  channelIds: string[] | null;
}

// Kurzer Cache: API-Clients pollen (Bots fragen den Live-Status im
// Sekundentakt) — ohne Cache wäre das eine DB-Runde pro Anfrage. 30 s ist kurz
// genug, dass ein gelöschter Token schnell wirkungslos wird; `delete`/`update`
// verwerfen den Cache ohnehin sofort.
const RESOLVE_TTL_MS = 30_000;
const resolveCache = new Map<
  string,
  { value: ResolvedApiToken & { userId: string }; expires: number }
>();

export function invalidateApiTokenCache(): void {
  resolveCache.clear();
}

/** Ist das überhaupt ein API-Token (statt eines Session-Tokens)? */
export function looksLikeApiToken(token: string): boolean {
  return token.startsWith(API_TOKEN_PREFIX);
}

/**
 * Token auflösen: gibt Nutzer-ID + Rechte zurück, oder null (unbekannt,
 * abgelaufen). Der Aufrufer lädt den Nutzer und prüft dessen Sperre selbst.
 */
export async function resolveApiToken(
  secret: string,
): Promise<(ResolvedApiToken & { userId: string }) | null> {
  const hash = sha256hex(secret);
  const hit = resolveCache.get(hash);
  if (hit && hit.expires >= Date.now()) return hit.value;

  const row = await db.select().from(apiTokens).where(eq(apiTokens.tokenHash, hash)).get();
  if (!row) return null;
  if (row.expiresAt !== null && row.expiresAt < Date.now()) return null;

  const value = {
    userId: row.userId,
    id: row.id,
    scopes: parseScopes(row.scopes),
    channelIds: parseChannelIds(row.channelIds),
  };
  if (resolveCache.size >= 2000) {
    const oldest = resolveCache.keys().next().value;
    if (oldest !== undefined) resolveCache.delete(oldest);
  }
  resolveCache.set(hash, { value, expires: Date.now() + RESOLVE_TTL_MS });
  return value;
}

// „Zuletzt benutzt" nur einmal pro Minute schreiben. Bei jedem Request wäre das
// ein UPDATE pro API-Aufruf — für eine Anzeige, die auf die Minute genau reicht.
const LAST_USED_THROTTLE_MS = 60_000;
const lastUsedWrites = new Map<string, number>();

export function touchApiToken(tokenId: string): void {
  const now = Date.now();
  const last = lastUsedWrites.get(tokenId) ?? 0;
  if (now - last < LAST_USED_THROTTLE_MS) return;
  lastUsedWrites.set(tokenId, now);
  void db
    .update(apiTokens)
    .set({ lastUsedAt: now })
    .where(eq(apiTokens.id, tokenId))
    .catch(() => {});
}

/** Wartung: lange abgelaufene Token entsorgen. */
export async function cleanupExpiredApiTokens(): Promise<void> {
  const rows = await db.select().from(apiTokens).all();
  const cutoff = Date.now() - EXPIRED_GRACE_MS;
  for (const row of rows) {
    if (row.expiresAt !== null && row.expiresAt < cutoff) {
      await db.delete(apiTokens).where(eq(apiTokens.id, row.id));
    }
  }
}
