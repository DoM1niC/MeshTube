import { z } from 'zod';
import {
  apiTokenScopes,
  CAST_QUEUE_LIMIT,
  channelLinkPlatforms,
  chatReactionEmojis,
  PARTY_CHAT_MAX_LENGTH,
  transcodePresets,
  uploadFormatOptions,
  userRoles,
  type ApiTokenScope,
  type TranscodePreset,
} from './constants.js';

// Laufzeit-Konstanten ohne Zod (auch einzeln über `@meshtube/shared/constants`)
export * from './constants.js';

// --- Health ---

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  db: z.boolean(),
  redis: z.boolean(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

// --- Fehlerformat ---

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

// --- Auth ---

// Anmelde-Benutzername: 3–30 Zeichen, Buchstaben/Zahlen/._- , wird kleingeschrieben
// gespeichert (case-insensitive eindeutig). Kein '@' → klar von E-Mail unterscheidbar.
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Benutzername braucht mindestens 3 Zeichen.')
  .max(30, 'Benutzername darf höchstens 30 Zeichen haben.')
  .regex(/^[a-z0-9_.-]+$/, 'Erlaubt sind nur Buchstaben, Zahlen sowie . _ -');

export const registerRequestSchema = z.object({
  email: z.email().max(254),
  /** Optional: fehlt er, leitet der Server einen eindeutigen aus dem Anzeigenamen ab */
  username: usernameSchema.optional(),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(64),
  /** App-Clients: Session-Token zusätzlich im Response-Body ({ user, sessionToken }) */
  returnToken: z.boolean().optional(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  /** E-Mail ODER Benutzername (ein gemeinsames Feld) */
  identifier: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(128),
  /** App-Clients: Session-Token zusätzlich im Response-Body ({ user, sessionToken }) */
  returnToken: z.boolean().optional(),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** PATCH /users/me — eigenes Profil (nur lokale Konten; bei OIDC pflegt der SSO-Provider den Namen) */
export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(64),
});
export type UpdateProfileRequest = z.infer<typeof updateProfileSchema>;

/** POST /users/me/password — Passwort ändern (nur lokale Konten), Grenzen wie bei der Registrierung */
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});
export type ChangePasswordRequest = z.infer<typeof changePasswordSchema>;

// --- Push (App- + Browser-Benachrichtigungen) ---

export const pushSubscriptionSchema = z.object({
  kind: z.enum(['unifiedpush', 'fcm', 'webpush']),
  // unifiedpush/webpush = URL; fcm = opakes Geräte-Token (keine URL) → hier nur
  // als String prüfen, die URL-Pflicht erzwingt die Route je nach kind.
  endpoint: z.string().min(1).max(1000),
  /** Nur webpush: Verschlüsselungs-Schlüssel der Browser-Subscription */
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }).optional(),
});
export type PushSubscriptionRequest = z.infer<typeof pushSubscriptionSchema>;

// --- Benachrichtigungs-Einstellungen (pro Nutzer) ---
// Gruppen statt Einzeltypen — die UI bleibt übersichtlich. Fehlender Key = an.
export const notificationPrefKeys = [
  'new-video', // neue Videos/Shorts abonnierter Kanäle
  'live', // Kanal geht live
  'comments', // Kommentare zu eigenen Videos + Antworten auf eigene Kommentare
  'mentions', // @Erwähnungen in Kommentaren
  'vod-ready', // eigene Stream-Aufnahme fertig
  'collab', // Kanal-Zusammenarbeit (Einladungen/Zusagen)
] as const;
export type NotificationPrefKey = (typeof notificationPrefKeys)[number];

// ── Sensibler Inhalt (NSFW) ──────────────────────────────────────────
// Markierung am Video (null = nicht sensibel) …
export const sensitiveTypeSchema = z.enum(['other', 'violent', 'sexual']);
export type SensitiveType = z.infer<typeof sensitiveTypeSchema>;
// … und Anzeige-Richtlinie: hide = aus Listen raus + Warnschirm,
// blur = Vorschau verschwommen + Warnschirm, warn = nur Warnschirm, show = normal.
export const sensitivePolicySchema = z.enum(['hide', 'blur', 'warn', 'show']);
export type SensitivePolicy = z.infer<typeof sensitivePolicySchema>;
// Nutzer-Overrides (null/fehlend = Instanz-Standard bzw. globale Nutzer-Wahl)
export const sensitivePrefsSchema = z.object({
  default: sensitivePolicySchema.nullish(),
  violent: sensitivePolicySchema.nullish(),
  sexual: sensitivePolicySchema.nullish(),
});
export type SensitivePrefs = z.infer<typeof sensitivePrefsSchema>;

export const notificationPrefsSchema = z.object({
  'new-video': z.boolean(),
  live: z.boolean(),
  comments: z.boolean(),
  mentions: z.boolean(),
  'vod-ready': z.boolean(),
  collab: z.boolean(),
});
export type NotificationPrefs = z.infer<typeof notificationPrefsSchema>;
export const notificationPrefsPatchSchema = notificationPrefsSchema.partial();

export const publicUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  username: z.string().nullable(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  role: z.enum(userRoles),
  authProvider: z.enum(['local', 'oidc']),
  // Richtlinie für sensible Inhalte (null = überall Instanz-Standard)
  sensitivePrefs: sensitivePrefsSchema.nullable(),
  // Gemerkte Oberflächensprache für Push-Nachrichten und Mails (null = Deutsch);
  // die Oberfläche gleicht sie mit ihrer aktiven Sprache ab
  locale: z.enum(['de', 'en']).nullable(),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

// --- Instanz-Konfiguration (öffentlich) ---

// Rechtlicher Menüpunkt: entweder inline-Text ODER Weiterleitungs-URL.
export const legalItemSchema = z.object({
  text: z.string(),
  url: z.string(),
});
export type LegalItem = z.infer<typeof legalItemSchema>;

export const instanceConfigSchema = z.object({
  instanceName: z.string(),
  instanceDescription: z.string(),
  /** Akzentfarbe der Instanz (#rrggbb) — das Layout setzt daraus --mt-accent */
  accentColor: z.string(),
  registrationMode: z.enum(['open', 'closed']),
  auth: z.object({
    local: z.boolean(),
    oidc: z.boolean(),
  }),
  // Livestreaming instanzweit aktiv (Frontend blendet /live + „Live gehen" aus, wenn false)
  livestreaming: z.boolean(),
  // KI-Server angebunden (Studio zeigt dann „Vorschläge" und „Übersetzen").
  // Optional: Ältere Instanzen liefern es nicht (App-Build).
  ai: z.boolean().optional(),
  // Standard-Richtlinie für sensible Inhalte (für Gäste und als „Standard (X)"-Label)
  sensitiveDefaultPolicy: sensitivePolicySchema,
  // Separate Medien-Domain (z. B. https://media.example.org) oder leer = same-origin.
  // Das Frontend baut damit u. a. Download-URLs; Medien-URLs sind bereits absolut.
  mediaBaseUrl: z.string(),
  // Grenze der automatischen Shorts-Einstufung (Sekunden) — die Upload-Seite
  // nennt sie. Optional: Ältere Instanzen liefern sie nicht (App-Build).
  shortMaxSeconds: z.number().int().optional(),
  // Rechtliche Seiten (Impressum/Datenschutz/…): je Punkt Volltext ODER eine
  // Weiterleitungs-URL. url gesetzt ⇒ Menüpunkt leitet extern weiter (statt Text);
  // beides leer ⇒ Menüpunkt ausgeblendet.
  legal: z.object({
    imprint: legalItemSchema,
    privacy: legalItemSchema,
    terms: legalItemSchema,
    contact: legalItemSchema,
  }),
});
export type InstanceConfig = z.infer<typeof instanceConfigSchema>;

// --- Instanz-Einstellungen (Admin) ---

// ── Transcoding-Optionen (Runner): Konstanten in constants.ts ──────────

// Spracherkennung des KI-Servers: Der Server gibt sie Untertitel-Jobs mit, wenn
// der Admin sie eingerichtet hat (der Runner braucht dann kein eigenes Whisper).
export interface AsrConfig {
  /** Basis-Adresse mit /v1 */
  url: string;
  apiKey: string;
  model: string;
}

// Vorschlag des Sprachmodells für die Metadaten eines Videos (Studio).
export interface AiVideoSuggestion {
  title: string;
  description: string;
  tags: string[];
  /** Kapitel als Zeitstempel-Zeilen („0:00 Einleitung"), leer bei kurzen Videos */
  chapters: { seconds: number; title: string }[];
}

// Transcode-Parameter, die der Server je Job an den Runner mitgibt.
export interface TranscodeConfig {
  crf: number;
  preset: TranscodePreset;
  ladder: number[];
  segmentSeconds: number;
  audioBitrateKbps: number;
  allowStreamCopy: boolean;
  shortMaxSeconds: number;
}

// Akzentfarbe der Instanz: 6-stelliges Hex mit #. Kurzform (#abc) und
// Großschreibung werden beim Speichern normalisiert — die Farbe landet roh in
// einem CSS-Custom-Property, deshalb ist das Format strikt.
export const accentColorSchema = z
  .string()
  .trim()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, 'Bitte einen Hex-Farbwert wie #f43f5e angeben.')
  .transform((value) => {
    const hex = value.slice(1).toLowerCase();
    return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
  });

