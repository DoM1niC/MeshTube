import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// Key-Value-Tabelle für Admin-/Instanz-Einstellungen (JSON-codierte Werte).
export const instanceSettings = sqliteTable('instance_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull().unique(),
    // Anmelde-Benutzername (Alternative zur E-Mail), kleingeschrieben, global eindeutig.
    // Nullable wegen Bestandsnutzer-Migration; im App-Code stets gesetzt (Backfill aus Handle).
    username: text('username'),
    // null bei OIDC-Konten — die haben kein lokales Passwort
    passwordHash: text('password_hash'),
    displayName: text('display_name').notNull(),
    avatarPath: text('avatar_path'),
    role: text('role', { enum: ['admin', 'moderator', 'user'] })
      .notNull()
      .default('user'),
    authProvider: text('auth_provider', { enum: ['local', 'oidc'] }).notNull(),
    oidcSubject: text('oidc_subject').unique(),
    // Refresh-Token verschlüsselt (AES-256-GCM mit APP_SECRET) für den Intervall-Sync
    oidcRefreshTokenEnc: text('oidc_refresh_token_enc'),
    oidcLastSyncAt: integer('oidc_last_sync_at'),
    // gesetzt = Nutzer ist gesperrt (Login blockiert, Sessions ungültig)
    bannedAt: integer('banned_at'),
    // Widerruf für Medien-Token: fließt in die Token-Signatur ein. Hochzählen
    // (Sperre, Rollenwechsel, Abmelden, Passwortwechsel) entwertet ALLE
    // ausgegebenen Medien-URLs dieses Nutzers mit einem einzigen UPDATE.
    mediaEpoch: integer('media_epoch').notNull().default(0),
    // Livestreaming-Freigabe (relevant nur bei livestreamPermission='selected'; Admins immer)
    canLivestream: integer('can_livestream', { mode: 'boolean' }).notNull().default(false),
    // Speicherkontingente (Bytes; -1 = unbegrenzt). Beim Anlegen aus den
    // Instanz-Defaults kopiert, danach pro Nutzer im Admin-Panel änderbar.
    videoQuotaBytes: integer('video_quota_bytes').notNull().default(-1),
    // Upload-Volumen der letzten 24 Stunden (rollierendes Fenster)
    videoQuotaDailyBytes: integer('video_quota_daily_bytes').notNull().default(-1),
    // Benachrichtigungs-Einstellungen (JSON, Gruppen-Toggles; null = alles an)
    notificationPrefs: text('notification_prefs'),
    // Richtlinie für sensible Inhalte (JSON { default?, violent?, sexual? };
    // null bzw. fehlende Felder = Instanz-Standard)
    sensitivePrefs: text('sensitive_prefs'),
    // Ausgeblendete Feed-Inhalte (JSON { categories: [catId], tags: [name] });
    // in „Für dich" + Shorts-Zufallsfeed ausgeschlossen. null = nichts ausgeblendet
    hiddenPrefs: text('hidden_prefs'),
    // E-Mail bestätigt (Unix-ms). Bestandskonten werden in der Migration
    // backfilled; null blockt den Login nur, wenn requireEmailVerification an
    // ist. OIDC-Konten gelten immer als bestätigt (SSO verantwortet die Adresse).
    emailVerifiedAt: integer('email_verified_at'),
    // Zeitpunkt, zu dem das Interessenprofil einmalig aus Altdaten (Likes,
    // Verlauf, Abos) erzeugt wurde. Ohne diesen Backfill stünden Bestandsnutzer
    // nach dem Deploy mit einem leeren Profil da. null = noch nicht geschehen.
    interestsSeededAt: integer('interests_seeded_at'),
    // Oberflächensprache ('de' | 'en') für alles, was OHNE Anfrage entsteht —
    // Push-Nachrichten, Mails aus Hintergrund-Jobs. Gesetzt bei Registrierung/
    // Anmeldung und wenn der Nutzer die Sprache wechselt. null = Deutsch.
    locale: text('locale', { enum: ['de', 'en'] }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [uniqueIndex('users_username_unique').on(t.username)],
);

// Einmal-Tokens für Passwort-Reset + E-Mail-Bestätigung. Nur der SHA-256-Hash
// liegt in der DB (Klartext steht ausschließlich im Mail-Link).
export const authTokens = sqliteTable(
  'auth_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose', { enum: ['password-reset', 'verify-email'] }).notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('auth_tokens_user_idx').on(t.userId)],
);

// Einmal-Codes, die eine Anmeldung von einer Welt in die andere tragen
// (services/handoffCodes.ts): OIDC im Browser → native App ('app-login', mit
// PKCE-Challenge der App) und native App → Browser für Studio/Verwaltung
// ('web-session'). 60 s gültig, genau einmal einlösbar, nur der SHA-256-Hash
// liegt hier. Abgelaufenes räumt der stündliche Job 'retention' weg.
export const handoffCodes = sqliteTable(
  'handoff_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose', { enum: ['app-login', 'web-session'] }).notNull(),
    codeHash: text('code_hash').notNull().unique(),
    // base64url(SHA-256(verifier)) der App — nur bei 'app-login'
    challenge: text('challenge'),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('handoff_codes_user_idx').on(t.userId)],
);

// Anmeldung am Fernseher über ein zweites Gerät (wie YouTube): Der Fernseher
// zeigt einen kurzen Code, ein angemeldetes Handy bestätigt ihn, der Fernseher
// holt sich daraufhin eine eigene Session. Vom Geräte-Geheimnis, mit dem der
// Fernseher nachfragt, liegt nur der SHA-256-Hash hier. Kurzlebig (10 min),
// der Wartungs-Tick räumt Abgelaufenes weg (services/deviceLogins.ts).
export const deviceLogins = sqliteTable(
  'device_logins',
  {
    id: text('id').primaryKey(),
    userCode: text('user_code').notNull().unique(),
    deviceCodeHash: text('device_code_hash').notNull().unique(),
    deviceName: text('device_name').notNull(),
    status: text('status', { enum: ['pending', 'approved', 'denied', 'consumed'] }).notNull(),
    // wer bestätigt hat — die Session des Fernsehers gehört diesem Nutzer
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    decidedAt: integer('decided_at'),
  },
  (t) => [index('device_logins_user_idx').on(t.userId)],
);

// Fernseher als Wiedergabeziel („Auf dem Fernseher abspielen", services/cast.ts).
// Ein Eintrag je Gerät; das Geräte-Geheimnis liegt nur beim Fernseher
// (localStorage), hier steht sein SHA-256.
export const castScreens = sqliteTable(
  'cast_screens',
  {
    id: text('id').primaryKey(),
    secretHash: text('secret_hash').notNull().unique(),
    name: text('name').notNull(),
    // Konto, mit dem der Fernseher zuletzt verbunden war — dessen eigene Geräte
    // sehen ihn ohne Kopplung. null = abgemeldet. Wird bei jedem Verbinden
    // nachgezogen; ein Abmelden am Fernseher nimmt die Sichtbarkeit also mit.
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    // Kopplungscode (8 Ziffern, 10 min, einmal einlösbar) — höchstens einer je Gerät
    linkCode: text('link_code').unique(),
    linkCodeExpiresAt: integer('link_code_expires_at'),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
  },
  (t) => [index('cast_screens_user_idx').on(t.userId)],
);

