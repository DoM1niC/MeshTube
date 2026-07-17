import { hash, verify } from '@node-rs/argon2';
import { eq, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { PublicUser } from '@meshtube/shared';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { createDefaultChannel } from './channels.js';
import { getSettings } from './settings.js';

export type DbUser = typeof users.$inferSelect;

export function toPublicUser(user: DbUser): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarPath ? `/media/${user.avatarPath}` : null,
    role: user.role,
    authProvider: user.authProvider,
  };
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
}): Promise<DbUser> {
  const settings = await getSettings();
  if (!settings.authLocalEnabled) {
    throw new ApiError(403, 'AUTH_METHOD_DISABLED', 'Die lokale Anmeldung ist deaktiviert.');
  }
  await assertRegistrationAllowed();

  const email = input.email.trim().toLowerCase();
  const passwordHash = await hash(input.password);

  // Transaktion, damit zwei gleichzeitige Registrierungen nicht beide Admin werden
  return await db.transaction(async (tx) => {
    const existing = await tx.select().from(users).where(eq(users.email, email)).get();
    if (existing) {
      throw new ApiError(409, 'EMAIL_TAKEN', 'Diese E-Mail-Adresse ist bereits registriert.');
    }
    const countRow = await tx
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .get();
    const role = (countRow?.count ?? 0) === 0 ? ('admin' as const) : ('user' as const);
    const user: typeof users.$inferInsert = {
      id: uuidv7(),
      email,
      passwordHash,
      displayName: input.displayName.trim(),
      role,
      authProvider: 'local',
      createdAt: Date.now(),
    };
    await tx.insert(users).values(user);
    await createDefaultChannel(tx, user.id, user.displayName);
    return (await tx.select().from(users).where(eq(users.id, user.id)).get())!;
  });
}

export async function verifyLocalLogin(email: string, password: string): Promise<DbUser> {
  const settings = await getSettings();
  if (!settings.authLocalEnabled) {
    throw new ApiError(403, 'AUTH_METHOD_DISABLED', 'Die lokale Anmeldung ist deaktiviert.');
  }
  const user = await db
    .select()
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .get();
  const invalid = new ApiError(401, 'INVALID_CREDENTIALS', 'E-Mail oder Passwort ist falsch.');
  if (!user || !user.passwordHash) throw invalid;
  if (!(await verify(user.passwordHash, password))) throw invalid;
  if (user.bannedAt !== null) {
    throw new ApiError(403, 'BANNED', 'Dieses Konto ist gesperrt.');
  }
  return user;
}

export async function createOidcUser(input: {
  subject: string;
  email: string;
  displayName: string;
}): Promise<DbUser> {
  await assertRegistrationAllowed();
  const email = input.email.trim().toLowerCase();

  return await db.transaction(async (tx) => {
    const existing = await tx.select().from(users).where(eq(users.email, email)).get();
    if (existing) {
      throw new ApiError(
        409,
        'EMAIL_COLLISION',
        'Zu dieser E-Mail existiert bereits ein Konto mit anderem Anmeldeweg.',
      );
    }
    const countRow = await tx
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .get();
    const role = (countRow?.count ?? 0) === 0 ? ('admin' as const) : ('user' as const);
    const user: typeof users.$inferInsert = {
      id: uuidv7(),
      email,
      passwordHash: null,
      displayName: input.displayName.trim(),
      role,
      authProvider: 'oidc',
      oidcSubject: input.subject,
      createdAt: Date.now(),
    };
    await tx.insert(users).values(user);
    await createDefaultChannel(tx, user.id, user.displayName);
    return (await tx.select().from(users).where(eq(users.id, user.id)).get())!;
  });
}

export async function findUserByOidcSubject(subject: string): Promise<DbUser | undefined> {
  return await db.select().from(users).where(eq(users.oidcSubject, subject)).get();
}

export async function findUserById(id: string): Promise<DbUser | undefined> {
  return await db.select().from(users).where(eq(users.id, id)).get();
}
