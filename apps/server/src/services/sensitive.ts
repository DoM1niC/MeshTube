// Sensible Inhalte (NSFW): effektive Anzeige-Richtlinie pro Zuschauer.
// Auflösungsreihenfolge je Kategorie: Nutzer-Override der Kategorie →
// globale Nutzer-Wahl → Instanz-Standard. Gäste bekommen den Instanz-Standard.
import {
  sensitivePrefsSchema,
  type SensitivePolicy,
  type SensitivePrefs,
  type SensitiveType,
} from '@meshtube/shared';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { getSettings } from './settings.js';
import type { DbUser } from './users.js';

export const SENSITIVE_TYPES: SensitiveType[] = ['other', 'violent', 'sexual'];

export function parseSensitivePrefs(raw: string | null | undefined): SensitivePrefs | null {
  if (!raw) return null;
  try {
    return sensitivePrefsSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function effectiveSensitivePolicy(
  prefs: SensitivePrefs | null,
  instanceDefault: SensitivePolicy,
  type: SensitiveType,
): SensitivePolicy {
  const categoryOverride = type === 'violent' ? prefs?.violent : type === 'sexual' ? prefs?.sexual : null;
  return categoryOverride ?? prefs?.default ?? instanceDefault;
}

// Kategorien, die für diesen Zuschauer aus Listen/Feeds/Suche herausgefiltert
// werden (Richtlinie „Verstecken"). Leeres Array = nichts filtern.
export async function hiddenSensitiveTypes(user: DbUser | undefined | null): Promise<SensitiveType[]> {
  const { sensitiveDefaultPolicy } = await getSettings();
  const prefs = parseSensitivePrefs(user?.sensitivePrefs);
  return SENSITIVE_TYPES.filter(
    (type) => effectiveSensitivePolicy(prefs, sensitiveDefaultPolicy, type) === 'hide',
  );
}

// Variante für Services, die nur die Nutzer-ID haben (personalisierte Feeds).
export async function hiddenSensitiveTypesByUserId(
  userId: string | null | undefined,
): Promise<SensitiveType[]> {
  const user = userId ? await db.select().from(users).where(eq(users.id, userId)).get() : null;
  return hiddenSensitiveTypes(user);
}