// Per Code gekoppelte Konten: dürfen den Fernseher steuern, auch wenn er mit
// einem anderen (oder keinem) Konto angemeldet ist. Entfernen können beide Seiten.
export const castLinks = sqliteTable(
  'cast_links',
  {
    screenId: text('screen_id')
      .notNull()
      .references(() => castScreens.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [
    primaryKey({ columns: [t.screenId, t.userId] }),
    index('cast_links_user_idx').on(t.userId),
  ],
);

// Protokoll aller Admin-Aktionen (wer, was, wann)
export const auditLog = sqliteTable('audit_log', {
  id: text('id').primaryKey(),
  actorId: text('actor_id').notNull(),
  actorEmail: text('actor_email').notNull(),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  detail: text('detail'),
  createdAt: integer('created_at').notNull(),
});

export const channels = sqliteTable(
  'channels',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    handle: text('handle').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    // Soziale Netzwerke / Kontakte: JSON-Array [{ platform, url, label? }]
    links: text('links').notNull().default('[]'),
    avatarPath: text('avatar_path'),
    bannerPath: text('banner_path'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    // Sichtbarkeit des Kanals + ALLER seiner Inhalte:
    //  public     = alle (Standard)
    //  registered = nur eingeloggte Nutzer
    //  private    = nur Inhaber/Bearbeiter/Admin
    //  circle     = zusätzlich ausgewählte Nutzer (channel_audience_members)
    // Alles außer 'public' schließt Kanal + Videos aus Feeds/Suche/Föderation aus.
    audience: text('audience', { enum: ['public', 'registered', 'private', 'circle'] })
      .notNull()
      .default('public'),
    // Admin-Sperre: gesetzt = Kanal + Videos sind öffentlich unsichtbar (Moderation)
    bannedAt: integer('banned_at'),
    // ActivityPub-Schlüsselpaar (privater Schlüssel verschlüsselt mit APP_SECRET)
    apPublicKeyPem: text('ap_public_key_pem'),
    apPrivateKeyPemEnc: text('ap_private_key_pem_enc'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('channels_user_idx').on(t.userId)],
);

// Geteilte Kanäle: Bearbeiter dürfen Inhalte verwalten (Upload, Video-/Kanal-
// Bearbeitung, Live), aber NICHT löschen/übertragen/Bearbeiter verwalten.
// Der Inhaber ist channels.userId (steht nicht in dieser Tabelle).
export const channelEditors = sqliteTable(
  'channel_editors',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.userId] }),
    index('channel_editors_user_idx').on(t.userId),
  ],
);

// „Kreis": erlaubte Zuschauer bei channels.audience='circle' — zusätzlich zu
// Inhaber/Bearbeitern/Admins. Registrierte Nutzer der Instanz.
export const channelAudienceMembers = sqliteTable(
  'channel_audience_members',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.userId] }),
    index('channel_audience_members_user_idx').on(t.userId),
  ],
);

// Bekannte Actors anderer Instanzen (PeerTube-Kanäle, MeshTube-Kanäle, …)
export const remoteActors = sqliteTable('remote_actors', {
  id: text('id').primaryKey(),
  uri: text('uri').notNull().unique(),
  type: text('type').notNull().default('Group'),
  // name@domain für die Anzeige
  handle: text('handle').notNull(),
  domain: text('domain').notNull(),
  name: text('name').notNull().default(''),
  inboxUrl: text('inbox_url').notNull(),
  sharedInboxUrl: text('shared_inbox_url'),
  publicKeyPem: text('public_key_pem'),
  avatarUrl: text('avatar_url'),
  // Banner des Remote-Kanals (AP-`image`), roh referenziert wie avatarUrl
  bannerUrl: text('banner_url'),
  // Kanalbeschreibung (AP-`summary`) für den „Über"-Bereich
  description: text('description'),
  lastFetchedAt: integer('last_fetched_at'),
  createdAt: integer('created_at').notNull(),
});

// Medien-Politik je fremdem HOST: Darf der Browser die HLS-Dateien dieses
// Servers direkt laden, oder müssen sie durch unseren Proxy?
//
// Warum pro Host und nicht pro Actor: Die Playlists/Segmente liegen häufig auf
// einer eigenen Objektspeicher- oder CDN-Domain, die sich viele Actors teilen —
// und ob CORS funktioniert, ist eine Eigenschaft des ausliefernden Servers,
// nicht des Kanals.
export const remoteMediaHosts = sqliteTable('remote_media_hosts', {
  host: text('host').primaryKey(),
  // 'auto' = das Prüfergebnis entscheidet; 'always'/'never' = Admin-Vorgabe
  mode: text('mode', { enum: ['auto', 'always', 'never'] })
    .notNull()
    .default('auto'),
  // Ergebnis der CORS-Probe: true = Browser darf direkt laden, false = nicht,
  // NULL = noch nicht geprüft (dann wird direkt ausgeliefert, mit Fallback)
  corsOk: integer('cors_ok', { mode: 'boolean' }),
  // Befund der letzten Probe: ok | duplicate-header | missing-header |
  // origin-mismatch | unreachable | client-reports
  reason: text('reason'),
  checkedAt: integer('checked_at'),
  // Zuletzt gesehene HLS-URL dieses Hosts — Probe-Ziel für die CORS-Prüfung
  // (auch für „Neu prüfen" im Admin, lange nachdem das Video ausgeliefert wurde)
  sampleUrl: text('sample_url'),
  // Fehlermeldungen der Player. Ab REPORTS_UNTIL_PROXY wird auch dann geproxyt,
  // wenn die Serverprobe nichts fand (Hotlink-Schutz, Geo-Sperre, …).
  failures: integer('failures').notNull().default(0),
  lastFailureAt: integer('last_failure_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

// Remote-Actor folgt einem lokalen Kanal
export const channelFollowers = sqliteTable(
  'channel_followers',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    remoteActorId: text('remote_actor_id')
      .notNull()
      .references(() => remoteActors.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.remoteActorId] }),
    index('channel_followers_remote_actor_idx').on(t.remoteActorId),
  ],
);

// Lokaler Nutzer abonniert einen lokalen Kanal ODER einen Remote-Actor
export const follows = sqliteTable(
  'follows',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    channelId: text('channel_id').references(() => channels.id, { onDelete: 'cascade' }),
    remoteActorId: text('remote_actor_id').references(() => remoteActors.id, {
      onDelete: 'cascade',
    }),
    // Follow an Remote-Instanz bestätigt (Accept empfangen)
    accepted: integer('accepted', { mode: 'boolean' }).notNull().default(true),
    // Benachrichtigungsstufe (YouTube-Stil): all = jede Veröffentlichung, none = stumm
    notifyLevel: text('notify_level', { enum: ['all', 'personalized', 'none'] })
      .notNull()
      .default('personalized'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    // Abo-Auflösung (subscribedChannelIds) + Abonnenten-Benachrichtigungen
    index('follows_user_idx').on(t.userId),
    index('follows_channel_idx').on(t.channelId),
    index('follows_remote_actor_idx').on(t.remoteActorId),
  ],
);

// Von einem Nutzer blockierte Kanäle: deren Videos/Shorts verschwinden aus
// Feeds, Empfehlungen und Suche. Verwalten (Freigeben) unter /settings.
// Analog zu follows: lokaler Kanal ODER föderierter Actor (genau eins gesetzt).
export const channelBlocks = sqliteTable(
  'channel_blocks',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    channelId: text('channel_id').references(() => channels.id, { onDelete: 'cascade' }),
    remoteActorId: text('remote_actor_id').references(() => remoteActors.id, {
      onDelete: 'cascade',
    }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('channel_blocks_user_idx').on(t.userId),
    // je Nutzer höchstens ein Block pro (Remote-)Kanal (NULL zählt als distinct,
    // stört nicht, da für lokale Blocks channelId und für remote remoteActorId gesetzt ist)
    uniqueIndex('channel_blocks_user_channel_uq').on(t.userId, t.channelId),
    uniqueIndex('channel_blocks_user_remote_uq').on(t.userId, t.remoteActorId),
    index('channel_blocks_remote_actor_idx').on(t.remoteActorId),
    index('channel_blocks_channel_idx').on(t.channelId),
  ],
);

// Benachrichtigungen (Glocke): neue Videos abonnierter Kanäle, Kommentare, Antworten.
// video/comment/actor bewusst OHNE Fremdschlüssel — gelöschte Ziele werden beim
// Ausliefern defensiv behandelt (Eintrag übersprungen statt kaputter Links).
export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type', {
      enum: [
        'new-video',
        'comment-reply',
        'video-comment',
        'comment-mention',
        'live',
        'vod-ready',
        'collab-invite',
        'collab-accepted',
      ],
    }).notNull(),
    videoId: text('video_id'),
    commentId: text('comment_id'),
    actorUserId: text('actor_user_id'),
    actorChannelId: text('actor_channel_id'),
    readAt: integer('read_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('notifications_user_created_idx').on(t.userId, t.createdAt),
    // Aufbewahrung (services/retention.ts) löscht alte gelesene über ALLE Nutzer
    index('notifications_created_idx').on(t.createdAt),
  ],
);

