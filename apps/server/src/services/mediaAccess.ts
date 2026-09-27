import { verifyMediaToken } from '../lib/mediaToken.js';
import { findChannelById, type DbChannel } from './channels.js';
import { getSettings } from './settings.js';
import { findUserById, isInstanceModerator, type DbUser } from './users.js';
import { canViewVideoRecord, findVideoById, type DbVideo } from './videos.js';

// Zugriffsschutz für /media: Ohne diesen Wächter wäre jede Mediendatei allein
// über ihre URL abrufbar — auch bei visibility=private, bei eingeschränkter
// Kanal-Sichtbarkeit (channels.audience) oder deaktiviertem Download.
//
// HLS erzeugt sehr viele Anfragen pro Zuschauer und Sekunde (ein Segment alle
// paar Sekunden, je Qualitätsstufe). Ohne Cache liefe jede Segment-Anfrage in
// eine DB-Runde, deshalb ein kurzlebiger In-Memory-Cache (schneller als Valkey,
// da kein Netzwerk-Roundtrip; pro Prozess, das genügt für 60 s).

const TTL_MS = 60_000;
const MAX_ENTRIES = 5000;

const cache = new Map<string, { allowed: boolean; expires: number }>();

function cacheGet(key: string): boolean | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expires < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return hit.allowed;
}

function cacheSet(key: string, allowed: boolean): void {
  // Einfachste Eviction: ältester Eintrag zuerst (Map behält Einfügereihenfolge)
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { allowed, expires: Date.now() + TTL_MS });
}

// Nutzer-Cache für die Token-Auflösung. HLS erzeugt mehrere Requests pro
// Sekunde — ohne Cache eine DB-Runde pro Segment. Kurz gehalten, damit eine
// Konto-Sperre schnell greift.
const USER_TTL_MS = 30_000;
const userCache = new Map<string, { user: DbUser | null; expires: number }>();

async function loadUserCached(userId: string): Promise<DbUser | null> {
  const hit = userCache.get(userId);
  if (hit && hit.expires >= Date.now()) return hit.user;
  const user = (await findUserById(userId)) ?? null;
  if (userCache.size >= MAX_ENTRIES) {
    const oldest = userCache.keys().next().value;
    if (oldest !== undefined) userCache.delete(oldest);
  }
  userCache.set(userId, { user, expires: Date.now() + USER_TTL_MS });
  return user;
}

/**
 * Zuschauer aus einem Medien-Token auflösen.
 *
 * Der Token nennt nur, WER fragt — die Berechtigung prüft danach weiterhin
 * canReadVideoMedia() live gegen die DB. Gesperrte Konten werden hier schon
 * abgewiesen, und mediaEpoch entwertet alle Token eines Nutzers auf einen Schlag.
 */
export async function viewerFromMediaToken(token: string, videoId: string): Promise<DbUser | null> {
  // userId steht im Token; die Signatur wird erst mit der aktuellen mediaEpoch
  // des Nutzers geprüft → veraltete Epoche ⇒ ungültig.
  const parts = token.split('.');
  if (parts.length !== 5) return null;
  const userId = parts[3]!;
  const user = await loadUserCached(userId);
  if (!user || user.bannedAt !== null) return null;
  return verifyMediaToken(token, videoId, user.mediaEpoch) ? user : null;
}

/** Nach Sichtbarkeits-/Download-Änderungen den Cache verwerfen. */
export function invalidateMediaAccess(videoId?: string): void {
  userCache.clear();
  if (!videoId) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.includes(`:${videoId}:`)) cache.delete(key);
  }
}

/**
 * Für Listen: Video und Kanal liegen schon vor. videoMediaUrl() fragt für JEDE
 * Datei eines Videos (Standbild, Vorschau, HLS) die Gäste-Prüfung — ungecacht
 * lud jede davon Video und Kanal einzeln nach, drei Mal parallel, weil keine
 * auf die andere wartete. Für Gäste ist canViewVideoRecord reine Logik, das
 * Vorbelegen kostet also keine einzige Abfrage.
 */
export async function primeVideoMediaAccess(
  entries: readonly { video: DbVideo; channel: DbChannel }[],
): Promise<void> {
  for (const { video, channel } of entries) {
    const key = `anon:${video.id}:media`;
    if (cacheGet(key) !== undefined) continue;
    try {
      cacheSet(key, await canViewVideoRecord(video, channel, null));
    } catch {
      /* wie in canReadVideoMedia: ein Fehler ist keine Entscheidung — nicht cachen */
    }
  }
}

/**
 * Darf `viewer` die Mediendateien dieses Videos abrufen?
 * `original` = Zugriff auf die Originaldatei (videos/<id>/original.*), die
 * zusätzlich an den Download-Schaltern hängt.
 */
export async function canReadVideoMedia(
  videoId: string,
  viewer: DbUser | null,
  opts: { original: boolean },
): Promise<boolean> {
  const key = `${viewer?.id ?? 'anon'}:${videoId}:${opts.original ? 'orig' : 'media'}`;
  const cached = cacheGet(key);
  if (cached !== undefined) return cached;

  let allowed: boolean;
  // Ein Fehlschlag aus dem catch-Zweig ist KEINE Entscheidung aus echten Daten.
  // Würde er mitgecached, sperrte ein einzelner DB-Aussetzer den Zugriff 60 s —
  // beim geteilten Schlüssel 'anon:<videoId>:media' sogar für alle Gäste, und
  // bei HLS reißt das die Wiedergabe ab statt nur ein Bild fehlen zu lassen.
  let fromRealData = true;
  try {
    const video = await findVideoById(videoId);
    const channel = video ? await findChannelById(video.channelId) : undefined;
    if (!video || !channel) {
      allowed = false;
    } else {
      // Reine Prüfung (kein DTO!) — getVideoForViewer würde toPublicVideo bauen,
      // das seinerseits hier landet ⇒ Endlosrekursion.
      allowed = await canViewVideoRecord(video, channel, viewer);

      if (allowed && opts.original) {
        const isOwner =
          viewer !== null && (channel.userId === viewer.id || isInstanceModerator(viewer));
        if (!isOwner) {
          const settings = await getSettings();
          allowed = settings.downloadsEnabled && video.downloadEnabled;
        }
      }
    }
  } catch {
    allowed = false;
    fromRealData = false;
  }

  if (fromRealData) cacheSet(key, allowed);
  return allowed;
}
