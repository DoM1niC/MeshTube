import { hash, verify } from '@node-rs/argon2';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { PublicUser } from '@meshtube/shared';
import type { Locale } from '@meshtube/shared/constants';
import { explicitLocaleOf, type LocaleSource } from '../lib/i18n.js';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { createDefaultChannel, slugifyHandle } from './channels.js';
import { mediaUrl } from './media.js';
import { getSettings } from './settings.js';
import { parseSensitivePrefs } from './sensitive.js';

export type DbUser = typeof users.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Konstanter Dummy-Hash (gleiche Argon2-Parameter wie echte Passwörter), um im
// Login die Antwortzeit anzugleichen: ohne ihn liefe verify() nur bei existierendem
// lokalen Konto → messbare Zeitdifferenz würde Enumeration von E-Mails/Benutzernamen
// erlauben (CWE-208), trotz einheitlicher Fehlermeldung.
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) dummyHashPromise = hash('meshtube-timing-dummy');
  return dummyHashPromise;
}

// Instanz-Moderation: Admins UND Moderatoren dürfen moderieren (Meldungen,
// fremde Videos/Kommentare löschen, Nutzer/Kanäle sperren). Verwaltung
// (Einstellungen, Runner, Rollen, Kontingente) bleibt Admins vorbehalten.
export function isInstanceModerator(user: Pick<DbUser, 'role'> | null | undefined): boolean {
  return user?.role === 'admin' || user?.role === 'moderator';
}

export function toPublicUser(user: DbUser): PublicUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    displayName: user.displayName,
    // mediaUrl() statt hartem Präfix — sonst bricht der Avatar, sobald
    // MEDIA_BASE_URL (separate Medien-Domain/CDN) gesetzt ist.
    avatarUrl: mediaUrl(user.avatarPath),
    role: user.role,
    authProvider: user.authProvider,
    sensitivePrefs: parseSensitivePrefs(user.sensitivePrefs),
    locale: user.locale,
  };
}

/**
 * Sprache merken, in der der Nutzer die Oberfläche benutzt — für alles, was
 * ohne Anfrage entsteht (Push-Nachrichten, Mails aus Hintergrund-Jobs).
 * `null` (die Anfrage sagt nichts, z. B. ein Skript) lässt den Stand stehen.
 */
/** Sprache der Anfrage merken; zurück kommt der Nutzer mit dem neuen Stand (für die Antwort). */
export async function withRememberedLocale<T extends DbUser>(
  user: T,
  req: LocaleSource,
): Promise<T> {
  const locale = explicitLocaleOf(req);
  await rememberUserLocale(user.id, locale);
  return locale ? { ...user, locale } : user;
}

export async function rememberUserLocale(userId: string, locale: Locale | null): Promise<void> {
  if (!locale) return;
  await db
    .update(users)
    .set({ locale })
    .where(and(eq(users.id, userId), or(isNull(users.locale), ne(users.locale, locale))));
}

// Eindeutigen Benutzernamen finden (für Ableitung, wenn keiner angegeben wurde —
// OIDC oder Registrierung ohne Feld). Nutzt dieselbe Slug-Logik wie Kanal-Handles.
async function findFreeUsername(tx: Tx | typeof db, base: string): Promise<string> {
  const slug = slugifyHandle(base);
  for (let i = 0; i < 100; i++) {
    const candidate = i === 0 ? slug : `${slug.slice(0, 26)}-${i + 1}`;
    const existing = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, candidate))
      .get();
    if (!existing) return candidate;
  }
  return `${slug.slice(0, 20)}-${uuidv7().slice(-8)}`;
}

async function userCount(): Promise<number> {
  const row = await db
    .select({ count: sql<number>`count(*)` })
    .from(users)
    .get();
  return row?.count ?? 0;
}

async function assertRegistrationAllowed(): Promise<void> {
  const settings = await getSettings();
  // Bootstrap: Der allererste Nutzer darf sich immer registrieren (wird Admin).
  if (settings.registrationMode === 'closed' && (await userCount()) > 0) {
    throw new ApiError(403, 'REGISTRATION_CLOSED', 'Die Registrierung ist geschlossen.');
  }
}

