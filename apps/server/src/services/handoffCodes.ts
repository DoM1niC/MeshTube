// Einmal-Codes, die eine Anmeldung zwischen Browser und nativer App übergeben.
//
// Zwei Richtungen, ein Mechanismus:
//   - 'app-login' (Browser → App): Die OIDC-Anmeldung läuft im Custom Tab, das
//     Ergebnis muss zurück in die App. Der Rücksprung geht über das Custom-
//     Scheme meshtube:// — und DAS kann jede andere installierte App ebenfalls
//     registrieren. Ein Session-Token in dieser URL wäre damit für jede App
//     abgreifbar. Deshalb steht dort nur ein Code, der allein wertlos ist: Er
//     ist an die PKCE-Challenge gebunden, die die App beim Start mitgibt, und
//     nur wer den passenden Verifier kennt (die App selbst), tauscht ihn gegen
//     eine Session (wie RFC 7636 bei OAuth).
//   - 'web-session' (App → Browser): Studio und Verwaltung öffnet die App im
//     Custom Tab, wo der Nutzer nicht angemeldet ist. Die App holt sich mit
//     ihrer Session einen Code und öffnet einen Link, der im Browser eine
//     eigene Session setzt.
//
// Gemeinsame Regeln: 60 s gültig, genau EINMAL einlösbar (DELETE … RETURNING —
// ein zweiter Versuch, auch parallel, findet keine Zeile mehr), in der DB nur
// der SHA-256-Hash. Abgelaufene Codes räumt der Job 'retention' weg.
import { createHash, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { handoffCodes } from '../db/schema.js';
import { randomToken, sha256hex } from '../lib/crypto.js';

export type HandoffPurpose = 'app-login' | 'web-session';

export const HANDOFF_CODE_TTL_MS = 60 * 1000;

/** PKCE-Challenge (S256): base64url ohne Padding von 32 Bytes = genau 43 Zeichen. */
export const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** PKCE-Verifier nach RFC 7636: 43–128 Zeichen aus dem „unreserved"-Zeichensatz. */
export const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

export async function createHandoffCode(
  userId: string,
  purpose: HandoffPurpose,
  opts: { challenge?: string; now?: number } = {},
): Promise<string> {
  const now = opts.now ?? Date.now();
  const code = randomToken();
  await db.insert(handoffCodes).values({
    id: uuidv7(),
    userId,
    purpose,
    codeHash: sha256hex(code),
    challenge: opts.challenge ?? null,
    expiresAt: now + HANDOFF_CODE_TTL_MS,
    createdAt: now,
  });
  return code;
}

export interface ConsumedHandoffCode {
  userId: string;
  challenge: string | null;
}

/**
 * Löst einen Code ein: Er ist danach in JEDEM Fall verbraucht — auch wenn er
 * schon abgelaufen war oder der Aufrufer am Verifier scheitert. Ein Code, der
 * nach einem Fehlversuch weiter gälte, ließe sich beliebig oft durchprobieren.
 * null = unbekannt, schon benutzt, abgelaufen oder für einen anderen Zweck.
 */
export async function consumeHandoffCode(
  code: string,
  purpose: HandoffPurpose,
  now = Date.now(),
): Promise<ConsumedHandoffCode | null> {
  const [row] = await db
    .delete(handoffCodes)
    .where(and(eq(handoffCodes.codeHash, sha256hex(code)), eq(handoffCodes.purpose, purpose)))
    .returning({
      userId: handoffCodes.userId,
      challenge: handoffCodes.challenge,
      expiresAt: handoffCodes.expiresAt,
    });
  if (!row || row.expiresAt <= now) return null;
  return { userId: row.userId, challenge: row.challenge };
}

/** Passt der Verifier der App zur gespeicherten Challenge? (S256, zeitkonstant) */
export function verifierMatchesChallenge(verifier: string, challenge: string): boolean {
  const expected = Buffer.from(challenge);
  const actual = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const BATCH = 1000;

/** Aufbewahrung: abgelaufene Codes in Portionen über den Primärschlüssel löschen. */
export async function cleanupExpiredHandoffCodes(now = Date.now()): Promise<number> {
  let deleted = 0;
  for (;;) {
    const rows = await db
      .select({ id: handoffCodes.id })
      .from(handoffCodes)
      .where(lt(handoffCodes.expiresAt, now))
      .limit(BATCH)
      .all();
    if (rows.length === 0) break;
    await db.delete(handoffCodes).where(
      inArray(
        handoffCodes.id,
        rows.map((r) => r.id),
      ),
    );
    deleted += rows.length;
    if (rows.length < BATCH) break;
  }
  return deleted;
}