// http(s)-URL oder leer — mit Trim, max. 255 Zeichen wie die übrigen URL-Felder
const httpUrlOrEmpty = z.union([z.url({ protocol: /^https?$/ }).max(255), z.literal('')]);

export const instanceSettingsSchema = z.object({
  instanceName: z.string().trim().min(1).max(64),
  instanceDescription: z.string().max(500),
  /** Akzentfarbe (Buttons, Links, aktive Zustände) — Default = MeshTube-Rot */
  accentColor: accentColorSchema,
  registrationMode: z.enum(['open', 'closed']),
  authLocalEnabled: z.boolean(),
  authOidcEnabled: z.boolean(),
  oidcIssuerUrl: z.union([z.url(), z.literal('')]),
  oidcClientId: z.string().max(255),
  oidcClientSecret: z.string().max(512),
  oidcSyncIntervalMinutes: z.number().int().min(5).max(1440),
  maxUploadMb: z.number().int().min(1).max(102400),
  // Endgültig fehlgeschlagene Videos/Shorts nach so vielen Tagen löschen (0 = nie)
  failedVideoRetentionDays: z.number().int().min(0).max(365),
  maxChannelsPerUser: z.number().int().min(1).max(100),
  // Standard-Speicherkontingente NEUER Konten (Bytes; -1 = unbegrenzt).
  // Bestandsnutzer behalten ihren Wert — Kontingente sind pro Nutzer gespeichert
  // und im Admin-Panel individuell änderbar (PeerTube-Modell).
  defaultVideoQuotaBytes: z.number().int().min(-1).max(1_000_000_000_000_000),
  defaultVideoQuotaDailyBytes: z.number().int().min(-1).max(1_000_000_000_000_000),
  // ── Rechtliche Seiten (Footer/Hamburger-Menü) ─────────────────────
  // Je Punkt: Volltext (Plaintext, Zeilenumbrüche bleiben erhalten) ODER eine
  // Weiterleitungs-URL. Ist die URL gesetzt, leitet der Menüpunkt dorthin
  // weiter (statt den Text zu zeigen). Beides leer ⇒ Menüpunkt ausgeblendet.
  imprint: z.string().max(20000),
  imprintUrl: z.union([z.url(), z.literal('')]),
  privacyPolicy: z.string().max(20000),
  privacyPolicyUrl: z.union([z.url(), z.literal('')]),
  terms: z.string().max(20000),
  termsUrl: z.union([z.url(), z.literal('')]),
  contact: z.string().max(20000),
  contactUrl: z.union([z.url(), z.literal('')]),
  // Video-Downloads instanzweit erlauben (pro Video zusätzlich abschaltbar)
  downloadsEnabled: z.boolean(),
  federationEnabled: z.boolean(),
  // blockierte Instanz-Domains (Zustellung + Empfang)
  federationBlockedDomains: z.array(z.string().max(255)).max(1000),
  // Videos föderierter Abo-Kanäle in die Startseite einmischen (nach Datum)
  remoteVideosOnHome: z.boolean(),
  // Föderierte Shorts zusätzlich in den Shorts-Feed (Durchwischen) einmischen
  remoteShortsInFeed: z.boolean(),
  // Medien fremder Instanzen notfalls über die eigene Instanz ausliefern.
  // Greift nur, wenn der Direktabruf im Browser nachweislich scheitert
  // (kaputte/doppelte CORS-Header, http-Instanz unter https, Hotlink-Schutz).
  // Aus = föderierte Videos solcher Instanzen bleiben unabspielbar.
  remoteMediaProxyEnabled: z.boolean(),
  // ── Livestreaming (MediaMTX) ──────────────────────────────────────
  // Standardmäßig aus — braucht einen laufenden, hier konfigurierten MediaMTX-Server.
  livestreamingEnabled: z.boolean(),
  // Wer darf streamen: alle Nutzer oder nur freigeschaltete (canLivestream / Admins)
  livestreamPermission: z.enum(['all', 'selected']),
  // Multistreaming: Streamer dürfen ihren Stream über MediaMTX an weitere
  // Plattformen weiterleiten. Kostet die Instanz je Ziel die volle Bitrate an
  // Upload — deshalb abschaltbar.
  liveRestreamEnabled: z.boolean(),
  // Ton-Brücke: Opus-Ton (Browser/App) für RTMP-Ziele nach AAC umwandeln, das
  // Video nur kopieren. Braucht ffmpeg und RTSP (Loopback) am MediaMTX-Host.
  liveRestreamAudioBridge: z.boolean(),
  // HTTP-basierte MediaMTX-URLs: falsches Schema (z. B. rtmp://…:8888 als
  // HLS-URL) macht Wiedergabe-Fallback, Standbild und Auflösungs-Probe stumm
  // kaputt — deshalb hier ablehnen statt später rätseln. Leer bleibt erlaubt.
  // Control-API des MediaMTX (serverseitig; Viewer-Zahlen + Kill): http://host:9997
  mediamtxApiUrl: httpUrlOrEmpty,
  // Shared Secret, das den Auth-Hook absichert (verschlüsselt at rest)
  mediamtxAuthSecret: z.string().max(512),
  // Öffentliche Ingest-/Wiedergabe-Basis-URLs (dem Streamer/Browser gezeigt)
  mediamtxRtmpUrl: z.string().max(255),
  mediamtxWhipUrl: httpUrlOrEmpty,
  mediamtxHlsUrl: httpUrlOrEmpty,
  mediamtxMoqUrl: httpUrlOrEmpty,
  // Verzeichnis, in das MediaMTX Aufnahmen schreibt (vom Server lesbar). Nur wenn
  // gesetzt, kann eine Aufnahme nach Streamende als VOD gespeichert werden.
  mediamtxRecordDir: z.string().max(255),
  // ── Transcoding (Runner) ──────────────────────────────────────────
  // Erlaubte Upload-Container
  uploadFormats: z.array(z.enum(uploadFormatOptions)).min(1),
  // HLS-Qualitätsstufen (Höhen); nur Stufen ≤ Quellhöhe werden erzeugt
  transcodeLadder: z.array(z.number().int().min(144).max(4320)).min(1).max(8),
  // x264 CRF (0 = verlustfrei … 51 = schlecht; niedriger = besser + größer)
  transcodeCrf: z.number().int().min(0).max(51),
  // x264-Preset (Geschwindigkeit ↔ Kompression)
  transcodePreset: z.enum(transcodePresets),
  // HLS-Segmentlänge (Sekunden)
  transcodeSegmentSeconds: z.number().int().min(1).max(30),
  // Audio-Bitrate (kbit/s)
  transcodeAudioBitrateKbps: z.number().int().min(32).max(512),
  // Kompatible Quellen (H.264 + AAC) nur remuxen statt neu codieren
  transcodeAllowStreamCopy: z.boolean(),
  // Shorts-Erkennung: max. Dauer (Sekunden) UND Hochformat
  shortMaxSeconds: z.number().int().min(1).max(600),
  // Auto-Untertitel: Sprachcode (z. B. 'de') ⇒ nach dem Transcoding/Import wird
  // automatisch ein Whisper-Caption-Job in dieser Sprache eingereiht. Leer = aus.
  // Setzt einen konfigurierten Whisper-Runner voraus (WHISPER_URL / whisper-CLI).
  autoCaptionLang: z.union([z.literal(''), z.string().regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i)]),
  // Worauf die Auto-Untertitel angewandt werden (wenn autoCaptionLang gesetzt ist):
  // 'all' = alle, 'videos' = nur Langvideos (Shorts ausnehmen), 'shorts' = nur Shorts,
  // 'none' = deaktiviert (Sprache bleibt gesetzt, es wird aber nichts erzeugt).
  autoCaptionScope: z.enum(['all', 'videos', 'shorts', 'none']),
  // ── KI-Server (OpenAI-kompatibel) ─────────────────────────────────
  // Ein Server für Chat (`/chat/completions`) und Spracherkennung
  // (`/audio/transcriptions`), z. B. https://llm.3dns.eu/v1. Aus = keine
  // KI-Funktionen im Studio, Untertitel nur über Whisper am Runner.
  aiEnabled: z.boolean(),
  // Basis-Adresse MIT /v1 (ohne Pfad wird /v1 ergänzt)
  aiApiUrl: httpUrlOrEmpty,
  // Bearer-Schlüssel (verschlüsselt at rest; im PATCH bedeutet '' „unverändert")
  aiApiKey: z.string().max(512),
  // Sprachmodell für Vorschläge und Übersetzungen; leer = beides aus
  aiChatModel: z.string().trim().max(120),
  // Modell der Spracherkennung; leer = Untertitel weiter über Whisper am Runner
  aiTranscribeModel: z.string().trim().max(120),
  // Automatisch erzeugte Untertitel nach Sprecherwechseln trennen (das
  // Sprachmodell schätzt sie aus dem Text — keine Stimmerkennung)
  aiSpeakerSplit: z.boolean(),
  // yt-dlp-Cookies (Netscape-Format, Inhalt von cookies.txt) für Importe, die
  // eine Anmeldung brauchen (z. B. altersbeschränkte YouTube-Videos). Wird
  // verschlüsselt gespeichert und nur an authentifizierte Runner ausgeliefert.
  // Reale YouTube/Google-Exporte liegen schnell > 600 KB — großzügig deckeln,
  // aber nicht unbegrenzt (DoS-Schutz). Die PATCH-Route hebt zusätzlich ihr
  // bodyLimit an, sonst scheitert der JSON-Body am 1-MiB-Default von Fastify.
  ytdlpCookiesTxt: z.string().max(2_000_000),
  // Standard-Richtlinie für sensible Inhalte (Gäste + Nutzer ohne Override)
  sensitiveDefaultPolicy: sensitivePolicySchema,
  // Instanzweite Kurations-Regel: sexuelle + gewalttätige Inhalte NICHT auf
  // Discovery-Flächen (Start-Feeds, „Weitere Videos") zeigen — unabhängig von
  // der Zuschauer-Richtlinie. Shorts-Feed (Durchwischen) und Suche bleiben
  // davon unberührt (dort entscheidet weiterhin der Nutzer bzw. der Warnschirm).
  sensitiveHideFromDiscovery: z.boolean(),
  // FCM (optional): Service-Account-JSON für Push an kind='fcm'-Geräte;
  // leer = FCM aus (UnifiedPush/WebPush funktionieren unabhängig davon)
  fcmServiceAccountJson: z.string().max(10_000),
  // ── E-Mail (SMTP) ─────────────────────────────────────────────────
  // smtp(s)://user:pass@host:port — leer = Mail-Versand aus (Passwort-Reset
  // und E-Mail-Verifikation stehen dann nicht zur Verfügung). Verschlüsselt
  // at rest; im PATCH bedeutet '' „unverändert" (wie bei den anderen Secrets).
  smtpUrl: z.string().max(500),
  // Absender, z. B. "MeshTube <no-reply@meshtube.eu>"
  mailFrom: z.string().max(255),
  // Neue lokale Registrierungen müssen ihre E-Mail bestätigen, bevor der
  // Login möglich ist (wirkt nur, wenn SMTP konfiguriert ist; Bestandskonten
  // und OIDC sind ausgenommen).
  requireEmailVerification: z.boolean(),
});
export type InstanceSettings = z.infer<typeof instanceSettingsSchema>;

