// Einmal-Tokens für Passwort-Reset + E-Mail-Bestätigung. In der DB liegt nur
// der SHA-256-Hash; der Klartext-Token steht ausschließlich im Mail-Link.
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, lt } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { authTokens } from '../db/schema.js';

export type TokenPurpose = 'password-reset' | 'verify-email';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Erzeugt einen frischen Token; ältere offene Tokens desselben Zwecks verfallen. */
export async function createAuthToken(
  userId: string,
  purpose: TokenPurpose,
  ttlMs: number,
): Promise<string> {
  // Alte, unbenutzte Tokens desselben Zwecks entwerten — nur der neueste Link zählt
  await db
    .delete(authTokens)
    .where(
      and(
        eq(authTokens.userId, userId),
        eq(authTokens.purpose, purpose),
        isNull(authTokens.usedAt),
      ),
    );
  const token = randomBytes(32).toString('base64url');
  await db.insert(authTokens).values({
    id: uuidv7(),
    userId,
    purpose,
    tokenHash: hashToken(token),
    expiresAt: Date.now() + ttlMs,
    createdAt: Date.now(),
  });
  return token;
}

/**
 * Löst einen Token ein (einmalig): gültig + Zweck passt + nicht abgelaufen ⇒
 * userId, sonst null. Das Markieren als benutzt ist atomar (UPDATE mit
 * usedAt-IS-NULL-Bedingung) — ein Doppelklick löst ihn nicht zweimal ein.
 */
export async function consumeAuthToken(
  token: string,
  purpose: TokenPurpose,
): Promise<string | null> {
  const row = await db
    .select()
    .from(authTokens)
    .where(and(eq(authTokens.tokenHash, hashToken(token)), eq(authTokens.purpose, purpose)))
    .get();
  if (!row || row.usedAt !== null || row.expiresAt < Date.now()) return null;
  const result = await db
    .update(authTokens)
    .set({ usedAt: Date.now() })
    .where(and(eq(authTokens.id, row.id), isNull(authTokens.usedAt)));
  if (result.rowsAffected === 0) return null; // Race: parallel bereits eingelöst
  return row.userId;
}

/** Wartung: abgelaufene Tokens entsorgen (Maintenance-Tick). */
export async function cleanupExpiredAuthTokens(): Promise<void> {
  await db.delete(authTokens).where(lt(authTokens.expiresAt, Date.now() - 24 * 60 * 60 * 1000));
}