export async function createLocalUser(input: {
  email: string;
  password: string;
  displayName: string;
  // bereits normalisiert (kleingeschrieben) durch usernameSchema; fehlt er, wird abgeleitet
  username?: string;
}): Promise<DbUser> {
  const settings = await getSettings();
  if (!settings.authLocalEnabled) {
    throw new ApiError(403, 'AUTH_METHOD_DISABLED', 'Die lokale Anmeldung ist deaktiviert.');
  }
  await assertRegistrationAllowed();

  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName.trim();
  const passwordHash = await hash(input.password);

  // Transaktion, damit zwei gleichzeitige Registrierungen nicht beide Admin werden
  return await db.transaction(async (tx) => {
    const existing = await tx.select().from(users).where(eq(users.email, email)).get();
    if (existing) {
      throw new ApiError(409, 'EMAIL_TAKEN', 'Diese E-Mail-Adresse ist bereits registriert.');
    }
    let username: string;
    if (input.username) {
      const taken = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, input.username))
        .get();
      if (taken) {
        throw new ApiError(409, 'USERNAME_TAKEN', 'Dieser Benutzername ist bereits vergeben.');
      }
      username = input.username;
    } else {
      username = await findFreeUsername(tx, displayName);
    }
    const countRow = await tx
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .get();
    const role = (countRow?.count ?? 0) === 0 ? ('admin' as const) : ('user' as const);
    const user: typeof users.$inferInsert = {
      id: uuidv7(),
      email,
      username,
      passwordHash,
      displayName,
      role,
      authProvider: 'local',
      // Instanz-Defaults werden beim Anlegen KOPIERT (danach pro Nutzer änderbar)
      videoQuotaBytes: settings.defaultVideoQuotaBytes,
      videoQuotaDailyBytes: settings.defaultVideoQuotaDailyBytes,
      // Verifikationspflicht (Setting) betrifft nur neue lokale Konten; ohne
      // Pflicht gilt die Adresse sofort als bestätigt.
      emailVerifiedAt: settings.requireEmailVerification ? null : Date.now(),
      createdAt: Date.now(),
    };
    await tx.insert(users).values(user);
    await createDefaultChannel(tx, user.id, user.displayName, user.username ?? user.displayName);
    return (await tx.select().from(users).where(eq(users.id, user.id)).get())!;
  });
}

export async function verifyLocalLogin(identifier: string, password: string): Promise<DbUser> {
  const settings = await getSettings();
  if (!settings.authLocalEnabled) {
    throw new ApiError(403, 'AUTH_METHOD_DISABLED', 'Die lokale Anmeldung ist deaktiviert.');
  }
  // Ein gemeinsames Feld: enthält es '@', ist es eine E-Mail, sonst ein Benutzername.
  // Benutzernamen enthalten nie '@' (Zeichensatz) → eindeutige Unterscheidung.
  const value = identifier.trim().toLowerCase();
  const user = await db
    .select()
    .from(users)
    .where(value.includes('@') ? eq(users.email, value) : eq(users.username, value))
    .get();
  const invalid = new ApiError(
    401,
    'INVALID_CREDENTIALS',
    'E-Mail/Benutzername oder Passwort ist falsch.',
  );
  if (!user || !user.passwordHash) {
    // Gegen Dummy-Hash verifizieren, damit "existiert nicht"/"OIDC-Konto" zeitlich
    // nicht schneller antwortet als "falsches Passwort" (Enumeration-Schutz, CWE-208).
    await verify(await getDummyHash(), password).catch(() => false);
    throw invalid;
  }
  if (!(await verify(user.passwordHash, password))) throw invalid;
  if (user.bannedAt !== null) {
    throw new ApiError(403, 'BANNED', 'Dieses Konto ist gesperrt.');
  }
  // Verifikationspflicht: greift nur für Konten, die NACH Aktivierung des
  // Settings registriert wurden (Bestandskonten sind backfilled).
  if (settings.requireEmailVerification && user.emailVerifiedAt === null) {
    throw new ApiError(
      403,
      'EMAIL_UNVERIFIED',
      'Bitte bestätige zuerst deine E-Mail-Adresse (Link in der Registrierungs-Mail).',
    );
  }
  return user;
}

// ── Passwort-Reset + E-Mail-Bestätigung ─────────────────────────────────

/** Neues Passwort setzen (nur lokale Konten) und alle Sessions invalidieren. */
export async function resetPassword(userId: string, newPassword: string): Promise<void> {
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  if (!user || user.authProvider !== 'local') {
    throw new ApiError(400, 'NOT_LOCAL_ACCOUNT', 'Dieses Konto nutzt die SSO-Anmeldung.');
  }
  await storePasswordAndEndSessions(userId, newPassword, null);
}

/**
 * Passwort ändern, angemeldet (Einstellungen): nur lokale Konten, mit dem
 * aktuellen Passwort als Nachweis. Alle ANDEREN Sitzungen enden — die, aus der
 * die Änderung kommt, bleibt angemeldet.
 */
export async function changePassword(
  user: DbUser,
  currentPassword: string,
  newPassword: string,
  keepSessionToken: string | null,
): Promise<void> {
  if (user.authProvider !== 'local' || !user.passwordHash) {
    throw new ApiError(400, 'NOT_LOCAL_ACCOUNT', 'Dieses Konto nutzt die SSO-Anmeldung.');
  }
  // 400 statt 401: Ein 401 heißt für Clients „Sitzung abgelaufen" — die App
  // würde den Nutzer wegen eines Tippfehlers abmelden.
  if (!(await verify(user.passwordHash, currentPassword))) {
    throw new ApiError(400, 'INVALID_CURRENT_PASSWORD', 'Das aktuelle Passwort ist falsch.');
  }
  await storePasswordAndEndSessions(user.id, newPassword, keepSessionToken);
}

