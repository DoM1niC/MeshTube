import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { channels, users, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import type { Locale } from '../lib/i18n.js';
import { mediaFilePath } from './media.js';

// Speicherkontingente pro Nutzer (PeerTube-Modell): Gesamtkontingent = belegter
// Plattenplatz aller Videos der eigenen Kanäle; Tageslimit = Originalgrößen der
// Uploads der letzten 24 h (rollierend). -1 = unbegrenzt. Videos zählen immer
// auf den KANAL-INHABER — auch wenn ein Kanal-Bearbeiter hochlädt.

const DAY_MS = 24 * 60 * 60 * 1000;

export interface QuotaStatus {
  quotaBytes: number;
  dailyQuotaBytes: number;
  usedBytes: number;
  dailyUsedBytes: number;
}

// Belegt = storage_bytes (nach Transcode) mit Fallback auf die Originalgröße,
// damit frisch hochgeladene Videos sofort zählen.
const usedBytesSql = sql<number>`coalesce(sum(coalesce(${videos.storageBytes}, ${videos.originalSizeBytes}, 0)), 0)`;

export async function getStorageUsed(userId: string): Promise<number> {
  const row = await db
    .select({ total: usedBytesSql })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(eq(channels.userId, userId))
    .get();
  return row?.total ?? 0;
}

export async function getDailyUploadBytes(userId: string): Promise<number> {
  const row = await db
    .select({ total: sql<number>`coalesce(sum(coalesce(${videos.originalSizeBytes}, 0)), 0)` })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .where(and(eq(channels.userId, userId), gt(videos.createdAt, Date.now() - DAY_MS)))
    .get();
  return row?.total ?? 0;
}

export async function getQuotaStatus(userId: string): Promise<QuotaStatus> {
  const user = await db
    .select({ quota: users.videoQuotaBytes, daily: users.videoQuotaDailyBytes })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  if (!user) throw new ApiError(404, 'NOT_FOUND', 'Nutzer nicht gefunden.');
  return {
    quotaBytes: user.quota,
    dailyQuotaBytes: user.daily,
    usedBytes: await getStorageUsed(userId),
    dailyUsedBytes: await getDailyUploadBytes(userId),
  };
}

// Menschenlesbare Größe für Fehlermeldungen (binäre Einheiten).
export function formatBytesDe(bytes: number): string {
  return formatBytesFor(bytes, 'de');
}

/** Wie formatBytesDe, Dezimaltrenner nach Sprache (Meldungen, lib/i18n.ts). */
export function formatBytesFor(bytes: number, locale: Locale): string {
  if (bytes < 0) return '∞';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
  return `${locale === 'de' ? text.replace('.', ',') : text} ${units[unit]}`;
}

// Wirft, wenn das Kontingent des Kanal-Inhabers addBytes nicht mehr zulässt.
// addBytes=0 prüft nur „ist überhaupt noch Platz" (Importe unbekannter Größe).
export async function assertQuotaAllows(ownerUserId: string, addBytes: number): Promise<void> {
  const status = await getQuotaStatus(ownerUserId);
  if (status.quotaBytes >= 0 && status.usedBytes + addBytes > status.quotaBytes) {
    throw new ApiError(
      413,
      'QUOTA_EXCEEDED',
      'Speicherkontingent erschöpft: {used} von {total} belegt.',
      {
        used: (locale) => formatBytesFor(status.usedBytes, locale),
        total: (locale) => formatBytesFor(status.quotaBytes, locale),
      },
    );
  }
  if (status.dailyQuotaBytes >= 0 && status.dailyUsedBytes + addBytes > status.dailyQuotaBytes) {
    throw new ApiError(
      413,
      'DAILY_QUOTA_EXCEEDED',
      'Tägliches Upload-Limit erreicht: {used} von {total} in den letzten 24 Stunden.',
      {
        used: (locale) => formatBytesFor(status.dailyUsedBytes, locale),
        total: (locale) => formatBytesFor(status.dailyQuotaBytes, locale),
      },
    );
  }
}

// Je Kanal-Inhaber eine Kette: Prüfen und Reservieren dürfen sich nicht
// überholen (zwischen beiden liegen mehrere awaits).
const reservationChains = new Map<string, Promise<void>>();

/**
 * Upload-Größe am Entwurf vormerken (`original_size_bytes`), sobald die
 * Übertragung beginnt. Vorher zählte das Kontingent nur FERTIGE Dateien — wer
 * fünf Videos gleichzeitig hochlud, kam mit jedem einzeln durch die Prüfung
 * und lag am Ende weit darüber. Eine frühere Reservierung desselben Entwurfs
 * (neuer Anlauf nach Abbruch) zählt dabei nicht doppelt. Abgebrochene Entwürfe
 * räumt der Watchdog nach 24 h weg und gibt den Platz damit wieder frei.
 */
export async function reserveUploadQuota(
  ownerUserId: string,
  videoId: string,
  bytes: number,
): Promise<void> {
  const previous = reservationChains.get(ownerUserId) ?? Promise.resolve();
  let release!: () => void;
  const done = new Promise<void>((resolve) => (release = resolve));
  const mine = previous.then(() => done);
  reservationChains.set(ownerUserId, mine);
  await previous;
  try {
    const row = await db
      .select({ reserved: videos.originalSizeBytes })
      .from(videos)
      .where(eq(videos.id, videoId))
      .get();
    await assertQuotaAllows(ownerUserId, bytes - (row?.reserved ?? 0));
    await db.update(videos).set({ originalSizeBytes: bytes }).where(eq(videos.id, videoId));
  } finally {
    release();
    if (reservationChains.get(ownerUserId) === mine) reservationChains.delete(ownerUserId);
  }
}

/** Reservierung zurücknehmen (Datei abgelehnt — der Entwurf wartet auf eine neue). */
export async function releaseUploadQuota(videoId: string): Promise<void> {
  await db
    .update(videos)
    .set({ originalSizeBytes: null })
    .where(and(eq(videos.id, videoId), eq(videos.status, 'uploading')));
}

// Tatsächlich belegten Plattenplatz eines Videos ermitteln (videos/<id>/ mit
// Original + HLS + Thumbnails).
async function videoDirSize(videoId: string): Promise<number | null> {
  const dir = mediaFilePath(path.posix.join('videos', videoId));
  try {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      total += (await stat(path.join(entry.parentPath, entry.name))).size;
    }
    return total;
  } catch {
    return null;
  }
}

