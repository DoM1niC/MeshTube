import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Key-Value-Tabelle für Admin-/Instanz-Einstellungen (JSON-codierte Werte).
export const instanceSettings = sqliteTable('instance_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  // null bei OIDC-Konten — die haben kein lokales Passwort
  passwordHash: text('password_hash'),
  displayName: text('display_name').notNull(),
  avatarPath: text('avatar_path'),
  role: text('role', { enum: ['admin', 'user'] })
    .notNull()
    .default('user'),
  authProvider: text('auth_provider', { enum: ['local', 'oidc'] }).notNull(),
  oidcSubject: text('oidc_subject').unique(),
  // Refresh-Token verschlüsselt (AES-256-GCM mit APP_SECRET) für den Intervall-Sync
  oidcRefreshTokenEnc: text('oidc_refresh_token_enc'),
  oidcLastSyncAt: integer('oidc_last_sync_at'),
  createdAt: integer('created_at').notNull(),
});

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: integer('expires_at').notNull(),
  userAgent: text('user_agent'),
  createdAt: integer('created_at').notNull(),
});
