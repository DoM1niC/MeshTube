import { and, desc, eq, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { CreateReportRequest, ReportStatus } from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, reports, users, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { videoMediaUrl } from './media.js';
import type { DbUser } from './users.js';

// Nutzer meldet ein Video/Short. Dedup: pro Nutzer nur eine OFFENE Meldung je
// Video (erledigte Meldungen erlauben eine erneute Meldung).
export async function createReport(
  user: DbUser,
  videoId: string,
  input: CreateReportRequest,
): Promise<void> {
  const video = await db.select({ id: videos.id }).from(videos).where(eq(videos.id, videoId)).get();
  if (!video) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');

  const existing = await db
    .select({ id: reports.id })
    .from(reports)
    .where(
      and(
        eq(reports.videoId, videoId),
        eq(reports.reporterId, user.id),
        eq(reports.status, 'open'),
      ),
    )
    .get();
  if (existing) {
    throw new ApiError(409, 'ALREADY_REPORTED', 'Du hast dieses Video bereits gemeldet.');
  }

  await db.insert(reports).values({
    id: uuidv7(),
    videoId,
    reporterId: user.id,
    reason: input.reason,
    detail: input.detail?.trim() ? input.detail.trim() : null,
    status: 'open',
    createdAt: Date.now(),
  });
}

// Admin-Liste: Meldungen gruppiert nach Video, offene zuerst (nach neuester
// Meldung sortiert). Jede Gruppe enthält die einzelnen Meldungen.
export async function listReports(status?: ReportStatus) {
  const rows = await db
    .select({ report: reports, video: videos, channel: channels, reporterEmail: users.email })
    .from(reports)
    .innerJoin(videos, eq(reports.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .leftJoin(users, eq(reports.reporterId, users.id))
    .where(status ? eq(reports.status, status) : undefined)
    .orderBy(desc(reports.createdAt))
    .limit(500)
    .all();

  const groups = new Map<
    string,
    {
      video: {
        id: string;
        title: string;
        isShort: boolean;
        thumbnailUrl: string | null;
        channel: { id: string; handle: string; name: string };
      };
      reports: {
        id: string;
        reason: string;
        detail: string | null;
        status: string;
        reporterEmail: string | null;
        createdAt: number;
      }[];
      openCount: number;
      latestAt: number;
    }
  >();

  for (const { report, video, channel, reporterEmail } of rows) {
    let group = groups.get(video.id);
    if (!group) {
      group = {
        video: {
          id: video.id,
          title: video.title,
          isShort: video.isShort,
          thumbnailUrl: await videoMediaUrl(video.thumbnailPath, video.id),
          channel: { id: channel.id, handle: channel.handle, name: channel.name },
        },
        reports: [],
        openCount: 0,
        latestAt: report.createdAt,
      };
      groups.set(video.id, group);
    }
    group.reports.push({
      id: report.id,
      reason: report.reason,
      detail: report.detail,
      status: report.status,
      reporterEmail,
      createdAt: report.createdAt,
    });
    if (report.status === 'open') group.openCount += 1;
    group.latestAt = Math.max(group.latestAt, report.createdAt);
  }

  return [...groups.values()].sort((a, b) => b.latestAt - a.latestAt);
}

// Anzahl offener Meldungen (für das Admin-Badge / die Übersicht).
export async function countOpenReports(): Promise<number> {
  const row = await db
    .select({ c: sql<number>`count(*)` })
    .from(reports)
    .where(eq(reports.status, 'open'))
    .get();
  return row?.c ?? 0;
}

// Eine einzelne Meldung erledigen/verwerfen.
export async function setReportStatus(
  admin: DbUser,
  reportId: string,
  status: Exclude<ReportStatus, 'open'>,
): Promise<void> {
  const report = await db.select().from(reports).where(eq(reports.id, reportId)).get();
  if (!report) throw new ApiError(404, 'NOT_FOUND', 'Meldung nicht gefunden.');
  await db
    .update(reports)
    .set({ status, handledById: admin.id, handledAt: Date.now() })
    .where(eq(reports.id, reportId));
}

// Alle offenen Meldungen eines Videos auf einmal abschließen (z. B. wenn der
// Admin das gemeldete Video prüft und als ok/erledigt markiert).
export async function resolveReportsForVideo(
  admin: DbUser,
  videoId: string,
  status: Exclude<ReportStatus, 'open'>,
): Promise<void> {
  await db
    .update(reports)
    .set({ status, handledById: admin.id, handledAt: Date.now() })
    .where(and(eq(reports.videoId, videoId), eq(reports.status, 'open')));
}