// Push-Ziele der App (UnifiedPush im Test, FCM später): ein Endpoint pro Gerät
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['unifiedpush', 'fcm', 'webpush'] }).notNull(),
    endpoint: text('endpoint').notNull().unique(),
    // Nur webpush: JSON {p256dh, auth} der Browser-Subscription (RFC-8291-Schlüssel)
    keysJson: text('keys_json'),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
  },
  (t) => [index('push_subscriptions_user_idx').on(t.userId)],
);

// Wiedergabeverlauf (nur eingeloggte Nutzer; ein Eintrag pro Video, watchedAt aktualisiert)
export const watchHistory = sqliteTable(
  'watch_history',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    watchedAt: integer('watched_at').notNull(),
    // Wiedergabe-Fortschritt (sitzungsübergreifend, „Weiterschauen"). Nur Videos,
    // keine Shorts. completed=true, wenn nahezu zu Ende geschaut.
    positionSeconds: integer('position_seconds').notNull().default(0),
    durationSeconds: integer('duration_seconds'),
    completed: integer('completed', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.videoId] }),
    index('watch_history_video_idx').on(t.videoId),
  ],
);

// Auslieferungs-Gedächtnis: WAS wurde diesem Nutzer WANN in WELCHER Feed-Sitzung
// gezeigt? Das ist die Grundlage der mengenbasierten Paginierung — Seite k+1 ist
// „die besten Kandidaten, die in dieser Sitzung noch nicht ausgeliefert wurden".
// Dadurch können Duplikate beim Nachladen strukturell nicht mehr entstehen (der
// alte OFFSET über eine bei jedem Request neu gewürfelte Sortierung war genau das).
// Eine Zeile je Nutzer+Item (Upsert) — die Tabelle wächst also mit
// Nutzer × gesehene Videos, nicht mit jeder einzelnen Impression.
export const feedImpressions = sqliteTable(
  'feed_impressions',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // videos.id ODER remote_videos.id — bewusst OHNE Fremdschlüssel, damit beide
    // Item-Arten in einer Tabelle liegen; verwaiste Zeilen räumt die GC weg.
    itemId: text('item_id').notNull(),
    // Zuletzt bespielte Fläche: 'shorts' = Swipe-Feed, 'home' = Startseite
    surface: text('surface', { enum: ['shorts', 'home'] }).notNull(),
    // Feed-Sitzung: alle Seiten EINES Durchwischens teilen dieselbe ID
    sessionId: text('session_id').notNull(),
    sessionPage: integer('session_page').notNull().default(1),
    firstServedAt: integer('first_served_at').notNull(),
    lastServedAt: integer('last_served_at').notNull(),
    servedCount: integer('served_count').notNull().default(1),
    // AUSGELIEFERT ist nicht GESEHEN: eine Seite enthält 24 Items, der Nutzer
    // wischt vielleicht drei davon an. Nur was wirklich auf dem Schirm war
    // (Rückmeldung des Clients), bekommt eine Wiedervorlage-Sperre — sonst
    // verbrennt ein einziger Feed-Aufruf zwei Dutzend Shorts.
    // null = nur ausgeliefert, nie angesehen.
    lastSeenAt: integer('last_seen_at'),
    seenCount: integer('seen_count').notNull().default(0),
    // Rückmeldung des Clients (Batch-Endpunkt) — 0/'none', solange nichts kam
    dwellMs: integer('dwell_ms').notNull().default(0),
    outcome: text('outcome', { enum: ['none', 'skip', 'watch', 'complete'] })
      .notNull()
      .default('none'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.itemId] }),
    index('feed_impressions_session_idx').on(t.userId, t.sessionId),
    index('feed_impressions_served_idx').on(t.userId, t.lastServedAt),
    // Aufbewahrung: abgelaufene Einträge über alle Nutzer finden (auch inaktive)
    index('feed_impressions_last_served_idx').on(t.lastServedAt),
  ],
);

// Gewichtetes Interessenprofil: woran hat dieser Nutzer Interesse gezeigt?
// weight in MILLI-Punkten (Integer) — kein Float, damit SQLite und PostgreSQL
// (Phase 9) bitgleich rechnen. refId ist polymorph (tags.id / video_categories.id
// / channels.id) und bewusst ohne Fremdschlüssel; verwaiste Zeilen sind harmlos.
// Das Abklingen passiert LAZY über updatedAt (siehe services/interests.ts) — es
// gibt also keine Abhängigkeit von einem Cron-Job.
export const userInterests = sqliteTable(
  'user_interests',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['tag', 'category', 'channel'] }).notNull(),
    refId: text('ref_id').notNull(),
    weight: integer('weight').notNull().default(0),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.refId] })],
);

// Videos gefolgter Remote-Kanäle (nur Metadaten — Wiedergabe direkt von der Quelle)
export const remoteVideos = sqliteTable(
  'remote_videos',
  {
    id: text('id').primaryKey(),
    remoteActorId: text('remote_actor_id')
      .notNull()
      .references(() => remoteActors.id, { onDelete: 'cascade' }),
    uri: text('uri').notNull().unique(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    durationSeconds: integer('duration_seconds'),
    // Story-Erkennung wie lokal: Dauer ≤ shortMaxSeconds ⇒ Short (beim Upsert berechnet)
    isShort: integer('is_short', { mode: 'boolean' }).notNull().default(false),
    // Zähler der Origin-Instanz (AP: views-Zahl + likes/dislikes/comments-Collections
    // mit totalItems) — beim Upsert/Backfill aktualisiert
    views: integer('views').notNull().default(0),
    likesCount: integer('likes_count').notNull().default(0),
    dislikesCount: integer('dislikes_count').notNull().default(0),
    commentsCount: integer('comments_count').notNull().default(0),
    // Kapitel der Origin (PeerTube hasParts): JSON [{"start":Sek,"title":"…"}] oder NULL
    chapters: text('chapters'),
    // Sensibel-Flag der Origin (AP sensitive:true) — Kategorien liefert AP nicht
    sensitive: integer('sensitive', { mode: 'boolean' }).notNull().default(false),
    thumbnailUrl: text('thumbnail_url'),
    hlsUrl: text('hls_url'),
    watchUrl: text('watch_url'),
    publishedAt: integer('published_at'),
    createdAt: integer('created_at').notNull(),
  },
  // Videos eines föderierten Kanals (Remote-Kanalseite, „Von Kanal", Aufräumen)
  // — ohne Index ein Scan über alle föderierten Videos
  (t) => [index('remote_videos_actor_published_idx').on(t.remoteActorId, t.publishedAt)],
);

// Eigene Reaktion lokaler Nutzer auf ein Remote-Video (Like/Dislike wird per
// ActivityPub an die Origin gesendet; hier nur der Toggle-Zustand + Zähler-Basis)
export const remoteVideoReactions = sqliteTable(
  'remote_video_reactions',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    remoteVideoId: text('remote_video_id')
      .notNull()
      .references(() => remoteVideos.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['like', 'dislike'] }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.remoteVideoId] }),
    index('remote_video_reactions_remote_video_idx').on(t.remoteVideoId),
  ],
);

// Kommentare zu Remote-Videos: eingehende (Autor = remote Actor, per
// comments-Collection der Origin gesynct) UND eigene (Autor = lokaler Nutzer,
// als AP-Note an die Origin gesendet). uri = AP-Note-ID (Dedup beim Sync).
export const remoteComments = sqliteTable(
  'remote_comments',
  {
    id: text('id').primaryKey(),
    remoteVideoId: text('remote_video_id')
      .notNull()
      .references(() => remoteVideos.id, { onDelete: 'cascade' }),
    uri: text('uri').notNull().unique(),
    // eine Antwort-Ebene wie lokal (parentId = remote_comments.id, kein FK — App-Logik)
    parentId: text('parent_id'),
    // Autor: genau eins von beiden gesetzt
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    remoteActorId: text('remote_actor_id').references(() => remoteActors.id, {
      onDelete: 'cascade',
    }),
    // Anzeigename des Remote-Autors (Fallback, falls der Actor nicht auflösbar ist)
    authorName: text('author_name'),
    text: text('text').notNull(),
    publishedAt: integer('published_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('remote_comments_video_idx').on(t.remoteVideoId, t.publishedAt),
    index('remote_comments_remote_actor_idx').on(t.remoteActorId),
    index('remote_comments_user_idx').on(t.userId),
  ],
);

// Feste, im Admin verwaltete Video-Kategorien (kuratierte Liste, kein Freitext).
export const videoCategories = sqliteTable('video_categories', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  // Sortierreihenfolge in Auswahl/Filter (kleiner = weiter vorne)
  position: integer('position').notNull().default(0),
  createdAt: integer('created_at').notNull(),
});

