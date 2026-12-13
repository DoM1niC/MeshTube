// Fehlende Auto-Untertitel nachrüsten. Neue Videos bekommen ihre Spur nach dem
// Transcoden (completeJob); alles, was davor hochgeladen wurde oder beim
// Hochladen nicht im Geltungsbereich lag, hätte sonst nie eine. Wie bei den
// Vorschaubildern (storyboards.ts): immer nur ein Schub und erst, wenn kein
// Untertitel-Job mehr offen ist — der Runner holt sie zudem erst nach allem,
// was ein Video erst abspielbar macht (claimNextJob).
//
// Angestoßen, wenn der Admin Auto-Untertitel oder den KI-Server umstellt, beim
// Start, stündlich im Job 'retention' und nach jedem beendeten Runner-Job.
import { and, desc, eq, inArray, isNotNull, notExists, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { transcodeJobs, videoCaptions, videos } from '../db/schema.js';
import { getSettings } from './settings.js';

const BATCH = 10;

let running = false;
// Für diese Einstellung ist nichts mehr offen. Die Kandidaten-Abfrage liest
// sonst nach JEDEM Runner-Job den ganzen Katalog, um wieder nichts zu finden;
// neue Videos kommen ohnehin über completeJob zu ihrer Spur. Die stündliche
// Runde und jede Einstellungsänderung sehen wieder nach (`recheck`).
let settledFor: string | null = null;

export async function continueCaptionBackfill(opts: { recheck?: boolean } = {}): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const settings = await getSettings();
    const lang = settings.autoCaptionLang.trim().toLowerCase();
    const scope = settings.autoCaptionScope;
    if (!lang || scope === 'none') return 0;
    const key = `${lang}:${scope}`;
    if (!opts.recheck && settledFor === key) return 0;

    const open = await db
      .select({ id: transcodeJobs.id })
      .from(transcodeJobs)
      .where(
        and(
          eq(transcodeJobs.type, 'caption'),
          inArray(transcodeJobs.status, ['pending', 'processing']),
        ),
      )
      .limit(1)
      .get();
    if (open) return 0;

    // Kandidaten: fertig, mit Original (der Runner liest es), im Geltungsbereich,
    // ohne Spur in der Sprache — und ohne JEDEN früheren Untertitel-Job dafür:
    // Ein gescheiterter (kein Ton) soll nicht im Kreis laufen, und eine Spur,
    // die der Inhaber gelöscht hat, kommt nicht von selbst zurück.
    const candidates = await db
      .select({ id: videos.id })
      .from(videos)
      .where(
        and(
          eq(videos.status, 'ready'),
          isNotNull(videos.originalPath),
          scope === 'all' ? undefined : eq(videos.isShort, scope === 'shorts'),
          notExists(
            db
              .select({ one: sql`1` })
              .from(videoCaptions)
              .where(and(eq(videoCaptions.videoId, videos.id), eq(videoCaptions.lang, lang))),
          ),
          notExists(
            db
              .select({ one: sql`1` })
              .from(transcodeJobs)
              .where(
                and(
                  eq(transcodeJobs.videoId, videos.id),
                  eq(transcodeJobs.type, 'caption'),
                  eq(transcodeJobs.captionLang, lang),
                ),
              ),
          ),
        ),
      )
      // neueste zuerst: Die werden am ehesten angesehen
      .orderBy(desc(videos.id))
      .limit(BATCH)
      .all();
    if (candidates.length === 0) {
      settledFor = key;
      return 0;
    }
    settledFor = null;
    const now = Date.now();
    await db.insert(transcodeJobs).values(
      candidates.map((c, i) => ({
        id: uuidv7(),
        videoId: c.id,
        type: 'caption' as const,
        captionLang: lang,
        createdAt: now + i,
      })),
    );
    return candidates.length;
  } finally {
    running = false;
  }
}
