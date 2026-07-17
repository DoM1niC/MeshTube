import { and, eq, gt } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { sessions, users } from '../db/schema.js';
import { randomToken, sha256hex } from '../lib/crypto.js';
import type { DbUser } from './users.js';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 Tage
const SLIDING_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000; // verlängern, wenn < 15 Tage übrig

export async function createSession(userId: string, userAgent?: string): Promise<string> {
  const token = randomToken();
  await db.insert(sessions).values({
    id: uuidv7(),
    userId,
    tokenHash: sha256hex(token),
    expiresAt: Date.now() + SESSION_TTL_MS,
    userAgent: userAgent?.slice(0, 255) ?? null,
    createdAt: Date.now(),
  });
  return token;
}

export async function validateSession(token: string): Promise<DbUser | null> {
  const now = Date.now();
  const row = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, sha256hex(token)), gt(sessions.expiresAt, now)))
    .get();
  if (!row) return null;
  // Gesperrte Nutzer fliegen sofort aus ihrer Session
  if (row.user.bannedAt !== null) return null;

  // Sliding Expiration
  if (row.session.expiresAt - now < SLIDING_THRESHOLD_MS) {
    await db
      .update(sessions)
      .set({ expiresAt: now + SESSION_TTL_MS })
      .where(eq(sessions.id, row.session.id));
  }
  return row.user;
}

export async function deleteSession(token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, sha256hex(token)));
}
