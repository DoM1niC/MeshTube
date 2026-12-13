// Fehlgeschlagene Videos und Shorts aufräumen. Ein Video, dessen Import oder
// Transcode endgültig gescheitert ist (3 Versuche), bleibt sonst für immer in
// Studio und Verwaltung stehen — bei Kanal-Syncs sammeln sich so Dutzende an
// (gelöschte, private oder gesperrte Quellen). Nach der eingestellten Frist
// (`failedVideoRetentionDays`, Standard 2 Tage, 0 = nie) verschwinden sie.
//
// Importe merken sich dabei ihre Quell-URL in `import_skips`: Der Kanal-Sync
// erkennt Bekanntes an videos.imported_from, mit dem Video wäre auch dieser
// Merker weg, und der nächste Lauf holte dieselbe kaputte Quelle wieder.
// Ein ausdrücklicher Einzel-Import derselben URL bleibt möglich.
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { importSkips, playlistItems, transcodeJobs, videos } from '../db/schema.js';
import { deleteMediaDir } from './media.js';
import { removeFromIndex } from './search.js';
import { getSettings } from './settings.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH = 50;

export async function purgeFailedVideos(now = Date.now()): Promise<number> {
  // Frist aus den Instanz-Einstellungen (Admin → Medien), 0 = nie aufräumen
  const days = (await getSettings()).failedVideoRetentionDays;
  if (days <= 0) return 0;
  const cutoff = now - days * DAY_MS;
  // „Seit wann gescheitert" = Ende des letzten Jobs; ohne Job zählt das Anlegen
  const failedAt = sql<number>`coalesce((select max(${transcodeJobs.finishedAt}) from ${transcodeJobs} where ${transcodeJobs.videoId} = ${videos.id}), ${videos.createdAt})`;
  let removed = 0;
  for (;;) {
    const rows = await db
      .select({
        id: videos.id,
        channelId: videos.channelId,
        importedFrom: videos.importedFrom,
      })
      .from(videos)
      .where(and(eq(videos.status, 'failed'), lt(failedAt, cutoff)))
      .limit(BATCH)
      .all();
    if (rows.length === 0) break;
    // Datei-Arbeit vor und nach, nie in der Transaktion
    for (const row of rows) await deleteMediaDir(`videos/${row.id}`);
    const ids = rows.map((row) => row.id);
    const skips = rows
      .filter((row) => row.importedFrom)
      .map((row) => ({
        channelId: row.channelId,
        url: row.importedFrom!,
        reason: 'failed',
        createdAt: now,
      }));
    await db.transaction(async (tx) => {
      if (skips.length > 0) await tx.insert(importSkips).values(skips).onConflictDoNothing();
      // Status erneut prüfen: Ein inzwischen neu angestoßenes Video bleibt
      await tx.delete(videos).where(and(inArray(videos.id, ids), eq(videos.status, 'failed')));
      await tx.delete(playlistItems).where(inArray(playlistItems.videoId, ids));
    });
    for (const id of ids) await removeFromIndex(id).catch(() => {});
    removed += ids.length;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return removed;
}