export const instanceSettingsPatchSchema = instanceSettingsSchema.partial();
export type InstanceSettingsPatch = z.infer<typeof instanceSettingsPatchSchema>;

// --- Kanäle ---

export const channelHandleSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/,
    'Handle: 3–30 Zeichen, nur Kleinbuchstaben, Ziffern, . _ -',
  );

export const channelLinkSchema = z.object({
  platform: z.enum(channelLinkPlatforms),
  url: z.string().trim().min(1).max(300),
  // eigener Anzeigename (nur bei platform === 'other' relevant)
  label: z.string().trim().max(40).optional(),
});
export type ChannelLink = z.infer<typeof channelLinkSchema>;

export const channelLinksSchema = z.array(channelLinkSchema).max(15);

export const createChannelSchema = z.object({
  name: z.string().trim().min(1).max(64),
  handle: channelHandleSchema.optional(),
  description: z.string().max(1000).default(''),
  links: channelLinksSchema.default([]),
});
export type CreateChannelRequest = z.infer<typeof createChannelSchema>;

export const channelAudienceSchema = z.enum(['public', 'registered', 'private', 'circle']);
export type ChannelAudience = z.infer<typeof channelAudienceSchema>;

export const updateChannelSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    handle: channelHandleSchema,
    description: z.string().max(1000),
    links: channelLinksSchema,
    audience: channelAudienceSchema,
  })
  .partial();
export type UpdateChannelRequest = z.infer<typeof updateChannelSchema>;

export interface PublicChannel {
  id: string;
  handle: string;
  name: string;
  description: string;
  links: ChannelLink[];
  avatarUrl: string | null;
  bannerUrl: string | null;
  isDefault: boolean;
  /** Sichtbarkeit des Kanals + seiner Inhalte */
  audience: ChannelAudience;
  /** sendet der Kanal gerade live? (für den roten Live-Ring am Avatar) */
  live: boolean;
  createdAt: number;
  videoCount?: number;
  /** lokale Abonnenten + Remote-Follower (ActivityPub) */
  subscriberCount?: number;
  /** Nur in „meine Kanäle": ist der angemeldete Nutzer Inhaber (sonst Bearbeiter)? */
  isOwner?: boolean;
  /** Nur in „meine Kanäle"/Admin: läuft eine Kanal-Synchronisation (Mirror)? */
  synced?: boolean;
}

/** Bearbeiter eines geteilten Kanals */
export interface ChannelEditor {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  since: number;
}

// --- Suche ---

// Kompakter Kanal-Treffer für die Suchbox (GET /api/v1/search/suggest)
export interface SearchSuggestChannel {
  id: string;
  name: string;
  handle: string;
  avatarUrl: string | null;
}

export interface SearchSuggestResponse {
  queries: string[];
  channels: SearchSuggestChannel[];
  // Bereits verwendete Tags, die zur Eingabe passen (→ /tag/[name])
  tags: string[];
}

// --- Videos & Tags ---

export const videoVisibilitySchema = z.enum(['public', 'unlisted', 'private', 'circle']);
export type VideoVisibility = z.infer<typeof videoVisibilitySchema>;

export const videoStatusSchema = z.enum(['uploading', 'queued', 'processing', 'ready', 'failed']);
export type VideoStatus = z.infer<typeof videoStatusSchema>;

// Einstufung Short vs. Video: 'auto' = Dauer-Regel (≤ shortMaxSeconds ⇒ Short),
// 'short'/'video' = feste Wahl des Uploaders (übersteht auch Re-Transcodes).
export const shortPreferenceSchema = z.enum(['auto', 'short', 'video']);
export type ShortPreference = z.infer<typeof shortPreferenceSchema>;

export const tagNameSchema = z.string().trim().min(1).max(30);

// ── Video-Kategorien (feste, im Admin verwaltete Liste) ──────────────
export interface VideoCategory {
  id: string;
  slug: string;
  name: string;
  position: number;
  /** nur in Admin-Listen: Anzahl zugeordneter Videos */
  videoCount?: number;
}

// Kompakte Kategorie-Referenz am Video (öffentlich)
export interface VideoCategoryRef {
  id: string;
  slug: string;
  name: string;
}

// ── Ausgeblendete Feed-Inhalte (pro Nutzer) ─────────────────────────
// Kategorien (als IDs) und Tags (als Namen), die der Nutzer NICHT mehr in den
// personalisierten Feeds („Für dich" + Shorts-Zufallsfeed) sehen möchte.
export const hiddenFeedPrefsSchema = z.object({
  categories: z.array(z.string().min(1)).max(100).default([]),
  tags: z.array(tagNameSchema).max(200).default([]),
});
export type HiddenFeedPrefs = z.infer<typeof hiddenFeedPrefsSchema>;

// Ein einzelnes Ausblenden/Einblenden
export const hiddenFeedMutationSchema = z.object({
  kind: z.enum(['category', 'tag']),
  value: z.string().min(1),
});
export type HiddenFeedMutation = z.infer<typeof hiddenFeedMutationSchema>;

// Aufgelöste Antwort (Kategorien mit Namen fürs UI)
export interface HiddenFeedResolved {
  categories: VideoCategoryRef[];
  tags: string[];
}

// ── Feed-Rückmeldung (Shorts-Swipe) ──────────────────────────────────
// Der Client meldet gebündelt, wie lange ein Short zu sehen war, wie viel
// davon tatsächlich lief und ob die Endlosschleife durchlief. Daraus leitet
// der Server ab, ob es Desinteresse (sofort weggewischt) oder ein starkes
// Interesse (durchgelaufen/mehrfach) war — das steuert die Empfehlungen.
export const feedEngagementEventSchema = z.object({
  videoId: z.string().min(1),
  /** true = föderiertes Item (kein lokales Video → kein Interessen-Signal) */
  remote: z.boolean().optional(),
  /** Anzeigedauer in ms */
  dwellMs: z.number().int().min(0).max(600_000),
  /** tatsächlich abgespielte ms — 0, wenn Autoplay blockiert war */
  playedMs: z.number().int().min(0).max(600_000).optional(),
  /** Neustarts der Endlosschleife */
  loops: z.number().int().min(0).max(50).optional(),
  durationSeconds: z.number().min(0).max(86_400).nullish(),
});
export type FeedEngagementEvent = z.infer<typeof feedEngagementEventSchema>;