async function storePasswordAndEndSessions(
  userId: string,
  newPassword: string,
  keepSessionToken: string | null,
): Promise<void> {
  // Argon2id mit denselben (Standard-)Parametern wie bei der Registrierung
  const passwordHash = await hash(newPassword);
  // mediaEpoch mit erhöhen: Sessions zu löschen reicht nicht, denn bereits
  // ausgegebene Medien-Token hängen nicht an der Session. Ohne das läge im
  // Browser-Verlauf eine funktionierende URL auf geschützte Inhalte, die noch
  // 6–12 h weiter ausgeliefert würde — genau das, was ein neues Passwort
  // beenden soll.
  await db
    .update(users)
    .set({ passwordHash, mediaEpoch: sql`${users.mediaEpoch} + 1` })
    .where(eq(users.id, userId));
  // Bestehende Sessions raus — wer das Passwort ändert, will mögliche fremde
  // Sitzungen beenden. Beim Ändern aus einer Sitzung heraus bleibt diese eine.
  const { sessions } = await import('../db/schema.js');
  const { sha256hex } = await import('../lib/crypto.js');
  await db
    .delete(sessions)
    .where(
      keepSessionToken
        ? and(eq(sessions.userId, userId), ne(sessions.tokenHash, sha256hex(keepSessionToken)))
        : eq(sessions.userId, userId),
    );
  const { invalidateMediaAccess } = await import('./mediaAccess.js');
  invalidateMediaAccess();
}

/** Anzeigename ändern (nur lokale Konten — bei OIDC gleicht der Sync ihn mit dem SSO-Provider ab). */
export async function updateDisplayName(user: DbUser, displayName: string): Promise<DbUser> {
  if (user.authProvider === 'oidc') {
    throw new ApiError(403, 'OIDC_MANAGED', 'Der Name wird vom SSO-Provider verwaltet.');
  }
  await db.update(users).set({ displayName }).where(eq(users.id, user.id));
  return { ...user, displayName };
}

export async function markEmailVerified(userId: string): Promise<void> {
  await db.update(users).set({ emailVerifiedAt: Date.now() }).where(eq(users.id, userId));
}

export async function createOidcUser(input: {
  subject: string;
  email: string;
  displayName: string;
  // optionaler preferred_username-Claim; sonst wird aus dem Anzeigenamen abgeleitet
  preferredUsername?: string;
}): Promise<DbUser> {
  // Bewusst KEIN assertRegistrationAllowed(): Bei OIDC ist der externe Provider der
  // Türsteher — wen er authentifiziert, wird angelegt, auch bei geschlossener
  // Registrierung. (Die lokale Registrierung respektiert registrationMode weiterhin.)
  const email = input.email.trim().toLowerCase();
  const displayName = input.displayName.trim();
  const settings = await getSettings();

  return await db.transaction(async (tx) => {
    const existing = await tx.select().from(users).where(eq(users.email, email)).get();
    if (existing) {
      throw new ApiError(
        409,
        'EMAIL_COLLISION',
        'Zu dieser E-Mail existiert bereits ein Konto mit anderem Anmeldeweg.',
      );
    }
    // Benutzername aus preferred_username (falls vorhanden) oder Anzeigenamen — immer eindeutig.
    const username = await findFreeUsername(tx, input.preferredUsername || displayName);
    const countRow = await tx
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .get();
    const role = (countRow?.count ?? 0) === 0 ? ('admin' as const) : ('user' as const);
    const user: typeof users.$inferInsert = {
      id: uuidv7(),
      email,
      username,
      passwordHash: null,
      displayName,
      role,
      authProvider: 'oidc',
      oidcSubject: input.subject,
      videoQuotaBytes: settings.defaultVideoQuotaBytes,
      videoQuotaDailyBytes: settings.defaultVideoQuotaDailyBytes,
      // SSO verantwortet die Adresse → gilt immer als bestätigt
      emailVerifiedAt: Date.now(),
      createdAt: Date.now(),
    };
    await tx.insert(users).values(user);
    await createDefaultChannel(tx, user.id, user.displayName, user.username ?? user.displayName);
    return (await tx.select().from(users).where(eq(users.id, user.id)).get())!;
  });
}

export async function findUserByOidcSubject(subject: string): Promise<DbUser | undefined> {
  return await db.select().from(users).where(eq(users.oidcSubject, subject)).get();
}

export async function findUserById(id: string): Promise<DbUser | undefined> {
  return await db.select().from(users).where(eq(users.id, id)).get();
}