export const videos = sqliteTable(
  'videos',
  {
    id: text('id').primaryKey(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    // optionale Kategorie; beim Löschen der Kategorie → null (Video bleibt bestehen)
    categoryId: text('category_id').references(() => videoCategories.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    // public   = überall sichtbar (Feeds, Suche, Föderation)
    // unlisted = nur per Direktlink
    // private  = nur Inhaber/Bearbeiter/Admin
    // circle   = zusätzlich die Nutzer in video_audience_members
    visibility: text('visibility', { enum: ['public', 'unlisted', 'private', 'circle'] })
      .notNull()
      .default('public'),
    status: text('status', { enum: ['uploading', 'queued', 'processing', 'ready', 'failed'] })
      .notNull()
      .default('uploading'),
    isShort: integer('is_short', { mode: 'boolean' }).notNull().default(false),
    // Nutzer-Wahl beim Upload/Bearbeiten: 'auto' = Dauer-Regel (≤ shortMaxSeconds ⇒
    // Short), 'short'/'video' = feste Einstufung (übersteht auch Re-Transcodes).
    shortPreference: text('short_preference', { enum: ['auto', 'short', 'video'] })
      .notNull()
      .default('auto'),
    // Sensibler Inhalt (NSFW): null = nicht sensibel; sonst Kategorie —
    // die Anzeige-Richtlinie (verstecken/verschwimmen/warnen/zeigen) kommt
    // aus Instanz-Default + Nutzer-Einstellung, nie aus dem Video selbst.
    sensitiveType: text('sensitive_type', { enum: ['other', 'violent', 'sexual'] }),
    durationSeconds: integer('duration_seconds'),
    // Anzeige-Maße der Originaldatei (nach Rotations-Swap; vom Runner beim
    // Transcode gesetzt). Nötig für die AP-„web-video"-URL — PeerTube verlangt
    // eine gültige height/size, sonst importiert es das Video nicht.
    width: integer('width'),
    height: integer('height'),
    originalPath: text('original_path'),
    thumbnailPath: text('thumbnail_path'),
    // Vorschaubilder beim Spulen: JSON (RunnerStoryboard aus @meshtube/shared) bzw.
    // 'none' = versucht, keins möglich (der Nachrüst-Job fasst es dann nicht mehr an).
    // null = noch keins (alte Videos – services/storyboards.ts rüstet nach).
    storyboard: text('storyboard'),
    hlsPath: text('hls_path'),
    // Quelle bei Importen (yt-dlp): ursprüngliche Video-URL
    importedFrom: text('imported_from'),
    views: integer('views').notNull().default(0),
    // denormalisierte Zähler (gepflegt von den Reaktions-/Kommentar-Services)
    likesCount: integer('likes_count').notNull().default(0),
    dislikesCount: integer('dislikes_count').notNull().default(0),
    commentsCount: integer('comments_count').notNull().default(0),
    publishedAt: integer('published_at'),
    // Kontingent-Verbuchung: Größe der Originaldatei (beim Upload/Import gesetzt,
    // zählt aufs Tageslimit) und tatsächlich belegter Plattenplatz unter
    // videos/<id>/ (nach dem Transcoding aktualisiert; zählt aufs Gesamtkontingent).
    originalSizeBytes: integer('original_size_bytes'),
    storageBytes: integer('storage_bytes'),
    // wann die 'new-video'-Benachrichtigungen an Abonnenten rausgingen (Idempotenz-Marke)
    followersNotifiedAt: integer('followers_notified_at'),
    // erlaubt der Uploader den Download dieses Videos? (zusätzlich zum Instanz-Schalter)
    downloadEnabled: integer('download_enabled', { mode: 'boolean' }).notNull().default(true),
    // Live-VOD: aus welcher Stream-Session die Aufnahme stammt → Chat-Replay.
    // liveStartedAt = Sendebeginn (Unix-ms); Nachrichten-Offsets rechnen dagegen.
    liveStreamId: text('live_stream_id').references(() => liveStreams.id, { onDelete: 'set null' }),
    liveStartedAt: integer('live_started_at'),
    // Letzte Metadaten-Änderung — geht als `updated` ins AP-Objekt. Remote-
    // Instanzen erkennen nur daran, dass sich etwas geändert hat; mit einem
    // statischen Wert (früher: Veröffentlichungsdatum) blieb die Kopie drüben
    // für immer auf dem Stand des Erstimports.
    updatedAt: integer('updated_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    // Dedup-Sperre für Importe/Syncs: ein Quell-Video (imported_from) höchstens
    // einmal pro Kanal. NULL (normale Uploads) gilt in SQLite als eindeutig, sind
    // also unbegrenzt erlaubt. Schützt auch gegen doppelte parallele Sync-Läufe.
    uniqueIndex('videos_channel_imported_uq').on(t.channelId, t.importedFrom),
    // Feed-Grundbedingungen (public+ready+isShort, sortiert nach publishedAt) —
    // hält Start-/Shorts-Feeds bei wachsendem Katalog auf Index-Scans.
    index('videos_feed_idx').on(t.visibility, t.status, t.isShort, t.publishedAt),
    // „Neueste zuerst" — nach GENAU dem Ausdruck, nach dem die Feeds sortieren
    // (fehlendes publishedAt → createdAt). Ohne ihn las SQLite für jede Seite alle
    // passenden Videos und sortierte sie (100 000 Videos: 46 ms statt 0,1 ms).
    index('videos_feed_sort_idx').on(
      t.visibility,
      t.status,
      t.isShort,
      sql`coalesce(${t.publishedAt}, ${t.createdAt})`,
    ),
    // Kanalseiten, Kanal-Lauf im Shorts-Feed, Profil-Kandidaten je Kanal
    // (channel_id + publishedAt-Sortierung)
    index('videos_channel_published_idx').on(t.channelId, t.publishedAt),
    // Abo-Feed mit wenigen abonnierten Videos der Art: direkt über Kanäle + Art
    // statt den Katalog nach ihnen abzusuchen (feedByChannels)
    index('videos_channel_kind_idx').on(t.channelId, t.isShort, t.publishedAt),
    index('videos_live_stream_idx').on(t.liveStreamId),
    // Kategorie-Filter der Startseite: Einstieg + Sortierung (feedCandidates.ts)
    index('videos_category_idx').on(t.categoryId, t.publishedAt),
  ],
);

// Welche Zeile des Volltext-Index (videos_fts, FTS5-Tabelle aus Migration 0007)
// zu welchem Video gehört. Über die rowid findet die Pflege ihre Zeile direkt —
// `video_id` ist dort nicht indiziert: Jedes Löschen las den ganzen Index, und
// der Abgleich beim Start war quadratisch (20 000 Videos: 83 s, bevor der
// Server den ersten Request annahm). Bewusst OHNE Fremdschlüssel: Nach
// Kaskaden-Löschungen (Kanal, Konto) muss die Zeile noch auffindbar sein, sonst
// bliebe der Index-Eintrag für immer liegen (services/search.ts).
export const videoSearchRows = sqliteTable('video_search_rows', {
  videoId: text('video_id').primaryKey(),
  ftsRowid: integer('fts_rowid').notNull(),
});

// „Kreis" auf Video-Ebene: erlaubte Zuschauer bei videos.visibility='circle' —
// zusätzlich zu Inhaber/Bearbeitern/Admins. Pendant zu channel_audience_members,
// nur eben für ein einzelnes Video statt den ganzen Kanal.
export const videoAudienceMembers = sqliteTable(
  'video_audience_members',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.userId] }),
    index('video_audience_members_user_idx').on(t.userId),
  ],
);