export const feedEngagementSchema = z.object({
  events: z.array(feedEngagementEventSchema).min(1).max(50),
});

/** Antwort der personalisierten Feeds — `session` gehört zum Nachladen dazu. */
export interface FeedPage {
  items: PublicVideo[];
  nextCursor: number | null;
  session?: string;
}

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(50),
  // optional; sonst serverseitig aus dem Namen abgeleitet
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/, 'Slug: Kleinbuchstaben, Ziffern, Bindestriche')
    .optional(),
});
export type CreateCategoryRequest = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(50),
    position: z.number().int().min(0).max(9999),
  })
  .partial();
export type UpdateCategoryRequest = z.infer<typeof updateCategorySchema>;

// ── Video-Bearbeitung (Runner-Schnitt) ──────────────────────────────
// 'trim' schneidet das Video selbst zu (ersetzt Original + HLS);
// 'clip' erstellt aus dem Bereich ein NEUES Short (9:16-Ausschnitt).
export const videoEditSpecSchema = z.object({
  kind: z.enum(['trim', 'clip']),
  startSeconds: z.number().min(0),
  endSeconds: z.number().positive(),
  /** horizontale Crop-Position 0..1 (nur clip; 0.5 = mittig) */
  cropX: z.number().min(0).max(1).optional(),
  /** Quellvideo des Clips (der Job gehört zum neuen Short) */
  sourceVideoId: z.string().optional(),
});
export type VideoEditSpec = z.infer<typeof videoEditSpecSchema>;

export const trimVideoSchema = z
  .object({
    startSeconds: z.number().min(0),
    endSeconds: z.number().positive(),
  })
  .refine((v) => v.endSeconds > v.startSeconds + 0.5, {
    message: 'Der Bereich muss mindestens eine halbe Sekunde lang sein.',
  });
export type TrimVideoRequest = z.infer<typeof trimVideoSchema>;

export const clipVideoSchema = z
  .object({
    startSeconds: z.number().min(0),
    endSeconds: z.number().positive(),
    cropX: z.number().min(0).max(1).default(0.5),
    title: z.string().trim().min(1).max(120).optional(),
  })
  .refine((v) => v.endSeconds > v.startSeconds + 0.5, {
    message: 'Der Bereich muss mindestens eine halbe Sekunde lang sein.',
  });
export type ClipVideoRequest = z.infer<typeof clipVideoSchema>;

export const createVideoSchema = z.object({
  channelId: z.string().min(1),
  filename: z.string().min(1).max(255),
  title: z.string().trim().min(1).max(120).optional(),
  shortPreference: shortPreferenceSchema.optional(),
  sensitiveType: sensitiveTypeSchema.nullish(),
});
export type CreateVideoRequest = z.infer<typeof createVideoSchema>;

export const updateVideoSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    description: z.string().max(5000),
    visibility: videoVisibilitySchema,
    tags: z.array(tagNameSchema).max(10, 'Maximal 10 Tags'),
    // Geplante Veröffentlichung: Unix-ms in der Zukunft; null = sofort
    publishedAt: z.number().int().positive().nullable(),
    // Video auf einen anderen EIGENEN Kanal verschieben
    channelId: z.string().min(1),
    // Kategorie-ID; null = ohne Kategorie
    categoryId: z.string().min(1).nullable(),
    // erlaubt der Uploader den Download dieses Videos?
    downloadEnabled: z.boolean(),
    // Einstufung Short vs. Video (auch nachträglich änderbar)
    shortPreference: shortPreferenceSchema,
    // Sensibler Inhalt: null = nicht sensibel, sonst Kategorie
    sensitiveType: sensitiveTypeSchema.nullable(),
  })
  .partial();
export type UpdateVideoRequest = z.infer<typeof updateVideoSchema>;

// ── Meldungen (Reports) ──────────────────────────────────────────────
export const reportReasons = [
  'spam',
  'sexual',
  'violence',
  'hate',
  'harmful',
  'child-safety',
  'copyright',
  'misinformation',
  'other',
] as const;
export const reportReasonSchema = z.enum(reportReasons);
export type ReportReason = z.infer<typeof reportReasonSchema>;

export const createReportSchema = z.object({
  reason: reportReasonSchema,
  detail: z.string().trim().max(1000).optional(),
});
export type CreateReportRequest = z.infer<typeof createReportSchema>;

export const reportStatusSchema = z.enum(['open', 'resolved', 'dismissed']);
export type ReportStatus = z.infer<typeof reportStatusSchema>;

// ── Livestreams (Phase 10, MediaMTX) ─────────────────────────────────

export const liveStreamStatusSchema = z.enum(['offline', 'live']);
export type LiveStreamStatus = z.infer<typeof liveStreamStatusSchema>;

/**
 * Zugriffsschutz NUR für den Livestream — zusätzlich zur Kanal-Sichtbarkeit
 * (`channels.audience`). Die Stufe kann den Kanal nur VERSCHÄRFEN, nie lockern:
 * ein privater Kanal bleibt privat, auch wenn hier 'inherit' steht.
 *
 *  inherit    → allein die Kanal-Sichtbarkeit entscheidet (Werkseinstellung)
 *  registered → nur angemeldete Nutzer
 *  circle     → nur ausgewählte Nutzer (live_stream_audience_members)
 *  password   → jeder mit dem Stream-Passwort (auch Gäste)
 */
export const liveAccessSchema = z.enum(['inherit', 'registered', 'circle', 'password']);
export type LiveAccess = z.infer<typeof liveAccessSchema>;

/**
 * Womit der Streamer gerade sendet. Entscheidet mit über die Wiedergabe:
 * WHIP („webrtc") heißt Sub-Sekunden-Latenz als Ziel — HLS wäre dort kein
 * Fallback, sondern ein um 5–10 s versetzter Stream und käme nur zum Zug, wenn
 * der Streamer es im Live-Dashboard erlaubt (`hlsFallback`). Bei den anderen
 * Protokollen liegt die Latenz ohnehin im Sekundenbereich, dort gibt es HLS immer.
 */
export const liveIngestProtocolSchema = z.enum(['webrtc', 'rtmp', 'srt', 'rtsp', 'moq']);
export type LiveIngestProtocol = z.infer<typeof liveIngestProtocolSchema>;

// Mindestlänge des Stream-Passworts. Kurz genug zum Vorlesen im Discord,
// lang genug, dass Raten über den Unlock-Endpunkt (rate-limited) nichts bringt.
export const liveStreamPasswordSchema = z.string().min(4).max(128);

// Titel/Beschreibung eines Streams (auch während des Streams änderbar)
export const updateLiveStreamSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    description: z.string().max(5000),
    category: z.string().trim().max(50),
    tags: z.array(tagNameSchema).max(10, 'Maximal 10 Tags'),
    // Aufnahme als VOD speichern (läuft nach Streamende durch den Runner)
    recordVod: z.boolean(),
    // Zugriffsschutz des Streams (zusätzlich zur Kanal-Sichtbarkeit)
    access: liveAccessSchema,
    // Stream-Passwort setzen (nur bei access='password' relevant).
    // null = vorhandenes Passwort löschen, fehlend = unverändert lassen.
    password: liveStreamPasswordSchema.nullable(),
    // Live-Chat nach dem Streamende automatisch leeren
    clearChatOnEnd: z.boolean(),
    // HLS auch bei WHIP-Ingest ausliefern (siehe LiveIngestProtocol)
    hlsFallback: z.boolean(),
    // Gäste-Chat: Zuschauer ohne Konto schreiben mit selbst gewähltem Namen
    anonymousChat: z.boolean(),
  })
  .partial();
export type UpdateLiveStreamRequest = z.infer<typeof updateLiveStreamSchema>;

// Passwort-Eingabe des Zuschauers (Schloss-Schirm auf /live/[handle])
export const liveUnlockSchema = z.object({ password: z.string().min(1).max(128) });
export type LiveUnlockRequest = z.infer<typeof liveUnlockSchema>;

