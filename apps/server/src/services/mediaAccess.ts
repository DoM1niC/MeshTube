import { findChannelById } from './channels.js';
import { getSettings } from './settings.js';
import { isInstanceModerator, type DbUser } from './users.js';
import { findVideoById, getVideoForViewer } from './videos.js';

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

/** Nach Sichtbarkeits-/Download-Änderungen den Cache verwerfen. */
export function invalidateMediaAccess(videoId?: string): void {
  if (!videoId) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.includes(`:${videoId}:`)) cache.delete(key);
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
  try {
    // Erzwingt Sichtbarkeit, Veröffentlichungszeitpunkt, Kanal-Sperre UND
    // Kanal-Sichtbarkeit (audience) — wirft 404, wenn nicht erlaubt.
    await getVideoForViewer(videoId, viewer);
    allowed = true;

    if (opts.original) {
      const video = await findVideoById(videoId);
      const channel = video ? await findChannelById(video.channelId) : undefined;
      const isOwner =
        viewer !== null &&
        channel !== undefined &&
        (channel.userId === viewer.id || isInstanceModerator(viewer));
      if (!isOwner) {
        const settings = await getSettings();
        allowed = settings.downloadsEnabled && (video?.downloadEnabled ?? false);
      }
    }
  } catch {
    allowed = false;
  }

  cacheSet(key, allowed);
  return allowed;
}
