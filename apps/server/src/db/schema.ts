import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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

export const channels = sqliteTable('channels', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  handle: text('handle').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  avatarPath: text('avatar_path'),
  bannerPath: text('banner_path'),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at').notNull(),
});

export const videos = sqliteTable('videos', {
  id: text('id').primaryKey(),
  channelId: text('channel_id')
    .notNull()
    .references(() => channels.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  visibility: text('visibility', { enum: ['public', 'unlisted', 'private'] })
    .notNull()
    .default('public'),
  status: text('status', { enum: ['uploading', 'queued', 'processing', 'ready', 'failed'] })
    .notNull()
    .default('uploading'),
  isShort: integer('is_short', { mode: 'boolean' }).notNull().default(false),
  durationSeconds: integer('duration_seconds'),
  originalPath: text('original_path'),
  thumbnailPath: text('thumbnail_path'),
  publishedAt: integer('published_at'),
  createdAt: integer('created_at').notNull(),
});

export const tags = sqliteTable('tags', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
});

export const videoTags = sqliteTable(
  'video_tags',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.videoId, t.tagId] })],
);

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