// Öffentliche Sicht auf einen Live-Stream (Watch-Seite, Live-Sektion, Badge)
export interface PublicLiveStream {
  id: string;
  status: LiveStreamStatus;
  title: string;
  description: string;
  category: string;
  tags: string[];
  viewers: number;
  startedAt: number | null;
  // Vorschaubild (Standbild des Streams; null bzw. noch nicht vorhanden → Avatar-Fallback)
  thumbnailUrl: string | null;
  channel: {
    id: string;
    handle: string;
    name: string;
    avatarUrl: string | null;
  };
  /** Mit-Streamer (nur zugesagte Kanäle) — „gemeinsam mit …" */
  collaborators: VideoChannelRef[];
  // Wiedergabe-URLs (nur wenn live UND freigeschaltet): WebRTC (WHEP, niedrige
  // Latenz) + HLS-Fallback. Bei `locked` bleiben sie null — die Wiedergabe läuft
  // direkt gegen MediaMTX, eine URL im Body wäre bereits die halbe Miete.
  whepUrl: string | null;
  /**
   * null = für diesen Stream gibt es KEIN HLS. Das ist der Normalfall bei
   * WHIP-Ingest: Der Streamer hat sich für niedrige Latenz entschieden, ein
   * stiller Absturz auf HLS liefe dem Chat 5–10 s hinterher. Der Player darf
   * dann nicht ausweichen, sondern zeigt einen Fehler. Freischalten lässt sich
   * es im Live-Dashboard (`StudioLiveStream.hlsFallback`).
   */
  hlsUrl: string | null;
  /**
   * WebTransport-Endpunkt für den integrierten MoQ-Player (Chromium: WebTransport
   * + WebCodecs). null, wenn MoQ nicht konfiguriert ist — der Player fällt dann
   * auf WHEP/HLS zurück.
   */
  moqUrl?: string | null;
  /**
   * Wiedergabe-Ticket für geschützte Streams: der Player hängt es als
   * `Authorization: Bearer …` an JEDE Anfrage an MediaMTX (hls.js-xhrSetup bzw.
   * WHEP-POST), MediaMTX reicht es an unseren Auth-Hook weiter. null = der
   * Stream ist offen, es braucht kein Ticket.
   */
  playbackToken?: string | null;
  /** Zugriffsschutz des Streams (nur informativ fürs Schloss-Symbol) */
  access: LiveAccess;
  /**
   * true = der Zuschauer darf (noch) nicht zusehen. Bei access='password'
   * zeigt die Seite dann den Passwort-Schirm, sonst einen Hinweis.
   */
  locked: boolean;
  /** Warum gesperrt — steuert den Text bzw. das Passwortfeld */
  lockReason?: 'password' | 'registered' | 'circle' | null;
  /**
   * Darf der Stream auf fremden Seiten eingebettet werden (`/embed/live/@handle`,
   * oEmbed)? Nur bei wirklich offenen Streams: öffentlicher Kanal UND kein
   * eigener Zugriffsschutz. Hängt NICHT am Betrachter — auch wer selbst
   * zusehen darf (Inhaber, Kreis), bekommt für einen geschützten Stream kein
   * Embed, sonst landete er sichtbar auf fremden Seiten.
   */
  embeddable: boolean;
  /**
   * Der Streamer ist kurz weg (Netzwechsel, Encoder verbindet neu), der Stream
   * gilt aber noch als laufend — die Gnadenfrist des Servers. Player zeigen
   * „wird fortgesetzt" und verbinden selbst neu, statt einen Fehler zu melden.
   */
  reconnecting: boolean;
}

// Studio-Sicht (eigener Stream): zusätzlich Stream-Key-Status + Ingest-URLs
export interface StudioLiveStream {
  id: string;
  channelId: string;
  status: LiveStreamStatus;
  title: string;
  description: string;
  category: string;
  tags: string[];
  recordVod: boolean;
  hasKey: boolean;
  // darf der aktuelle Nutzer überhaupt streamen (Instanz-Berechtigung)?
  canStream: boolean;
  viewers: number;
  startedAt: number | null;
  // Zugriffsschutz (zusätzlich zur Kanal-Sichtbarkeit)
  access: LiveAccess;
  // ist ein Stream-Passwort hinterlegt? (Klartext wird nie zurückgegeben)
  hasPassword: boolean;
  // Sichtbarkeit des KANALS — die UI zeigt damit, was ohnehin schon greift
  channelAudience: ChannelAudience;
  // Live-Chat nach Streamende automatisch leeren
  clearChatOnEnd: boolean;
  /**
   * HLS auch dann ausliefern, wenn per WHIP gesendet wird — für Zuschauer,
   * deren Browser WHEP nicht kann. Kostet diese Zuschauer 5–10 s Latenz,
   * deshalb standardmäßig aus. Bei RTMP/SRT/RTSP-Ingest wirkungslos: dort gibt
   * es HLS ohnehin immer.
   */
  hlsFallback: boolean;
  /**
   * Gäste-Chat: Zuschauer ohne Konto dürfen mit selbst gewähltem Namen
   * mitschreiben. Wirkt nur, wo Gäste den Stream überhaupt sehen dürfen
   * (kein „nur angemeldet"/Kreis, öffentlicher Kanal; beim Passwortschutz
   * mit Passwort).
   */
  anonymousChat: boolean;
  /** Womit gerade gesendet wird (null = offline bzw. noch nicht ermittelt) */
  ingestProtocol: LiveIngestProtocol | null;
  /** Publisher weg, Gnadenfrist läuft (siehe PublicLiveStream.reconnecting) */
  reconnecting: boolean;
  // Ingest-/Vorschau-Endpunkte für OBS/Browser (Pfad = Kanal-Handle). Der geheime
  // Stream-Key ist NICHT enthalten (nur einmal bei Erzeugung/Rotation sichtbar);
  // die OBS-„Stream Key"-Angabe lautet `${streamPath}?pass=<KEY>`.
  ingest: {
    rtmpUrl: string;
    streamPath: string;
    whipUrl: string;
    whepUrl: string;
    hlsUrl: string;
    /** MoQ-Veröffentlichung im Browser: `<base>/<handle>/publish` */
    moqUrl: string;
    /** MoQ-Wiedergabe im Browser: `<base>/<handle>` */
    moqReadUrl: string;
  };
}

// ── Multistreaming (Weiterleitung an YouTube, Twitch, eigene Server) ────
// MediaMTX leitet den Stream weiter (`forward`); das Video wird NIE umkodiert.
// RTMP-Ziele erwarten H.264 + AAC: Opus-Ton aus Browser/App wandelt die
// Ton-Brücke für sie nach AAC um, AAC-Quellen (OBS) laufen unverändert.

export const LIVE_DESTINATIONS_MAX = 5;

/** Erlaubte Ziel-Schemata. Der Schlüssel steckt nie in der URL, sondern im eigenen Feld. */
export const liveDestinationUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^(rtmps?|srt|whips?):\/\//i, 'Nur rtmp://, rtmps://, srt://, whip:// oder whips://');

export const createLiveDestinationSchema = z.object({
  name: z.string().trim().min(1).max(60),
  url: liveDestinationUrlSchema,
  streamKey: z.string().trim().max(500).optional(),
  enabled: z.boolean().optional(),
});
export type CreateLiveDestinationRequest = z.infer<typeof createLiveDestinationSchema>;

export const updateLiveDestinationSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    url: liveDestinationUrlSchema,
    // '' oder null löscht den Schlüssel, fehlend = unverändert
    streamKey: z.string().trim().max(500).nullable(),
    enabled: z.boolean(),
  })
  .partial();
export type UpdateLiveDestinationRequest = z.infer<typeof updateLiveDestinationSchema>;

/**
 * Zustand einer Weiterleitung, wie MediaMTX ihn meldet:
 *  offline    → der eigene Stream läuft nicht (oder das Ziel ist aus)
 *  idle       → wartet auf den Aufbau
 *  forwarding → sendet
 *  error      → Aufbau gescheitert, MediaMTX versucht es weiter (`lastError`)
 *  unknown    → MediaMTX gerade nicht erreichbar
 */
export type LiveDestinationState = 'offline' | 'idle' | 'forwarding' | 'error' | 'unknown';

export interface LiveDestination {
  id: string;
  name: string;
  url: string;
  /** Ist ein Stream-Key hinterlegt? Der Klartext verlässt den Server nie wieder. */
  hasKey: boolean;
  enabled: boolean;
  state: LiveDestinationState;
  lastError: string | null;
  /** gesendete Bytes der laufenden Weiterleitung (für eine Bitratenanzeige) */
  outboundBytes: number;
  /**
   * Läuft gerade über die Ton-Brücke: Quelle sendet Opus, das RTMP-Ziel bekommt
   * AAC (Video unverändert kopiert). Bei AAC-Quellen nie — dort wird nichts
   * umgewandelt.
   */
  audioConversion: boolean;
}

export interface LiveDestinationList {
  /** Instanz erlaubt Multistreaming (Admin-Einstellung) */
  enabled: boolean;
  max: number;
  /** Instanz kann Opus-Ton für RTMP-Ziele nach AAC umwandeln (RTSP-Adresse gesetzt) */
  audioConversion: boolean;
  items: LiveDestination[];
}

// Antwort beim Erzeugen/Rotieren des Stream-Keys (Klartext nur hier)
export interface StreamKeyResponse {
  key: string;
}

// ── Ingest-Gesundheit (Studio-Dashboard) ─────────────────────────────
// Was auf dem WEG zum Server passiert. Beim Senden per WHIP (UDP) sieht der
// Streamer das sonst nirgends: OBS meldet „0 ausgelassene Frames", weil UDP
// nie blockiert, und beide Netzwerkstatistiken bleiben sauber, wenn die Pakete
// unterwegs verloren gehen. Sichtbar ist es allein an den RTP-Zählern von
// MediaMTX.