// Nach Upload-/Transcode-Abschluss die Größen verbuchen. Fehler dürfen den
// Abschluss nie brechen — Kontingente sind Buchhaltung, kein kritischer Pfad.
export async function recordVideoSizes(videoId: string): Promise<void> {
  try {
    const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
    if (!video) return;
    const patch: Partial<typeof videos.$inferInsert> = {};
    const storage = await videoDirSize(videoId);
    if (storage !== null) patch.storageBytes = storage;
    if (video.originalSizeBytes === null && video.originalPath) {
      try {
        patch.originalSizeBytes = (await stat(mediaFilePath(video.originalPath))).size;
      } catch {
        /* Original evtl. schon gelöscht */
      }
    }
    if (Object.keys(patch).length > 0) {
      await db.update(videos).set(patch).where(eq(videos.id, videoId));
    }
  } catch {
    /* bewusst ignoriert */
  }
}

// Einmaliger Backfill beim Serverstart: Bestandsvideos (vor Einführung der
// Kontingente) bekommen storage_bytes/original_size_bytes nachgetragen, damit
// „Gesamtgröße" im Admin-Panel den echten Bestand zeigt. Läuft asynchron und
// überspringt still, was auf der Platte fehlt.
export async function backfillVideoStorage(): Promise<void> {
  const missing = await db
    .select({ id: videos.id })
    .from(videos)
    .where(and(isNull(videos.storageBytes), eq(videos.status, 'ready')))
    .all();
  for (const row of missing) {
    await recordVideoSizes(row.id);
  }
}
