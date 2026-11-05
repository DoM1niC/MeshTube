// Vorschaubilder beim Spulen für ältere Videos nachrüsten. Neue Videos bekommen
// ihren Bildstreifen beim Transcoden; Videos von davor haben keinen
// (videos.storyboard = null). Für sie reihen wir eigene, kleine Runner-Jobs vom
// Typ 'storyboard' ein – immer nur ein Schub (BATCH) und erst, wenn kein solcher
// mehr wartet, damit die Warteschlange nicht mit Hunderten Jobs vollläuft. Der
// Runner holt sie ohnehin erst, wenn sonst nichts ansteht (claimNextJob).
//
// Angestoßen beim Start, stündlich im Job 'retention' und nach jedem
// abgeschlossenen Job. Gibt es nichts mehr zu tun, liest die Abfrage einmal die
// Videos ohne Bildstreifen – danach ist die Menge leer und die Abfrage billig.
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { transcodeJobs, videos } from '../db/schema.js';

const BATCH = 10;

let running = false;

export async function continueStoryboardBackfill(): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const open = await db
      .select({ id: transcodeJobs.id })
      .from(transcodeJobs)
      .where(
        and(
          eq(transcodeJobs.type, 'storyboard'),
          inArray(transcodeJobs.status, ['pending', 'processing']),
        ),
      )
      .limit(1)
      .get();
    if (open) return 0;
    // Kandidaten: fertig, mit HLS und Original (der Runner liest das Original),
    // kein Short (der Shorts-Feed spult nicht), noch ohne Bildstreifen.
    const candidates = await db
      .select({ id: videos.id })
      .from(videos)
      .where(
        and(
          isNull(videos.storyboard),
          eq(videos.status, 'ready'),
          eq(videos.isShort, false),
          isNotNull(videos.hlsPath),
          isNotNull(videos.originalPath),
        ),
      )
      .limit(BATCH)
      .all();
    if (candidates.length === 0) return 0;
    const now = Date.now();
    await db.insert(transcodeJobs).values(
      candidates.map((c, i) => ({
        id: uuidv7(),
        videoId: c.id,
        type: 'storyboard' as const,
        createdAt: now + i,
      })),
    );
    return candidates.length;
  } finally {
    running = false;
  }
}
