import type { Redis } from 'ioredis';
import { sha256hex } from '../lib/crypto.js';
import { ApiError } from '../lib/errors.js';

// Brute-Force-Schutz pro Konto: nach zu vielen Fehlversuchen wird der Login für
// dieses Konto zeitweise gesperrt (unabhängig vom IP-Rate-Limit, das hinter
// einem Proxy leicht umgangen werden kann). Zähler in Valkey mit
// In-Memory-Fallback, damit Tests und ein Valkey-Ausfall nicht scheitern.
const MAX_ATTEMPTS = 10; // erlaubte Fehlversuche pro Fenster
const LOCK_SECONDS = 15 * 60; // Zähl-/Sperrfenster

const memory = new Map<string, { count: number; expires: number }>();

function keyFor(identifier: string): string {
  return `login:fail:${sha256hex(identifier.trim().toLowerCase()).slice(0, 32)}`;
}

function cleanupMemory(now: number): void {
  if (memory.size < 5000) return;
  for (const [k, e] of memory) if (e.expires < now) memory.delete(k);
}

async function currentCount(redis: Redis, key: string): Promise<number> {
  try {
    const value = await redis.get(key);
    return value ? Number(value) : 0;
  } catch {
    const entry = memory.get(key);
    return entry && entry.expires > Date.now() ? entry.count : 0;
  }
}

// Vor dem Passwort-Check: sperrt, wenn das Konto zu viele Fehlversuche hat.
export async function assertLoginAllowed(redis: Redis, identifier: string): Promise<void> {
  if (identifier.trim() === '') return;
  const count = await currentCount(redis, keyFor(identifier));
  if (count >= MAX_ATTEMPTS) {
    throw new ApiError(
      429,
      'TOO_MANY_ATTEMPTS',
      'Zu viele Fehlversuche. Bitte in einigen Minuten erneut versuchen.',
    );
  }
}

// Nach falschem Login: Zähler erhöhen (mit Ablauf).
export async function recordLoginFailure(redis: Redis, identifier: string): Promise<void> {
  const key = keyFor(identifier);
  try {
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, LOCK_SECONDS);
    return;
  } catch {
    // Valkey down → In-Memory-Fallback
  }
  const now = Date.now();
  const entry = memory.get(key);
  if (entry && entry.expires > now) entry.count += 1;
  else memory.set(key, { count: 1, expires: now + LOCK_SECONDS * 1000 });
  cleanupMemory(now);
}

// Nach erfolgreichem Login: Zähler zurücksetzen.
export async function clearLoginFailures(redis: Redis, identifier: string): Promise<void> {
  const key = keyFor(identifier);
  try {
    await redis.del(key);
  } catch {
    // ignorieren — Memory-Eintrag wird unten entfernt bzw. läuft ab
  }
  memory.delete(key);
}