// Video-Kollaboration: weitere Kanäle produzieren mit. Nach Annahme
// (status='accepted') erscheint das Video auch auf dem Collab-Kanal, beide Namen
// stehen dran, und dessen Bearbeiter erhalten Rechte am Video. 'pending' = Einladung offen.
export const videoCollaborators = sqliteTable(
  'video_collaborators',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['pending', 'accepted'] })
      .notNull()
      .default('pending'),
    // wer die Einladung ausgesprochen hat
    invitedByUserId: text('invited_by_user_id').notNull(),
    createdAt: integer('created_at').notNull(),
    respondedAt: integer('responded_at'),
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.channelId] }),
    index('video_collaborators_channel_idx').on(t.channelId),
  ],
);

// Präzise Tages-Statistik pro Video: bei jedem gezählten Aufruf +1 view, bei
// Fortschritts-Pings += Vorwärts-Delta an watchSeconds. day = Unix-ms zum
// UTC-Tagesbeginn (gleiche Einheit wie DAY_MS in analytics.ts). Ersetzt die
// bisherige Näherung aus watch_history durch exakte Zeitreihen (ab Einführung).
export const videoStatsDaily = sqliteTable(
  'video_stats_daily',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    day: integer('day').notNull(),
    views: integer('views').notNull().default(0),
    watchSeconds: integer('watch_seconds').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.videoId, t.day] })],
);

// Playlists (teilbar: public = überall sichtbar, unlisted = nur per Link)
export const playlists = sqliteTable(
  'playlists',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    visibility: text('visibility', { enum: ['public', 'unlisted', 'private'] })
      .notNull()
      .default('private'),
    // 'watch-later' = automatisch angelegte „Später ansehen"-Liste (max. 1/Nutzer,
    // aus der normalen Playlist-Übersicht ausgeblendet)
    kind: text('kind', { enum: ['normal', 'watch-later'] })
      .notNull()
      .default('normal'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    // Höchstens eine „Später ansehen"-Liste pro Nutzer — verhindert Get-or-Create-
    // Races (zwei parallele Erst-Adds legten sonst zwei WL-Listen an).
    uniqueIndex('playlists_watch_later_uq')
      .on(t.userId)
      .where(sql`${t.kind} = 'watch-later'`),
  ],
);

export const playlistItems = sqliteTable(
  'playlist_items',
  {
    playlistId: text('playlist_id')
      .notNull()
      .references(() => playlists.id, { onDelete: 'cascade' }),
    // Lokales videos.id ODER remote_videos.id — je nach `kind`. Bewusst OHNE
    // Foreign Key, damit beide Quellen möglich sind; verwaiste Einträge (Video
    // gelöscht) werden beim Lesen per Inner-Join ausgefiltert.
    videoId: text('video_id').notNull(),
    kind: text('kind', { enum: ['local', 'remote'] })
      .notNull()
      .default('local'),
    position: integer('position').notNull(),
    addedAt: integer('added_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.playlistId, t.videoId] })],
);

// Like/Dislike pro Nutzer und Video
export const videoReactions = sqliteTable(
  'video_reactions',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['like', 'dislike'] }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.userId] }),
    index('video_reactions_user_idx').on(t.userId),
  ],
);

// Like/Dislike eines FÖDERIERTEN Actors auf ein lokales Video (eingehende AP-
// Like/Dislike-Activity). Getrennt von video_reactions, weil dort ein lokaler
// Nutzer Pflicht ist; die denormalisierten Zähler auf videos summieren beides.
export const videoRemoteReactions = sqliteTable(
  'video_remote_reactions',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    remoteActorId: text('remote_actor_id')
      .notNull()
      .references(() => remoteActors.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['like', 'dislike'] }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.remoteActorId] }),
    index('video_remote_reactions_remote_actor_idx').on(t.remoteActorId),
  ],
);

// Kommentare (eine Antwort-Ebene über parentId)
export const comments = sqliteTable(
  'comments',
  {
    id: text('id').primaryKey(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    // Autor: lokaler Nutzer ODER — bei föderierten Kommentaren — ein Remote-Actor.
    // Genau eins von beiden ist gesetzt (deshalb ist user_id nullable).
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    remoteActorId: text('remote_actor_id').references(() => remoteActors.id, {
      onDelete: 'cascade',
    }),
    // AP-Note-ID des föderierten Kommentars — Dedup bei erneutem Empfang und
    // stabile Identität, wenn wir den Thread wieder ausliefern.
    remoteUri: text('remote_uri').unique(),
    // Anzeigename des Remote-Autors (Fallback, falls der Actor nicht auflösbar ist)
    authorName: text('author_name'),
    parentId: text('parent_id'),
    text: text('text').notNull(),
    // denormalisierte Zähler (gepflegt von setCommentReaction); Dislikes sind
    // bei uns — anders als bei YouTube — öffentlich sichtbar
    likesCount: integer('likes_count').notNull().default(0),
    dislikesCount: integer('dislikes_count').notNull().default(0),
    editedAt: integer('edited_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    // Kommentarliste eines Videos (parent_id IS NULL, neueste zuerst) + Zähler —
    // ohne Index lief JEDER Aufruf der Watch-Seite über alle Kommentare
    index('comments_video_parent_created_idx').on(t.videoId, t.parentId, t.createdAt),
    // Antworten zu einem Kommentar
    index('comments_parent_created_idx').on(t.parentId, t.createdAt),
    index('comments_remote_actor_idx').on(t.remoteActorId),
    index('comments_user_idx').on(t.userId),
  ],
);

// Kommentar-Reaktionen (Like/Dislike, Toggle-Semantik wie bei Videos)
export const commentReactions = sqliteTable(
  'comment_reactions',
  {
    commentId: text('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type', { enum: ['like', 'dislike'] })
      .notNull()
      .default('like'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.userId] }),
    index('comment_reactions_user_idx').on(t.userId),
  ],
);