/** Ein Messpunkt (Raten, nicht Zählerstände) */
export interface LiveIngestSample {
  at: number;
  /** empfangene Bitrate in kbit/s */
  kbps: number;
  /** Anteil verlorener RTP-Pakete an den erwarteten, in Prozent */
  lossPercent: number;
  jitterMs: number;
  viewers: number;
}

/**
 * Befunde, die der Server aus den Messwerten ableitet.
 *
 *  packet-loss / -critical → Pakete gehen unterwegs verloren (Leitung/Bitrate)
 *  jitter                  → Laufzeitschwankungen, ruckelt auch ohne Verlust
 *  no-video                → es kommt gar keine Videospur an
 *  bitstream-unreadable    → Video kommt an, aber MediaMTX findet keinen
 *                            Sequence-Header: der ENCODER liefert etwas, das
 *                            die RTP-Paketierung nicht zusammensetzt. Sieht für
 *                            den Zuschauer aus wie ein Netzproblem, ist aber
 *                            keins — die Abhilfe ist ein anderer Encoder.
 */
export type LiveIngestWarning =
  'packet-loss' | 'packet-loss-critical' | 'jitter' | 'no-video' | 'bitstream-unreadable';

export interface LiveIngestHealth {
  /** sendet gerade jemand? */
  online: boolean;
  protocol: LiveIngestProtocol | null;
  /** User-Agent des Publishers, z. B. „OBS-Studio/32.2.2" */
  encoder: string;
  /** Spuren, wie MediaMTX sie liest (z. B. ['AV1', 'Opus']) */
  codecs: string[];
  /** null = MediaMTX konnte die Auflösung NICHT aus dem Bitstrom lesen */
  width: number | null;
  height: number | null;
  kbps: number;
  lossPercent: number;
  jitterMs: number;
  viewers: number;
  samples: LiveIngestSample[];
  warnings: LiveIngestWarning[];
}

// ── Mit-Streamer (gemeinsam streamen) ────────────────────────────────
// Wie bei Videos mit Einladung → Zusage: ohne die könnte sich jeder Stream den
// Namen eines fremden Kanals anheften. Eigene Kanäle sagen automatisch zu.
export interface LiveCollaborator {
  channel: VideoChannelRef;
  status: 'pending' | 'accepted';
  createdAt: number;
}

/** Offene Live-Einladung aus Sicht des eingeladenen Kanals */
export interface LiveCollabInvite {
  streamId: string;
  streamTitle: string;
  ownerChannel: VideoChannelRef;
  invitedChannel: VideoChannelRef;
  createdAt: number;
}

export const inviteLiveCollaboratorSchema = z.object({
  handle: z.string().trim().min(1).max(64),
});
export type InviteLiveCollaboratorRequest = z.infer<typeof inviteLiveCollaboratorSchema>;

// ── Livechat (Phase 11) ──────────────────────────────────────────────

/** `guest` = ohne Konto, mit selbst gewähltem Namen (Gäste-Chat) */
export type ChatRole = 'streamer' | 'moderator' | 'admin' | 'user' | 'guest';

/**
 * Autor-Kennung eines Gastes im Chat: `guest:<id>`. Steht überall, wo sonst
 * eine Nutzer-ID steht (Nachricht, Sperre, Purge) — so laufen Löschen,
 * Timeout und Bann für Gäste über dieselben Wege. UUIDv7 enthält nie `:`.
 */
export const CHAT_GUEST_PREFIX = 'guest:';

// Eine Chatnachricht, wie sie an die Clients gesendet wird.
export interface ChatMessage {
  id: string;
  /** Nutzer-ID bzw. `guest:<id>` (CHAT_GUEST_PREFIX) */
  userId: string;
  displayName: string;
  // deterministische Anzeigefarbe (aus der User-ID)
  color: string;
  role: ChatRole;
  text: string;
  createdAt: number;
  /** Reaktionen als Emoji → Anzahl (fehlt/leer = keine) */
  reactions?: Record<string, number>;
  /** Eigene Reaktion des abrufenden Nutzers (null = keine) */
  myReaction?: string | null;
}

export const chatSendSchema = z.object({
  text: z.string().trim().min(1).max(500),
});

/**
 * Name eines Gastes. Keine Steuer- und Formatzeichen (`\p{C}`): Darunter
 * fallen Nullbreiten- und Bidi-Zeichen, mit denen sich ein Name sonst optisch
 * als ein anderer ausgeben ließe. Mehrfache Leerzeichen werden zu einem.
 */
export const chatGuestNameSchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(2)
      .max(30)
      .regex(/^[^\p{C}]+$/u),
  );

/** Als Gast mitschreiben bzw. umbenennen (WebSocket `{type:'guest'}`). */
export const chatGuestJoinSchema = z.object({
  name: chatGuestNameSchema,
  /** gemerkter Gast-Token — fehlt er (oder ist unbekannt), stellt der Server einen neuen aus */
  token: z.string().min(1).max(200).nullish(),
  /** Wiedergabe-Ticket eines passwortgeschützten Streams (Gäste haben sonst keinen Nachweis) */
  ticket: z.string().min(1).max(2000).nullish(),
});

// ── Reaktionen auf Chatnachrichten (Auswahl: constants.ts) ───────────

export const chatReactionSchema = z.object({
  messageId: z.string().min(1),
  /** null = eigene Reaktion zurücknehmen */
  emoji: z.enum(chatReactionEmojis).nullable(),
});
export type ChatReactionRequest = z.infer<typeof chatReactionSchema>;

// Erlaubte Timeout-Dauern (Sekunden): 1 min / 10 min / 1 h / 24 h
export const chatTimeoutDurations = [60, 600, 3600, 86400] as const;

export interface ChatModerator {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface ChatRestrictionInfo {
  id: string;
  /** Nutzer-ID bzw. `guest:<id>` */
  userId: string;
  displayName: string;
  /** Sperre eines Gastes (gilt auch für sein letztes Netz) */
  guest?: boolean;
  type: 'timeout' | 'ban';
  expiresAt: number | null;
  reason: string | null;
  createdAt: number;
}

// ── Memberliste (Twitch-Stil) ────────────────────────────────────────
// Wer ist im Chat dieses Streams gerade verbunden? Gruppiert nach Rolle;
// Zuschauer ohne Konto tauchen NICHT auf — auch nicht die Gäste des Gäste-Chats:
// anflüstern lässt sich nur ein Konto, und erwähnen geht über ihre Nachrichten.
export interface ChatMember {
  userId: string;
  displayName: string;
  /** dieselbe deterministische Farbe wie in den Nachrichten */
  color: string;
  role: ChatRole;
  avatarUrl: string | null;
}

export interface ChatMemberList {
  members: ChatMember[];
  /**
   * Anzahl EINDEUTIGER Konten im Chat (nicht Verbindungen) — mehrere Geräte
   * desselben Nutzers zählen einmal. Die Zuschauerzahl inkl. Gästen kommt aus
   * MediaMTX und steht am Player.
   */
  total: number;
  /** true = Liste wurde bei sehr großen Chats gekürzt */
  truncated: boolean;
}

/** Obergrenze der ausgelieferten Memberliste — ein Chat mit 20 000 Zuschauern
 *  soll weder den Server noch das Panel erschlagen. */
export const CHAT_MEMBER_LIST_LIMIT = 200;

// ── Flüstern (private Nachrichten im Chat-Kontext) ───────────────────
// Eine Flüster-Nachricht geht NUR an Absender und Empfänger (nie an den Hub).
export interface ChatWhisper {
  id: string;
  fromUserId: string;
  fromDisplayName: string;
  fromColor: string;
  toUserId: string;
  toDisplayName: string;
  text: string;
  createdAt: number;
}

export const chatWhisperSchema = z.object({
  toUserId: z.string().min(1),
  text: z.string().trim().min(1).max(500),
});
export type ChatWhisperRequest = z.infer<typeof chatWhisperSchema>;

// ── API-Token (persönliche Zugriffstoken) ────────────────────────────
//
// Ein Token gehört einem NUTZER und erbt dessen Rechte — er kann nie mehr, nur
// weniger. Die Scopes schneiden zusätzlich zu; destruktive Aktionen (löschen,
// übertragen, Nutzer verwalten, Admin) sind grundsätzlich NICHT per Token
// erreichbar, sondern brauchen weiterhin eine echte Anmeldung.
export const apiTokenScopeSchema = z.enum(apiTokenScopes);

/** Präfix aller API-Token im Klartext — macht sie in Logs/Repos erkennbar. */
export const API_TOKEN_PREFIX = 'mta_';

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1).max(60),
  scopes: z.array(apiTokenScopeSchema).min(1, 'Mindestens ein Recht auswählen.'),
  /**
   * Auf diese Kanäle einschränken (IDs). Leer/fehlend = alle Kanäle, auf die
   * der Nutzer Zugriff hat — auch künftige.
   */
  channelIds: z.array(z.string().min(1)).max(50).optional(),
  /** Ablauf in Tagen; fehlend/null = läuft nie ab */
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});
export type CreateApiTokenRequest = z.infer<typeof createApiTokenSchema>;

