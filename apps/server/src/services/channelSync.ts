import type { FastifyBaseLogger } from 'fastify';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { channelImportJobs, channelSyncs } from '../db/schema.js';
import { isMastodonProfileUrl } from '../lib/mastodon.js';
import {
  CHANNEL_IMPORT_HARD_CAP,
  processPendingMastodonImports,
  type ChannelContentKind,
  type DbChannelImportJob,
} from './channelImports.js';
import { assertChannelOwner, findChannelById } from './channels.js';
import type { DbUser } from './users.js';

export type DbChannelSync = typeof channelSyncs.$inferSelect;

// Untergrenze fürs Intervall — verhindert versehentliche Dauerlast.
const MIN_INTERVAL_MINUTES = 60;

export async function getChannelSync(channelId: string): Promise<DbChannelSync | undefined> {
  return db.select().from(channelSyncs).where(eq(channelSyncs.channelId, channelId)).get();
}

export interface ChannelSyncPatch {
  sourceUrl: string;
  enabled?: boolean;
  syncMetadata?: boolean;
  intervalMinutes?: number;
  syncSince?: number | null;
  // 'all' | 'videos' | 'shorts' — jederzeit umstellbar, gilt ab dem nächsten Lauf
  contentKind?: ChannelContentKind;
  maxVideos?: number;
}

// Sync für einen Kanal anlegen/aktualisieren (nur Inhaber/Admin).
export async function upsertChannelSync(
  user: DbUser,
  channelId: string,
  patch: ChannelSyncPatch,
): Promise<DbChannelSync> {
  const channel = assertChannelOwner(await findChannelById(channelId), user);
  const sourceUrl = patch.sourceUrl.trim();
  // Quelle erkennen wie beim Kanal-Import (Mastodon serverseitig, Rest via yt-dlp).
  const source = (await isMastodonProfileUrl(sourceUrl).catch(() => false)) ? 'mastodon' : 'ytdlp';
  const intervalMinutes = Math.max(MIN_INTERVAL_MINUTES, Math.floor(patch.intervalMinutes ?? 60));
  // 0 = unbegrenzt; sonst auf HARD_CAP begrenzen (Runner/Complete-Schema max 5000)
  const maxVideos =
    patch.maxVideos != null && patch.maxVideos > 0
      ? Math.min(Math.floor(patch.maxVideos), CHANNEL_IMPORT_HARD_CAP)
      : 0;
  const existing = await getChannelSync(channel.id);
  if (existing) {
    await db
      .update(channelSyncs)
      .set({
        sourceUrl,
        source,
        enabled: patch.enabled ?? existing.enabled,
        syncMetadata: patch.syncMetadata ?? existing.syncMetadata,
        intervalMinutes,
        syncSince: patch.syncSince === undefined ? existing.syncSince : patch.syncSince,
        contentKind: patch.contentKind ?? existing.contentKind,
        maxVideos,
      })
      .where(eq(channelSyncs.channelId, channel.id));
  } else {
    await db.insert(channelSyncs).values({
      channelId: channel.id,
      sourceUrl,
      source,
      enabled: patch.enabled ?? true,
      syncMetadata: patch.syncMetadata ?? false,
      intervalMinutes,
      syncSince: patch.syncSince ?? null,
      contentKind: patch.contentKind ?? 'all',
      maxVideos,
      createdAt: Date.now(),
    });
  }
  return (await getChannelSync(channel.id))!;
}

export async function deleteChannelSync(user: DbUser, channelId: string): Promise<void> {
  assertChannelOwner(await findChannelById(channelId), user);
  await db.delete(channelSyncs).where(eq(channelSyncs.channelId, channelId));
}

// Nach Erst-Import mit keepInSync: Sync-Eintrag aus dem Job ableiten.
export async function ensureChannelSyncForImport(
  channelId: string,
  job: DbChannelImportJob,
): Promise<void> {
  await db
    .insert(channelSyncs)
    .values({
      channelId,
      sourceUrl: job.sourceUrl,
      source: job.source,
      enabled: true,
      // Bei „mit Sync einrichten" ist der Kanal ein Mirror → Metadaten mitziehen.
      syncMetadata: true,
      intervalMinutes: 60,
      syncSince: job.syncSince ?? null,
      // Auswahl des Erst-Imports weiterführen: Wer nur Shorts geholt hat, will
      // im Stundentakt auch nur Shorts nachgezogen bekommen.
      contentKind: job.contentKind,
      maxVideos: job.maxVideos, // 0 = unbegrenzt
      createdAt: Date.now(),
    })
    .onConflictDoNothing();
}