// Livestream-Konfiguration je Kanal (Phase 10, MediaMTX). Ein Datensatz pro Kanal:
// persistenter Stream-Key + Titel/Beschreibung; status togglet live/offline.
// Live-Wiedergabe läuft DIREKT über MediaMTX (WHEP/HLS) — kein Runner-Transcoding.
export const liveStreams = sqliteTable('live_streams', {
  id: text('id').primaryKey(),
  channelId: text('channel_id')
    .notNull()
    .unique()
    .references(() => channels.id, { onDelete: 'cascade' }),
  // SHA-256 des Ingest-Keys (Klartext „mts_…" nur einmal bei Erzeugung sichtbar)
  streamKeyHash: text('stream_key_hash').unique(),
  title: text('title').notNull().default(''),
  description: text('description').notNull().default(''),
  status: text('status', { enum: ['offline', 'live'] })
    .notNull()
    .default('offline'),
  // freie Kategorie (z. B. „Gaming", „Musik", „Just Chatting")
  category: text('category').notNull().default(''),
  // normalisierte Tags als JSON-Array (portabel als Text; max. 10)
  tags: text('tags').notNull().default('[]'),
  // Aufnahme als VOD speichern: MediaMTX record → Runner-Pipeline → normales Video
  recordVod: integer('record_vod', { mode: 'boolean' }).notNull().default(false),
  // Livechat-Slow-Mode (Sekunden zwischen Nachrichten, 0 = aus)
  chatSlowModeSeconds: integer('chat_slow_mode_seconds').notNull().default(0),
  // Zugriffsschutz NUR für den Stream, ZUSÄTZLICH zu channels.audience — kann
  // den Kanal verschärfen, nie lockern (ein privater Kanal bleibt privat).
  //  inherit    = allein die Kanal-Sichtbarkeit gilt (Werkseinstellung)
  //  registered = nur angemeldete Nutzer
  //  circle     = nur live_stream_audience_members
  //  password   = jeder mit dem Passwort (auch Gäste)
  access: text('access', { enum: ['inherit', 'registered', 'circle', 'password'] })
    .notNull()
    .default('inherit'),
  // SHA-256 des Stream-Passworts (Klartext liegt nirgends). Nur bei access='password'
  // ausgewertet; bleibt beim Umschalten erhalten, damit ein versehentlicher
  // Moduswechsel das Passwort nicht vernichtet.
  passwordHash: text('password_hash'),
  // Live-Chat nach dem Streamende automatisch leeren. Das Chat-REPLAY des VODs
  // bleibt davon unberührt (chat_messages.clearedAt statt deletedAt).
  clearChatOnEnd: integer('clear_chat_on_end', { mode: 'boolean' }).notNull().default(false),
  // Womit gerade gesendet wird (aus MediaMTX' source.type, null = offline).
  // Entscheidet zusammen mit hlsFallback, ob Zuschauer eine hlsUrl bekommen:
  // wer per WHIP sendet, will niedrige Latenz — ein stiller Absturz auf HLS
  // (5–10 s Verzögerung) wäre dort kein „Fallback", sondern ein anderer Stream.
  ingestProtocol: text('ingest_protocol', { enum: ['webrtc', 'rtmp', 'srt', 'rtsp', 'moq'] }),
  // Seit wann der Publisher weg ist, während der Stream noch als live gilt
  // (Gnadenfrist, services/liveStreams.ts). Ein Netzwechsel am Handy oder ein
  // Wackler bei OBS beendete die Sendung sonst sofort: VOD aus dem halben
  // Stream, Chat geleert, beim Wiederkommen ein zweiter „Stream".
  offlineSince: integer('offline_since'),
  // Wir haben für diesen Kanal eine eigene MediaMTX-Pfad-Konfiguration
  // (Multistreaming über `forward`) angelegt. Bleibt gesetzt, bis sie wieder
  // entfernt ist — auch wenn das letzte Ziel gelöscht wurde, während MediaMTX
  // nicht erreichbar war. Sonst liefe die Weiterleitung beim nächsten Stream an
  // ein Ziel, das der Streamer längst gelöscht hat.
  restreamConfigured: integer('restream_configured', { mode: 'boolean' }).notNull().default(false),
  // HLS trotz WHIP-Ingest ausliefern — für Zuschauer, deren Browser WHEP nicht
  // kann (Safari/iOS ohne passenden Codec). Bei RTMP/SRT/RTSP-Ingest gibt es HLS
  // ohnehin immer, dort ändert der Schalter nichts.
  hlsFallback: integer('hls_fallback', { mode: 'boolean' }).notNull().default(false),
  // Gäste-Chat: Zuschauer ohne Konto schreiben mit selbst gewähltem Namen mit
  // (chat_guests). Jederzeit im Live-Dashboard abschaltbar — der Server prüft
  // es bei JEDER Gast-Nachricht frisch, nicht nur beim Verbinden.
  anonymousChat: integer('anonymous_chat', { mode: 'boolean' }).notNull().default(false),
  startedAt: integer('started_at'),
  endedAt: integer('ended_at'),
  createdAt: integer('created_at').notNull(),
});

// Mit-Streamer: weitere Kanäle, mit denen zusammen gestreamt wird (das Live-
// Pendant zu video_collaborators). Wie dort mit Einladung → Zusage, damit sich
// niemand ungefragt an einen fremden Kanal hängen kann.
export const liveStreamCollaborators = sqliteTable(
  'live_stream_collaborators',
  {
    streamId: text('stream_id')
      .notNull()
      .references(() => liveStreams.id, { onDelete: 'cascade' }),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['pending', 'accepted'] })
      .notNull()
      .default('pending'),
    invitedByUserId: text('invited_by_user_id').notNull(),
    respondedAt: integer('responded_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.streamId, t.channelId] }),
    index('live_stream_collaborators_channel_idx').on(t.channelId),
  ],
);

// „Kreis" eines Livestreams bei live_streams.access='circle'. Bewusst NICHT
// channel_audience_members: ein öffentlicher Kanal soll einen Stream nur für
// ausgewählte Zuschauer senden können, ohne den ganzen Kanal einzuschränken.
export const liveStreamAudienceMembers = sqliteTable(
  'live_stream_audience_members',
  {
    streamId: text('stream_id')
      .notNull()
      .references(() => liveStreams.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.streamId, t.userId] }),
    index('live_stream_audience_members_user_idx').on(t.userId),
  ],
);

// Multistreaming: Ziele, an die MediaMTX den Stream eines Kanals zusätzlich
// weiterleitet (YouTube, Twitch, eigener Server …). Umgesetzt über `forward`
// einer eigenen MediaMTX-Pfad-Konfiguration (services/liveRestream.ts) — ohne
// Umkodierung, die Codecs müssen also zum Ziel passen.
export const liveStreamDestinations = sqliteTable(
  'live_stream_destinations',
  {
    id: text('id').primaryKey(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    // Anzeigename („YouTube", „Twitch-Zweitkanal")
    name: text('name').notNull(),
    // Server-Adresse OHNE Schlüssel: rtmp(s)://host/app, srt://host:port, whip(s)://…
    url: text('url').notNull(),
    // Stream-Key, verschlüsselt mit APP_SECRET (encryptSecret). Klartext geht
    // nie zurück an den Client — nur an MediaMTX.
    streamKeyEnc: text('stream_key_enc'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('live_stream_destinations_channel_idx').on(t.channelId)],
);

// ── Livechat (Phase 11) ──────────────────────────────────────────────
// Gäste im Livechat (live_streams.anonymousChat): eine Identität ohne Konto,
// instanzweit. Der Browser hält nur den Klartext-Token (localStorage), hier
// liegt sein SHA-256 — wer die ID aus einer Nachricht kennt, kann damit nicht
// unter fremdem Namen schreiben. `ipHash` ist die zuletzt genutzte
// Netzadresse (HMAC, IPv6 als /64): Ein Gast-Bann muss auch sie treffen, sonst
// hebt ihn ein geleerter localStorage auf. Wer 30 Tage nicht mehr da war und
// keine Sperre hat, räumt die Aufbewahrung weg (services/retention.ts).
export const chatGuests = sqliteTable(
  'chat_guests',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    ipHash: text('ip_hash').notNull(),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
  },
  (t) => [index('chat_guests_last_seen_idx').on(t.lastSeenAt)],
);

// Chatnachrichten je Stream (die letzten werden beim Join geladen). Von einem
// Konto ODER einem Gast: Gast-Nachrichten tragen den Namen zum Zeitpunkt des
// Schreibens selbst (`guestName`) — er bleibt im Replay, auch wenn der Gast
// sich umbenennt oder die Aufbewahrung ihn längst entfernt hat.
export const chatMessages = sqliteTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    streamId: text('stream_id')
      .notNull()
      .references(() => liveStreams.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    guestId: text('guest_id').references(() => chatGuests.id, { onDelete: 'set null' }),
    guestName: text('guest_name'),
    text: text('text').notNull(),
    // Moderation: gelöschte Nachrichten bleiben (als getilgt) in der Historie
    deletedAt: integer('deleted_at'),
    deletedBy: text('deleted_by'),
    // Aus der LIVE-Ansicht geräumt (Streamende mit clearChatOnEnd), aber NICHT
    // moderativ gelöscht: das Chat-Replay des VODs zeigt sie weiterhin. Ohne
    // diese Trennung würde „Chat nach Ende leeren" das Replay mitvernichten —
    // genau die Aufzeichnung, für die der Streamer recordVod eingeschaltet hat.
    clearedAt: integer('cleared_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('chat_messages_stream_created_idx').on(t.streamId, t.createdAt),
    index('chat_messages_user_idx').on(t.userId),
    index('chat_messages_guest_idx').on(t.guestId),
  ],
);

// Reaktionen auf Chatnachrichten (YouTube-Stil: ein Emoji je Nutzer und
// Nachricht). Der Primärschlüssel erzwingt „eine Reaktion pro Nutzer" —
// nochmal dasselbe Emoji nimmt sie zurück, ein anderes ersetzt sie.
export const chatMessageReactions = sqliteTable(
  'chat_message_reactions',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    emoji: text('emoji').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.userId] }),
    index('chat_message_reactions_user_idx').on(t.userId),
  ],
);