export const updateApiTokenSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    scopes: z.array(apiTokenScopeSchema).min(1),
    channelIds: z.array(z.string().min(1)).max(50).nullable(),
  })
  .partial();
export type UpdateApiTokenRequest = z.infer<typeof updateApiTokenSchema>;

export interface ApiTokenInfo {
  id: string;
  name: string;
  scopes: ApiTokenScope[];
  /** null = alle Kanäle des Nutzers */
  channels: VideoChannelRef[] | null;
  /** die ersten Zeichen des Klartexts (`mta_ab12…`) zum Wiedererkennen */
  hint: string;
  lastUsedAt: number | null;
  expiresAt: number | null;
  createdAt: number;
}

/** Antwort beim Erzeugen — der Klartext ist NUR hier zu sehen. */
export interface ApiTokenCreated {
  token: ApiTokenInfo;
  /** Klartext, wird nirgends gespeichert */
  secret: string;
}

/**
 * Vorschaubilder beim Spulen (wie bei YouTube): EIN Bild mit Kacheln, zeilenweise
 * von links nach rechts. Kachel i zeigt etwa Sekunde i·intervalSeconds; ihre Lage
 * im Bild: Spalte i % columns, Zeile ⌊i / columns⌋. Erzeugt der Runner beim
 * Transcoden (nur Keyframes, höchstens 100 Kacheln).
 */
export interface VideoStoryboard {
  url: string;
  tileWidth: number;
  tileHeight: number;
  columns: number;
  rows: number;
  count: number;
  intervalSeconds: number;
}

/** So meldet der Runner den Bildstreifen (Pfad relativ zu videos/<id>/). */
export const runnerStoryboardSchema = z.object({
  path: z.string().regex(/^thumbs\/storyboard-\d{1,15}\.jpg$/),
  tileWidth: z.number().int().min(16).max(640),
  tileHeight: z.number().int().min(16).max(640),
  columns: z.number().int().min(1).max(20),
  rows: z.number().int().min(1).max(40),
  count: z.number().int().min(1).max(400),
  intervalSeconds: z.number().positive().max(86_400),
});
export type RunnerStoryboard = z.infer<typeof runnerStoryboardSchema>;

export interface PublicVideo {
  id: string;
  title: string;
  description: string;
  visibility: VideoVisibility;
  status: VideoStatus;
  isShort: boolean;
  shortPreference: ShortPreference;
  /** Sensibler Inhalt (null = nicht sensibel) */
  sensitiveType: SensitiveType | null;
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  previewUrl: string | null;
  /** Vorschaubilder beim Spulen (fehlt bei Shorts, föderierten und noch nicht nachgerüsteten Videos) */
  storyboard?: VideoStoryboard | null;
  hlsUrl: string | null;
  /**
   * Nur bei föderierten Videos: die jeweils andere Auslieferung (Proxy statt
   * Direktabruf). Der Player schaltet darauf um, wenn die Quelle im Browser
   * scheitert — siehe services/remoteMediaHosts.ts.
   */
  hlsFallbackUrl?: string | null;
  views: number;
  likes: number;
  dislikes: number;
  commentsCount: number;
  createdAt: number;
  publishedAt: number | null;
  tags: string[];
  /** zugeordnete Kategorie (null = ohne) */
  category: VideoCategoryRef | null;
  /** roher Uploader-Schalter (Studio-Ansicht) */
  downloadEnabled: boolean;
  /** darf JETZT heruntergeladen werden? (Instanz-Schalter && Uploader-Schalter && Datei da) */
  downloadable: boolean;
  /** Live-VOD mit aufgezeichnetem Chat → Watch-Seite bietet das Replay-Panel an */
  hasChatReplay: boolean;
  /** true = föderiertes Remote-Video → Link/Player über /remote/[id] statt /watch */
  remote?: boolean;
  channel: {
    id: string;
    handle: string;
    name: string;
    avatarUrl: string | null;
    /** sendet der Kanal gerade live? (roter Live-Ring am Avatar) */
    live: boolean;
    /** Sichtbarkeit des Kanals — steuert u. a., ob eingebettet werden darf */
    audience: ChannelAudience;
  };
  /** Mit-Produzenten (angenommene Collab-Kanäle) — beide Namen am Video */
  collaborators: VideoChannelRef[];
  /**
   * Fortschritt des laufenden Transcodings — nur bei status 'processing', in der
   * Studio-Liste und im Einzelabruf (Watch-Seite des Inhabers).
   */
  processingProgress?: number;
  /**
   * Bisher geschaute Sekunden des angemeldeten Nutzers (sitzungsübergreifend).
   * Nur im „Weiterschauen"-Feed gesetzt → VideoCard zeigt den Fortschrittsbalken.
   */
  watchedSeconds?: number | null;
}

// ── Video-Kollaboration (Mit-Produzenten) ────────────────────────────
export interface VideoChannelRef {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
}

// Ein vom Nutzer blockierter Kanal (lokal oder föderiert). `id` ist die lokale
// channelId bzw. die remoteActorId — je nach `kind` — und dient zum Freigeben.
export interface BlockedChannel {
  kind: 'local' | 'remote';
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
}

// Collaborator eines Videos (Studio-Sicht: inkl. offener Einladungen)
export interface VideoCollaborator {
  channel: VideoChannelRef;
  status: 'pending' | 'accepted';
  createdAt: number;
}

// Offene Collab-Einladung aus Sicht des eingeladenen Nutzers (Einladungen-Seite)
export interface CollabInvite {
  videoId: string;
  videoTitle: string;
  thumbnailUrl: string | null;
  ownerChannel: VideoChannelRef;
  invitedChannel: VideoChannelRef;
  createdAt: number;
}

// Einladung aussprechen (Kanal per @handle)
export const inviteCollaboratorSchema = z.object({
  handle: z.string().trim().min(1).max(64),
});
export type InviteCollaboratorRequest = z.infer<typeof inviteCollaboratorSchema>;

export const respondCollaborationSchema = z.object({ accept: z.boolean() });
export type RespondCollaborationRequest = z.infer<typeof respondCollaborationSchema>;

// ── Auf dem Fernseher abspielen (Cast) ───────────────────────────────
//
// Ein Fernseher (TV-App oder ein Browser mit Fernseher-Oberfläche) meldet sich
// als BILDSCHIRM an. Handys desselben Kontos sehen ihn automatisch, andere
// Konten koppeln sich per Zahlencode; danach steuern sie ihn als Fernbedienung
// (Video starten, Pause, Spulen, Lautstärke, Warteschlange).
// Ablauf und Sicherheit: apps/server/src/services/cast.ts, docs/cast.md.

/** Name, unter dem ein Fernseher in der Geräteliste steht. */
export const castScreenNameSchema = z.string().trim().min(1).max(60);

/** Was abgespielt werden soll — nur Verweise; Titel/Bild ergänzt der Server. */
export const castItemRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('video'), id: z.string().min(1).max(64) }),
  z.object({ kind: z.literal('remote'), id: z.string().min(1).max(64) }),
  z.object({ kind: z.literal('live'), id: z.string().min(1).max(64) }),
]);
export type CastItemRef = z.infer<typeof castItemRefSchema>;

/**
 * Vom SERVER aufgelöstes Element. Titel und Bild stammen nie vom Fernseher:
 * Sieht ein gekoppeltes Konto ein Video nicht (privat, Kreis), bekommt es nur
 * `restricted` — sonst läse ein Gast am Handy die privaten Titel des
 * Fernseher-Kontos mit.
 */
export interface CastItem {
  kind: CastItemRef['kind'];
  /** Video-ID (video/remote) bzw. Kanal-Handle (live) */
  id: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  channelHandle: string | null;
  durationSeconds: number | null;
  isShort: boolean;
  restricted?: boolean;
}

/** Obergrenze für Zeitangaben (Sekunden) — schützt vor absurden Werten. */
const CAST_MAX_SECONDS = 7 * 24 * 3600;

export const castCommandSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('load'),
    item: castItemRefSchema,
    startAt: z.number().min(0).max(CAST_MAX_SECONDS).optional(),
    // Aus einer Liste gestartet (Playlist/Tag/Suche): deren URL-Parameter
    // (z. B. „list=<id>") — der Fernseher spielt die Liste dann der Reihe nach
    list: z.string().trim().min(1).max(600).optional(),
  }),
  z.object({ action: z.literal('enqueue'), item: castItemRefSchema }),
  z.object({ action: z.literal('dequeue'), id: z.string().min(1).max(64) }),
  z.object({ action: z.literal('clearQueue') }),
  z.object({ action: z.literal('play') }),
  z.object({ action: z.literal('pause') }),
  z.object({ action: z.literal('seek'), time: z.number().min(0).max(CAST_MAX_SECONDS) }),
  z.object({ action: z.literal('skip'), seconds: z.number().min(-3600).max(3600) }),
  z.object({ action: z.literal('volume'), volume: z.number().min(0).max(1) }),
  z.object({ action: z.literal('mute'), muted: z.boolean() }),
  z.object({ action: z.literal('next') }),
  z.object({ action: z.literal('previous') }),
  z.object({ action: z.literal('stop') }),
]);
export type CastCommand = z.infer<typeof castCommandSchema>;