// Sync-Status nach einem Lauf festhalten (aus finalizeChannelImport).
// Backfill-Fortschritt nach einem Lauf: Liste erschöpft ⇒ -1 (fertig, künftige
// Läufe holen nur noch Neues), sonst Cursor hinter die erfasste Position rücken.
export async function markBackfillProgress(
  channelId: string,
  backfillStart: number,
  listedCount: number,
  cap: number,
): Promise<void> {
  const next = listedCount < cap ? -1 : backfillStart - 1 + listedCount;
  await db
    .update(channelSyncs)
    .set({ backfillCursor: next })
    .where(eq(channelSyncs.channelId, channelId));
}

export async function markSyncRun(
  channelId: string,
  videosQueued: number,
  error: string | null,
): Promise<void> {
  await db
    .update(channelSyncs)
    .set({ lastSyncedAt: Date.now(), lastVideosQueued: videosQueued, lastError: error })
    .where(eq(channelSyncs.channelId, channelId));
}

// Welche der gegebenen Kanäle haben einen AKTIVEN Sync? (für „Synchronisiert"-Badge)
export async function syncedChannelIds(channelIds: string[]): Promise<Set<string>> {
  if (channelIds.length === 0) return new Set();
  const rows = await db
    .select({ id: channelSyncs.channelId })
    .from(channelSyncs)
    .where(and(inArray(channelSyncs.channelId, channelIds), eq(channelSyncs.enabled, true)))
    .all();
  return new Set(rows.map((r) => r.id));
}

// Einen Sync-Lauf anstoßen: einen Import-Job im Sync-Modus (targetChannelId)
// einreihen — sofern für den Kanal nicht bereits einer offen ist.
export async function runChannelSync(sync: DbChannelSync): Promise<'queued' | 'busy' | 'gone'> {
  const channel = await findChannelById(sync.channelId);
  if (!channel) {
    await db.delete(channelSyncs).where(eq(channelSyncs.channelId, sync.channelId));
    return 'gone';
  }
  const busy = await db
    .select({ id: channelImportJobs.id })
    .from(channelImportJobs)
    .where(
      and(
        eq(channelImportJobs.targetChannelId, sync.channelId),
        or(eq(channelImportJobs.status, 'pending'), eq(channelImportJobs.status, 'processing')),
      ),
    )
    .get();
  if (busy) return 'busy';

  // Backfill: Bei unbegrenztem Sync und noch offenem Backlog listet der Runner
  // ab der gemerkten Listenposition weiter (statt immer nur die neuesten 5000).
  const backfillStart =
    sync.maxVideos === 0 && sync.backfillCursor >= 0 && sync.source === 'ytdlp'
      ? sync.backfillCursor + 1
      : null;
  await db.insert(channelImportJobs).values({
    id: uuidv7(),
    userId: channel.userId,
    sourceUrl: sync.sourceUrl,
    source: sync.source,
    targetChannelId: sync.channelId,
    syncSince: sync.syncSince,
    backfillStart,
    contentKind: sync.contentKind,
    maxVideos: sync.maxVideos,
    createdAt: Date.now(),
  });
  // sofort als „gelaufen" markieren, damit der Tick nicht erneut einreiht;
  // finalizeChannelImport überschreibt lastSyncedAt beim Abschluss.
  await db
    .update(channelSyncs)
    .set({ lastSyncedAt: Date.now() })
    .where(eq(channelSyncs.channelId, sync.channelId));
  // Mastodon läuft nicht über den Runner → serverseitigen Worker anstoßen.
  if (sync.source === 'mastodon') void processPendingMastodonImports().catch(() => {});
  return 'queued';
}

// Fällige Syncs anstoßen (Scheduler-Tick + einmalig beim Serverstart).
export async function syncDueChannels(log?: FastifyBaseLogger): Promise<void> {
  const now = Date.now();
  const due = await db
    .select()
    .from(channelSyncs)
    .where(
      and(
        eq(channelSyncs.enabled, true),
        or(
          isNull(channelSyncs.lastSyncedAt),
          lte(sql`${channelSyncs.lastSyncedAt} + ${channelSyncs.intervalMinutes} * 60000`, now),
        ),
      ),
    )
    .all();
  for (const sync of due) {
    try {
      await runChannelSync(sync);
    } catch (err) {
      log?.warn({ err, channelId: sync.channelId }, 'Kanal-Sync fehlgeschlagen');
    }
  }
}