// Flüster-Nachrichten (private Nachrichten aus der Memberliste). Liegen bewusst
// nicht in chat_messages: sie gehören keinem Stream-Verlauf an, werden nie an
// den Hub verteilt und tauchen in keinem Replay auf.
export const chatWhispers = sqliteTable(
  'chat_whispers',
  {
    id: text('id').primaryKey(),
    // Kontext, in dem geflüstert wurde (für die Anzeige „aus Stream X")
    streamId: text('stream_id')
      .notNull()
      .references(() => liveStreams.id, { onDelete: 'cascade' }),
    fromUserId: text('from_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    toUserId: text('to_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('chat_whispers_to_created_idx').on(t.toUserId, t.createdAt),
    index('chat_whispers_pair_idx').on(t.streamId, t.fromUserId, t.toUserId),
    index('chat_whispers_from_user_idx').on(t.fromUserId),
  ],
);

// Persönliche API-Token (Bearer `mta_…`). Nur der SHA-256-Hash liegt in der DB.
//
// Ein Token erbt die Rechte SEINES Nutzers und schneidet sie über `scopes`
// weiter zu — mehr als der Nutzer kann er nie. Destruktives (Löschen,
// Übertragen, Admin) ist per Token grundsätzlich gesperrt.
export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    // die ersten Zeichen des Klartexts, damit der Nutzer seine Token in der
    // Liste wiedererkennt (`mta_ab12…`) — kein Geheimnis
    hint: text('hint').notNull(),
    // JSON-Array der Scopes (portabel als Text — Phase 9: PostgreSQL)
    scopes: text('scopes').notNull().default('[]'),
    // JSON-Array von Kanal-IDs; NULL = alle Kanäle des Nutzers (auch künftige)
    channelIds: text('channel_ids'),
    lastUsedAt: integer('last_used_at'),
    expiresAt: integer('expires_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
);

// Moderatoren eines Kanals (vom Kanal-Inhaber ernannt), kanalweit gültig.
export const channelModerators = sqliteTable(
  'channel_moderators',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.userId] }),
    index('channel_moderators_user_idx').on(t.userId),
  ],
);

// Chat-Sperren: Timeout (mit Ablauf) oder permanenter Ban, kanalweit.
// Genau eine aktive Sperre pro (Kanal, Nutzer bzw. Gast) — beim Setzen werden
// alte ersetzt. Eine Gast-Sperre trifft zusätzlich dessen Netzadresse
// (`ipHash`), aber nur GÄSTE von dort — angemeldete Nutzer nie.
export const chatRestrictions = sqliteTable(
  'chat_restrictions',
  {
    id: text('id').primaryKey(),
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    guestId: text('guest_id').references(() => chatGuests.id, { onDelete: 'cascade' }),
    ipHash: text('ip_hash'),
    type: text('type', { enum: ['timeout', 'ban'] }).notNull(),
    // null = permanent (Ban); sonst Ablaufzeitpunkt (Timeout)
    expiresAt: integer('expires_at'),
    reason: text('reason'),
    createdBy: text('created_by').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('chat_restrictions_channel_user_idx').on(t.channelId, t.userId),
    index('chat_restrictions_user_idx').on(t.userId),
    index('chat_restrictions_guest_idx').on(t.guestId),
    index('chat_restrictions_channel_ip_idx').on(t.channelId, t.ipHash),
  ],
);

// Instanzweite Chat-Emotes (vom Admin hochgeladen): :code: → WebP-Grafik.
export const emotes = sqliteTable('emotes', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  imagePath: text('image_path').notNull(),
  createdBy: text('created_by'),
  createdAt: integer('created_at').notNull(),
});

export const runners = sqliteTable('runners', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  lastSeenAt: integer('last_seen_at'),
  // Gesetzt = deaktiviert: der Runner bekommt keine NEUEN Jobs mehr zugeteilt.
  // Ein bereits laufender Job wird noch zu Ende gebracht (Drain), Heartbeat und
  // Token bleiben gültig — der Runner erscheint weiter als online.
  disabledAt: integer('disabled_at'),
  createdAt: integer('created_at').notNull(),
});

export const transcodeJobs = sqliteTable(
  'transcode_jobs',
  {
    id: text('id').primaryKey(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    // 'transcode' = lokale Datei; 'import' = Runner lädt erst via yt-dlp herunter;
    // 'edit' = Runner schneidet das Original (Trim/Short-Clip) und transkodiert neu;
    // 'caption' = Whisper-Transkription (Video bleibt unangetastet)
    // 'storyboard' = nur Vorschaubilder beim Spulen nachrüsten (Video bleibt unangetastet)
    type: text('type', { enum: ['transcode', 'import', 'edit', 'caption', 'storyboard'] })
      .notNull()
      .default('transcode'),
    sourceUrl: text('source_url'),
    // Zielsprache für 'caption'-Jobs (ISO-Code, z. B. 'de')
    captionLang: text('caption_lang'),
    // Schnittauftrag (JSON, VideoEditSpec): { kind: 'trim'|'clip', startSeconds,
    // endSeconds, cropX?, sourceVideoId? } — sourceVideoId zeigt bei Clips aufs
    // Quellvideo (der Job selbst gehört zum NEUEN Short)
    editSpec: text('edit_spec'),
    // Vorgegebene Metadaten (z. B. Mastodon-Import: direkte Datei-URL ohne
    // yt-dlp-Metadaten) — haben beim Complete Vorrang vor den Runner-Werten.
    presetTitle: text('preset_title'),
    presetDescription: text('preset_description'),
    status: text('status', { enum: ['pending', 'processing', 'done', 'failed'] })
      .notNull()
      .default('pending'),
    runnerId: text('runner_id'),
    progress: integer('progress').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    // Gespiegelte Runner-Konsolenausgabe dieses Jobs (Tail, gedeckelt) — erlaubt
    // das Nachprüfen des Transcodings pro Video im Admin, ohne journalctl.
    log: text('log'),
    claimedAt: integer('claimed_at'),
    // Zeitpunkt des letzten Fortschritts (Claim/Progress) — der Watchdog erkennt
    // daran hängende Jobs, deren Runner zwar lebt, den Job aber fallengelassen hat.
    lastProgressAt: integer('last_progress_at'),
    finishedAt: integer('finished_at'),
    createdAt: integer('created_at').notNull(),
  },
  // Runner fragen alle paar Sekunden nach offenen Jobs (status + älteste zuerst);
  // die Tabelle behält alle erledigten — ohne Index ein Scan über die ganze Historie
  (t) => [
    index('transcode_jobs_status_created_idx').on(t.status, t.createdAt),
    index('transcode_jobs_video_idx').on(t.videoId),
  ],
);

export const tags = sqliteTable('tags', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
});

// Getrackte Suchanfragen (normalisiert) für „meistgesucht"-Vorschläge.
// Nur Suchen mit mindestens einem Treffer landen hier (kein Vertipper-Müll).
export const searchQueries = sqliteTable('search_queries', {
  id: text('id').primaryKey(),
  query: text('query').notNull().unique(),
  count: integer('count').notNull().default(1),
  lastSearchedAt: integer('last_searched_at').notNull(),
});

// Import eines ganzen Remote-Kanals (YouTube/Instagram/…) via yt-dlp im Runner
export const channelImportJobs = sqliteTable(
  'channel_import_jobs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceUrl: text('source_url').notNull(),
    // 'ytdlp' = Runner holt via yt-dlp; 'mastodon' = Server holt via Mastodon-API
    // (Runner claimt nur 'ytdlp'-Jobs).
    source: text('source', { enum: ['ytdlp', 'mastodon'] })
      .notNull()
      .default('ytdlp'),
    status: text('status', {
      enum: ['pending', 'processing', 'importing', 'done', 'failed'],
    })
      .notNull()
      .default('pending'),
    runnerId: text('runner_id'),
    // angelegter Kanal (nach der Metadaten-Phase)
    channelId: text('channel_id').references(() => channels.id, { onDelete: 'set null' }),
    // Sync-Modus: gesetzt ⇒ NICHT neuen Kanal anlegen, sondern in DIESEN importieren
    // (Dedup über videos.imported_from). null ⇒ Erst-Import (legt Kanal an).
    targetChannelId: text('target_channel_id').references(() => channels.id, {
      onDelete: 'cascade',
    }),
    // nur Videos ab diesem Datum importieren (Unix-ms, an Runner/Mastodon durchgereicht)
    syncSince: integer('sync_since'),
    // Backfill-Lauf: 1-basierte Listenposition, ab der der Runner listet
    backfillStart: integer('backfill_start'),
    // Erst-Import: nach Kanal-Anlage automatisch einen channel_syncs-Eintrag erzeugen
    keepInSync: integer('keep_in_sync', { mode: 'boolean' }).notNull().default(false),
    // Welche Art von Inhalten geholt wird. Bei YouTube greift der Runner dafür den
    // passenden Kanal-Reiter ab (/videos bzw. /shorts), sonst entscheidet die Dauer.
    contentKind: text('content_kind', { enum: ['all', 'videos', 'shorts'] })
      .notNull()
      .default('all'),
    maxVideos: integer('max_videos').notNull().default(20),
    videosTotal: integer('videos_total').notNull().default(0),
    videosQueued: integer('videos_queued').notNull().default(0),
    error: text('error'),
    attempts: integer('attempts').notNull().default(0),
    claimedAt: integer('claimed_at'),
    finishedAt: integer('finished_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('channel_import_jobs_channel_idx').on(t.channelId),
    index('channel_import_jobs_user_idx').on(t.userId),
    index('channel_import_jobs_target_channel_idx').on(t.targetChannelId),
  ],
);

