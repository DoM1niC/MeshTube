import { EventEmitter } from 'node:events';
import {
  DEFAULT_ACCENT_COLOR,
  instanceSettingsSchema,
  type InstanceSettings,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { instanceSettings } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { ApiError } from '../lib/errors.js';

const DEFAULTS: InstanceSettings = {
  instanceName: 'MeshTube',
  instanceDescription: '',
  accentColor: DEFAULT_ACCENT_COLOR,
  registrationMode: 'open',
  authLocalEnabled: true,
  authOidcEnabled: false,
  oidcIssuerUrl: '',
  oidcClientId: '',
  oidcClientSecret: '',
  oidcSyncIntervalMinutes: 60,
  maxUploadMb: 4096,
  failedVideoRetentionDays: 2,
  maxChannelsPerUser: 5,
  defaultVideoQuotaBytes: -1,
  defaultVideoQuotaDailyBytes: -1,
  imprint: '',
  imprintUrl: '',
  privacyPolicy: '',
  privacyPolicyUrl: '',
  terms: '',
  termsUrl: '',
  contact: '',
  contactUrl: '',
  // Video-Downloads instanzweit erlauben (pro Video zusätzlich abschaltbar)
  downloadsEnabled: true,
  federationEnabled: true,
  federationBlockedDomains: [],
  remoteVideosOnHome: false,
  remoteShortsInFeed: false,
  // An: eine Instanz mit kaputten CORS-Headern soll die Wiedergabe nicht
  // verhindern. Kostet Bandbreite nur für genau diese Hosts.
  remoteMediaProxyEnabled: true,
  livestreamingEnabled: false,
  livestreamPermission: 'all',
  liveRestreamEnabled: true,
  liveRestreamAudioBridge: true,
  mediamtxApiUrl: 'http://127.0.0.1:9997',
  mediamtxAuthSecret: '',
  mediamtxRtmpUrl: 'rtmp://localhost:1935',
  mediamtxWhipUrl: 'http://localhost:8889',
  mediamtxHlsUrl: 'http://localhost:8888',
  mediamtxMoqUrl: '',
  mediamtxRecordDir: '',
  uploadFormats: ['mp4', 'mkv', 'webm', 'mov'],
  transcodeLadder: [1080, 720, 480, 360],
  transcodeCrf: 23,
  transcodePreset: 'veryfast',
  transcodeSegmentSeconds: 4,
  transcodeAudioBitrateKbps: 128,
  transcodeAllowStreamCopy: true,
  shortMaxSeconds: 180,
  // Auto-Untertitel aus (Sprachcode wie 'de' aktiviert es; braucht Whisper-Runner)
  autoCaptionLang: '',
  // Auto-Untertitel standardmäßig für alle Inhalte (Videos + Shorts)
  autoCaptionScope: 'all',
  // KI-Server (OpenAI-kompatibel): aus, bis Adresse und Modelle eingetragen sind
  aiEnabled: false,
  aiApiUrl: '',
  aiApiKey: '',
  aiChatModel: '',
  aiTranscribeModel: '',
  aiSpeakerSplit: false,
  // yt-dlp-Cookies (cookies.txt) für Importe mit Anmeldepflicht — leer = keine
  ytdlpCookiesTxt: '',
  // Anzeige-Standard für sensible Inhalte: Vorschau verschwommen + Warnschirm
  sensitiveDefaultPolicy: 'blur',
  sensitiveHideFromDiscovery: false,
  fcmServiceAccountJson: '',
  smtpUrl: '',
  mailFrom: '',
  requireEmailVerification: false,
};

// Werte, die verschlüsselt gespeichert werden
const ENCRYPTED_KEYS = new Set<keyof InstanceSettings>([
  'oidcClientSecret',
  'mediamtxAuthSecret',
  'fcmServiceAccountJson',
  'smtpUrl',
  'ytdlpCookiesTxt',
  'aiApiKey',
]);

const emitter = new EventEmitter();
let cache: InstanceSettings | null = null;

export function onSettingsChanged(listener: (settings: InstanceSettings) => void): void {
  emitter.on('changed', listener);
}

export async function getSettings(): Promise<InstanceSettings> {
  if (cache) return cache;
  const rows = await db.select().from(instanceSettings).all();
  const stored: Record<string, unknown> = {};
  for (const row of rows) {
    if (!(row.key in DEFAULTS)) continue;
    const settingKey = row.key as keyof InstanceSettings;
    try {
      const raw: unknown = JSON.parse(row.value);
      const value =
        ENCRYPTED_KEYS.has(settingKey) && typeof raw === 'string' && raw !== ''
          ? decryptSecret(raw)
          : raw;
      // Einzeln validieren: ein gespeicherter Wert, der ein (inzwischen
      // strengeres) Schema verletzt, fällt auf den Default zurück, statt beim
      // Gesamt-parse unten die ganze Instanz lahmzulegen.
      const parsed = instanceSettingsSchema.shape[settingKey].safeParse(value);
      if (parsed.success) stored[settingKey] = parsed.data;
      else
        console.warn(
          `[settings] Gespeicherter Wert für „${settingKey}" ist ungültig — Default greift. ` +
            `Unter Admin → Einstellungen neu speichern.`,
        );
    } catch {
      // defekter Wert → Default verwenden
    }
  }
  cache = instanceSettingsSchema.parse({ ...DEFAULTS, ...stored });
  return cache;
}

export async function updateSettings(patch: Partial<InstanceSettings>): Promise<InstanceSettings> {
  const current = await getSettings();
  const next = instanceSettingsSchema.parse({ ...current, ...patch });

  if (!next.authLocalEnabled && !next.authOidcEnabled) {
    throw new ApiError(
      400,
      'NO_AUTH_METHOD',
      'Mindestens ein Anmeldeweg (lokal oder OIDC) muss aktiv bleiben.',
    );
  }
  if (next.authOidcEnabled && (!next.oidcIssuerUrl || !next.oidcClientId)) {
    throw new ApiError(
      400,
      'OIDC_INCOMPLETE',
      'OIDC kann nur mit gesetzter Issuer-URL und Client-ID aktiviert werden.',
    );
  }
  if (next.livestreamingEnabled && !next.mediamtxApiUrl.trim()) {
    throw new ApiError(
      400,
      'MEDIAMTX_INCOMPLETE',
      'Livestreaming braucht eine konfigurierte MediaMTX-API-URL.',
    );
  }

  if (next.aiEnabled && !next.aiApiUrl) {
    throw new ApiError(400, 'AI_INCOMPLETE', 'Der KI-Server braucht eine Adresse.');
  }

  const now = Date.now();
  for (const [settingKey, value] of Object.entries(patch)) {
    if (!(settingKey in DEFAULTS)) continue;
    const typedKey = settingKey as keyof InstanceSettings;
    const toStore =
      ENCRYPTED_KEYS.has(typedKey) && typeof next[typedKey] === 'string' && next[typedKey] !== ''
        ? encryptSecret(next[typedKey] as string)
        : value;
    await db
      .insert(instanceSettings)
      .values({ key: settingKey, value: JSON.stringify(toStore), updatedAt: now })
      .onConflictDoUpdate({
        target: instanceSettings.key,
        set: { value: JSON.stringify(toStore), updatedAt: now },
      });
  }

  cache = next;
  emitter.emit('changed', next);
  return next;
}

// Nur für Tests: Cache zurücksetzen
export function clearSettingsCache(): void {
  cache = null;
}