/** So kommt ein Befehl am Fernseher an: load/enqueue mit aufgelöstem Element. */
export type CastScreenCommand =
  | { action: 'load'; item: CastItem; startAt?: number; list?: string }
  | { action: 'enqueue'; item: CastItem }
  | Exclude<CastCommand, { action: 'load' } | { action: 'enqueue' }>;

export const castPlaybackStatuses = [
  'idle',
  'loading',
  'playing',
  'paused',
  'buffering',
  'ended',
  'error',
] as const;
export type CastPlaybackStatus = (typeof castPlaybackStatuses)[number];

/** Zustandsmeldung des Fernsehers (nur Verweise — der Server löst sie auf). */
export const castReportSchema = z.object({
  status: z.enum(castPlaybackStatuses),
  item: castItemRefSchema.nullable(),
  currentTime: z.number().min(0).max(CAST_MAX_SECONDS),
  duration: z.number().min(0).max(CAST_MAX_SECONDS),
  volume: z.number().min(0).max(1),
  muted: z.boolean(),
  queue: z.array(z.string().min(1).max(64)).max(CAST_QUEUE_LIMIT),
  canSeek: z.boolean(),
  canNext: z.boolean(),
  canPrevious: z.boolean(),
  /**
   * NOT_AVAILABLE = der Fernseher darf das Video nicht sehen ·
   * PLAYBACK_FAILED = Quelle nicht ladbar ·
   * CONFIRM_ON_TV = Warnschirm (sensibler Inhalt) wartet auf Bestätigung am
   * Fernseher — dessen Konto-Richtlinie gilt, das Handy kann sie nicht übergehen.
   */
  error: z.enum(['NOT_AVAILABLE', 'PLAYBACK_FAILED', 'CONFIRM_ON_TV']).nullable(),
});
export type CastReport = z.infer<typeof castReportSchema>;

/** Zustand, wie ihn ein steuerndes Handy sieht (Elemente aufgelöst/maskiert). */
export interface CastState extends Omit<CastReport, 'item' | 'queue'> {
  item: CastItem | null;
  queue: CastItem[];
}

export interface CastUserInfo {
  id: string;
  name: string;
  avatarUrl: string | null;
}

/** Ein Fernseher aus Sicht des Handys (Auswahlliste, Einstellungen). */
export interface CastScreenInfo {
  id: string;
  name: string;
  online: boolean;
  /** 'account' = dort mit DEINEM Konto angemeldet · 'linked' = per Code gekoppelt */
  relation: 'account' | 'linked';
  lastSeenAt: number;
}

/** Ein per Code gekoppeltes Konto aus Sicht des Fernsehers. */
export interface CastLinkedUser extends CastUserInfo {
  linkedAt: number;
  lastUsedAt: number | null;
}

/** Nachrichten Server → Fernseher (WebSocket /api/v1/cast/screen). */
export type CastScreenEvent =
  | { type: 'welcome'; screen: { id: string; name: string } }
  | { type: 'command'; command: CastScreenCommand; from: CastUserInfo }
  | { type: 'controller'; event: 'joined' | 'left'; user: CastUserInfo }
  | { type: 'linked'; user: CastUserInfo }
  | { type: 'error'; code: string; message: string };

/** Nachrichten Server → Handy (WebSocket /api/v1/cast/remote/:screenId). */
export type CastControllerEvent =
  | {
      type: 'welcome';
      screen: { id: string; name: string };
      online: boolean;
      state: CastState | null;
    }
  | { type: 'state'; state: CastState }
  | { type: 'presence'; online: boolean }
  | { type: 'error'; code: string; message: string };

// ── Gemeinsam ansehen (Watch Party) ──────────────────────────────────
//
// Angemeldete Nutzer schauen ein Video synchron: Einer startet die Party auf
// der Watch-Seite, die anderen kommen über den Einladungslink (/party/<code>)
// dazu. Den Wiedergabestand hält ALLEIN der Server; jeder Client rechnet ihn mit
// seiner Uhr-Korrektur auf „jetzt" hoch und zieht seinen Player nach.
// Ablauf und Regeln: apps/server/src/services/watchParties.ts, docs/watch-party.md.

/** host = nur der Gastgeber steuert (solange er da ist) · all = alle Mitglieder */
export const partyControlModes = ['host', 'all'] as const;
/** video = lokales Video (/watch/:id) · remote = föderiertes (/remote/:id, z. B. PeerTube) */
export const partyVideoKinds = ['video', 'remote'] as const;
export type PartyVideoKind = (typeof partyVideoKinds)[number];
export type PartyControlMode = (typeof partyControlModes)[number];

/** Obergrenze für Positionen (Sekunden) — schützt vor absurden Werten. */
const PARTY_MAX_SECONDS = 7 * 24 * 3600;

/** Wiedergabestand einer Party. */
export interface PartyPlayback {
  kind: PartyVideoKind;
  videoId: string;
  playing: boolean;
  /** Position in Sekunden zum Zeitpunkt `at` */
  position: number;
  /** Serverzeit (Unix-ms), zu der `position` galt — läuft `playing`, zählt die Zeit seitdem mit */
  at: number;
  rate: number;
  /** Zählt jede Änderung hoch; ältere Stände verwirft der Client */
  seq: number;
}

export interface PartyMember {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface PartyInfo {
  id: string;
  code: string;
  hostId: string;
  controlMode: PartyControlMode;
  playback: PartyPlayback;
  /** Gerade verbundene Mitglieder */
  members: PartyMember[];
  createdAt: number;
}

/** Einladungsseite (/party/<code>) — das Video nur, wenn der Betrachter es sehen darf. */
export interface PartyPreview {
  id: string;
  code: string;
  host: PartyMember;
  video: {
    kind: PartyVideoKind;
    id: string;
    title: string;
    thumbnailUrl: string | null;
    channelName: string;
    durationSeconds: number | null;
  } | null;
  /** Gerade verbunden */
  onlineCount: number;
  /** Betrachter ist schon Mitglied */
  joined: boolean;
}

export interface PartyChatMessage {
  id: string;
  user: PartyMember;
  text: string;
  at: number;
}

/** Party starten: der Gastgeber gibt seinen aktuellen Stand mit — sie beginnt dort. */
export const createPartySchema = z.object({
  kind: z.enum(partyVideoKinds).default('video'),
  videoId: z.string().min(1).max(64),
  position: z.number().min(0).max(PARTY_MAX_SECONDS).default(0),
  playing: z.boolean().default(false),
});
export type CreatePartyRequest = z.infer<typeof createPartySchema>;

/** Nachrichten Client → Server (WebSocket /api/v1/parties/:id/ws). */
export const partyClientMessageSchema = z.discriminatedUnion('type', [
  // Uhrabgleich: t = Client-Zeit beim Senden, kommt im pong unverändert zurück
  z.object({ type: z.literal('ping'), t: z.number() }),
  z.object({
    type: z.literal('control'),
    action: z.enum(['play', 'pause', 'seek', 'rate']),
    // Auf welches Video sich der Befehl bezieht — ein veralteter Befehl (die
    // Party ist schon weiter) wird verworfen statt das neue Video zu verstellen
    videoId: z.string().min(1).max(64),
    position: z.number().min(0).max(PARTY_MAX_SECONDS),
    rate: z.number().min(0.25).max(4).optional(),
  }),
  z.object({
    type: z.literal('video'),
    kind: z.enum(partyVideoKinds).default('video'),
    videoId: z.string().min(1).max(64),
  }),
  z.object({ type: z.literal('chat'), text: z.string().trim().min(1).max(PARTY_CHAT_MAX_LENGTH) }),
]);
export type PartyClientMessage = z.infer<typeof partyClientMessageSchema>;

/** Nachrichten Server → Client. `serverTime` dient dem Uhrabgleich. */
export type PartyServerEvent =
  | {
      type: 'welcome';
      party: PartyInfo;
      messages: PartyChatMessage[];
      serverTime: number;
    }
  | { type: 'playback'; playback: PartyPlayback; by: PartyMember | null; serverTime: number }
  | { type: 'members'; members: PartyMember[]; hostId: string; controlMode: PartyControlMode }
  | { type: 'chat'; message: PartyChatMessage }
  | { type: 'pong'; t: number; serverTime: number }
  | { type: 'ended'; reason: 'host' | 'expired' }
  | { type: 'error'; code: string; message: string };