// Quell-URLs, die ein Kanal NICHT (wieder) importieren soll: Der Import ist
// endgültig gescheitert und das Video wurde nach der Aufbewahrungsfrist
// gelöscht (services/failedVideos.ts). Ohne diesen Merker fände der nächste
// Kanal-Sync die URL nicht mehr unter videos.imported_from und holte sie
// wieder — scheitern, löschen, holen, immer im Kreis.
export const importSkips = sqliteTable(
  'import_skips',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    reason: text('reason'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.url] }),
    index('import_skips_channel_idx').on(t.channelId),
  ],
);

// Fortlaufende Kanal-Synchronisation (PeerTube-Stil): ein Kanal zieht in
// Intervallen die neuesten Videos/Shorts seiner Quelle (YouTube/Mastodon/…).
// Dedup über videos.imported_from — bereits importierte URLs werden übersprungen.
export const channelSyncs = sqliteTable('channel_syncs', {
  channelId: text('channel_id')
    .primaryKey()
    .references(() => channels.id, { onDelete: 'cascade' }),
  sourceUrl: text('source_url').notNull(),
  source: text('source', { enum: ['ytdlp', 'mastodon'] })
    .notNull()
    .default('ytdlp'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  // Kanal-Metadaten (Name, Beschreibung, Avatar, Banner) bei jedem Lauf von der
  // Quelle nachziehen (Mirror). Aus, um manuelle Anpassungen nicht zu überschreiben.
  syncMetadata: integer('sync_metadata', { mode: 'boolean' }).notNull().default(false),
  intervalMinutes: integer('interval_minutes').notNull().default(60),
  // nur Videos ab diesem Datum importieren (Unix-ms, optional)
  syncSince: integer('sync_since'),
  // Art der Inhalte (wie bei channel_import_jobs); jederzeit umstellbar, gilt
  // ab dem nächsten Lauf.
  contentKind: text('content_kind', { enum: ['all', 'videos', 'shorts'] })
    .notNull()
    .default('all'),
  // pro Lauf; 0 = unbegrenzt
  maxVideos: integer('max_videos').notNull().default(0),
  // Backfill-Fortschritt für Kanäle mit mehr Videos als ein Lauf listet
  // (HARD_CAP 5000): 0 = Backfill steht aus/läuft ab Position 1, sonst =
  // bereits erfasste Listenposition; -1 = Backlog vollständig importiert.
  backfillCursor: integer('backfill_cursor').notNull().default(0),
  lastSyncedAt: integer('last_synced_at'),
  lastError: text('last_error'),
  lastVideosQueued: integer('last_videos_queued').notNull().default(0),
  createdAt: integer('created_at').notNull(),
});

// Untertitel/Captions je Video (WebVTT unter MEDIA_DIR): manuell hochgeladen
// oder vom Runner (Whisper) erzeugt. Eine Spur pro Sprache.
export const videoCaptions = sqliteTable(
  'video_captions',
  {
    id: text('id').primaryKey(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    // ISO-Sprachcode ('de', 'en', …)
    lang: text('lang').notNull(),
    label: text('label').notNull(),
    path: text('path').notNull(),
    autoGenerated: integer('auto_generated', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [uniqueIndex('video_captions_video_lang_uq').on(t.videoId, t.lang)],
);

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
  (t) => [
    primaryKey({ columns: [t.videoId, t.tagId] }),
    // Tag-Seite: Videos eines Tags — der Primärschlüssel beginnt mit video_id und
    // hilft dort nicht, die Abfrage lief über ALLE Videos
    index('video_tags_tag_idx').on(t.tagId),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: integer('expires_at').notNull(),
    userAgent: text('user_agent'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// Nutzer-Meldungen zu Videos/Shorts (Moderation). Ein Nutzer kann ein Video
// nur einmal offen melden (Dedup über den Unique-Index reporter+video).
export const reports = sqliteTable(
  'reports',
  {
    id: text('id').primaryKey(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    // Melder; null falls das Konto später gelöscht wird
    reporterId: text('reporter_id').references(() => users.id, { onDelete: 'set null' }),
    reason: text('reason', {
      enum: [
        'spam',
        'sexual',
        'violence',
        'hate',
        'harmful',
        'child-safety',
        'copyright',
        'misinformation',
        'other',
      ],
    }).notNull(),
    detail: text('detail'),
    status: text('status', { enum: ['open', 'resolved', 'dismissed'] })
      .notNull()
      .default('open'),
    handledById: text('handled_by_id'),
    handledAt: integer('handled_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('reports_status_created_idx').on(t.status, t.createdAt),
    index('reports_video_idx').on(t.videoId),
    index('reports_reporter_video_idx').on(t.reporterId, t.videoId),
  ],
);

// Gemeinsam ansehen (Watch Party, services/watchParties.ts). Der Wiedergabestand
// steht hier und NUR hier — die Clients rechnen ihn auf „jetzt" hoch: Position
// zum Zeitpunkt position_at, bei playing seitdem mit rate_milli/1000 weiter.
// Geschrieben wird nur bei Steuerbefehlen (Play/Pause/Spulen/Videowechsel),
// nie im Sekundentakt.
export const watchParties = sqliteTable(
  'watch_parties',
  {
    id: text('id').primaryKey(),
    // Einladungscode im Link (/party/<code>), zufällig — die ID (UUIDv7) ist zum
    // Teil ein Zeitstempel und taugt nicht als Geheimnis
    code: text('code').notNull().unique(),
    hostId: text('host_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Lokales Video (videos.id) oder föderiertes (remote_videos.id, z. B.
    // PeerTube) — deshalb ohne Fremdschlüssel. Wird ein Video gelöscht, zeigt
    // die Watch-Seite den Mitgliedern „nicht gefunden", bis jemand wechselt.
    videoKind: text('video_kind', { enum: ['video', 'remote'] })
      .notNull()
      .default('video'),
    videoId: text('video_id').notNull(),
    controlMode: text('control_mode', { enum: ['host', 'all'] })
      .notNull()
      .default('host'),
    playing: integer('playing', { mode: 'boolean' }).notNull().default(false),
    positionMs: integer('position_ms').notNull().default(0),
    positionAt: integer('position_at').notNull(),
    rateMilli: integer('rate_milli').notNull().default(1000),
    seq: integer('seq').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    // Zuletzt jemand verbunden/aktiv — ohne Leben länger als PARTY_IDLE_MS gilt
    // die Party als beendet (niemand räumt sonst eine vergessene Party ab)
    lastActiveAt: integer('last_active_at').notNull(),
    endedAt: integer('ended_at'),
  },
  (t) => [index('watch_parties_host_idx').on(t.hostId)],
);

// Wer über den Link beigetreten ist, darf sich verbinden — der Code allein
// genügt nur zum Beitreten, nicht zum Mithören.
export const watchPartyMembers = sqliteTable(
  'watch_party_members',
  {
    partyId: text('party_id')
      .notNull()
      .references(() => watchParties.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    joinedAt: integer('joined_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.partyId, t.userId] }),
    index('watch_party_members_user_idx').on(t.userId),
  ],
);
