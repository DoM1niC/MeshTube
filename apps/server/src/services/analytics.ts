import { and, count, desc, eq, gte, inArray, isNull, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  channels,
  chatMessages,
  follows,
  liveStreams,
  users,
  videos,
  watchHistory,
} from '../db/schema.js';
import { isChannelLive } from '../lib/liveState.js';
import { channelSubscriberCount } from './channels.js';
import { mediaUrl } from './media.js';

const DAY_MS = 86_400_000;

export interface DayPoint {
  day: number; // Millisekunden zum Tagesbeginn (UTC)
  count: number;
}

export interface VideoAnalytics {
  id: string;
  title: string;
  isShort: boolean;
  views: number;
  likes: number;
  dislikes: number;
  comments: number;
  // aus watch_history abgeleitet (bereits gesammelt)
  viewers: number; // eindeutige Zuschauer mit Verlaufseintrag
  avgWatchSeconds: number; // ø zuletzt erreichte Position
  completionRate: number; // Anteil „fertig geschaut" (0–1)
  activity: DayPoint[]; // Aktivität der letzten 28 Tage
}

export interface LivestreamActivity {
  isLive: boolean;
  lastStartedAt: number | null;
  lastEndedAt: number | null;
  totalMessages: number; // Chat-Nachrichten gesamt (ohne gelöschte)
  chatActivity: DayPoint[]; // Chat-Nachrichten pro Tag (letzte 28 Tage)
}

export interface ChannelAnalytics {
  totals: {
    views: number;
    videos: number;
    shorts: number;
    subscribers: number;
    likes: number;
    comments: number;
    watchHours: number; // grobe Schätzung aus watch_history-Positionen
  };
  activity: DayPoint[]; // Zuschauer-Aktivität der letzten 28 Tage
  topVideos: Array<{
    id: string;
    title: string;
    isShort: boolean;
    views: number;
    thumbnailUrl: string | null;
  }>;
  // null = für diesen Kanal wurde nie Livestreaming eingerichtet
  livestream: LivestreamActivity | null;
}

// Zusammenhängende Tagesreihe der letzten `days` Tage (fehlende Tage = 0).
function fillDays(rows: Array<{ day: number; count: number }>, days = 28): DayPoint[] {
  const byDay = new Map(rows.map((r) => [r.day, r.count]));
  const todayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const out: DayPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = todayStart - i * DAY_MS;
    out.push({ day, count: byDay.get(day) ?? 0 });
  }
  return out;
}

// Aktivität (watch_history-Einträge) pro Tag über eine Menge von Video-IDs.
async function activityForVideos(videoIds: string[], days = 28): Promise<DayPoint[]> {
  if (videoIds.length === 0) return fillDays([], days);
  const since = (Math.floor(Date.now() / DAY_MS) - (days - 1)) * DAY_MS;
  const dayExpr = sql<number>`(${watchHistory.watchedAt} / ${DAY_MS}) * ${DAY_MS}`;
  const rows = await db
    .select({ day: dayExpr, count: count() })
    .from(watchHistory)
    .where(and(inArray(watchHistory.videoId, videoIds), gte(watchHistory.watchedAt, since)))
    .groupBy(dayExpr)
    .all();
  return fillDays(
    rows.map((r) => ({ day: Number(r.day), count: Number(r.count) })),
    days,
  );
}

// Livestream-Aktivität eines Kanals (Status + Chat-Zeitreihe). null, wenn nie
// eingerichtet.
async function livestreamActivity(channelId: string): Promise<LivestreamActivity | null> {
  const stream = await db
    .select({ id: liveStreams.id, startedAt: liveStreams.startedAt, endedAt: liveStreams.endedAt })
    .from(liveStreams)
    .where(eq(liveStreams.channelId, channelId))
    .get();
  if (!stream) return null;

  const totalRow = await db
    .select({ n: count() })
    .from(chatMessages)
    .where(and(eq(chatMessages.streamId, stream.id), isNull(chatMessages.deletedAt)))
    .get();

  const since = (Math.floor(Date.now() / DAY_MS) - 27) * DAY_MS;
  const dayExpr = sql<number>`(${chatMessages.createdAt} / ${DAY_MS}) * ${DAY_MS}`;
  const rows = await db
    .select({ day: dayExpr, count: count() })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.streamId, stream.id),
        isNull(chatMessages.deletedAt),
        gte(chatMessages.createdAt, since),
      ),
    )
    .groupBy(dayExpr)
    .all();

  return {
    isLive: isChannelLive(channelId),
    lastStartedAt: stream.startedAt,
    lastEndedAt: stream.endedAt,
    totalMessages: Number(totalRow?.n ?? 0),
    chatActivity: fillDays(
      rows.map((r) => ({ day: Number(r.day), count: Number(r.count) })),
      28,
    ),
  };
}

export async function channelAnalytics(channelId: string): Promise<ChannelAnalytics> {
  const rows = await db
    .select({
      id: videos.id,
      title: videos.title,
      isShort: videos.isShort,
      views: videos.views,
      likes: videos.likesCount,
      comments: videos.commentsCount,
      thumbnailPath: videos.thumbnailPath,
    })
    .from(videos)
    .where(eq(videos.channelId, channelId))
    .all();

  const totals = rows.reduce(
    (acc, v) => {
      acc.views += v.views;
      acc.likes += v.likes;
      acc.comments += v.comments;
      if (v.isShort) acc.shorts += 1;
      else acc.videos += 1;
      return acc;
    },
    { views: 0, videos: 0, shorts: 0, likes: 0, comments: 0 },
  );

  const subscribers = await channelSubscriberCount(channelId);

  // grobe Wiedergabezeit: Summe der zuletzt erreichten Positionen aller Zuschauer
  const watchRow = await db
    .select({ seconds: sql<number>`coalesce(sum(${watchHistory.positionSeconds}), 0)` })
    .from(watchHistory)
    .innerJoin(videos, eq(watchHistory.videoId, videos.id))
    .where(eq(videos.channelId, channelId))
    .get();
  const watchHours = Math.round(((watchRow?.seconds ?? 0) / 3600) * 10) / 10;

  const activity = await activityForVideos(
    rows.map((r) => r.id),
    28,
  );

  const topVideos = [...rows]
    .sort((a, b) => b.views - a.views)
    .slice(0, 5)
    .map((v) => ({
      id: v.id,
      title: v.title,
      isShort: v.isShort,
      views: v.views,
      thumbnailUrl: mediaUrl(v.thumbnailPath),
    }));

  return {
    totals: { ...totals, subscribers, watchHours },
    activity,
    topVideos,
    livestream: await livestreamActivity(channelId),
  };
}

export async function videoAnalytics(videoId: string): Promise<VideoAnalytics | null> {
  const video = await db
    .select({
      id: videos.id,
      title: videos.title,
      isShort: videos.isShort,
      views: videos.views,
      likes: videos.likesCount,
      dislikes: videos.dislikesCount,
      comments: videos.commentsCount,
    })
    .from(videos)
    .where(eq(videos.id, videoId))
    .get();
  if (!video) return null;

  const agg = await db
    .select({
      viewers: count(),
      avgPos: sql<number>`coalesce(avg(${watchHistory.positionSeconds}), 0)`,
      completed: sql<number>`coalesce(sum(case when ${watchHistory.completed} then 1 else 0 end), 0)`,
    })
    .from(watchHistory)
    .where(eq(watchHistory.videoId, videoId))
    .get();

  const viewers = Number(agg?.viewers ?? 0);
  const activity = await activityForVideos([videoId], 28);

  return {
    ...video,
    viewers,
    avgWatchSeconds: Math.round(Number(agg?.avgPos ?? 0)),
    completionRate: viewers > 0 ? Number(agg?.completed ?? 0) / viewers : 0,
    activity,
  };
}

// ── Instanzweite Statistiken (nur Admin) ─────────────────────────────────

export interface InstanceAnalytics {
  totals: {
    views: number;
    videos: number;
    shorts: number;
    channels: number;
    users: number;
    subscribers: number;
    likes: number;
    comments: number;
    watchHours: number;
  };
  activity: DayPoint[];
  topVideos: Array<{
    id: string;
    title: string;
    isShort: boolean;
    views: number;
    thumbnailUrl: string | null;
    channelName: string;
  }>;
  topChannels: Array<{
    id: string;
    handle: string;
    name: string;
    avatarUrl: string | null;
    views: number;
  }>;
}

export async function instanceAnalytics(): Promise<InstanceAnalytics> {
  const vids = await db
    .select({
      isShort: videos.isShort,
      views: videos.views,
      likes: videos.likesCount,
      comments: videos.commentsCount,
    })
    .from(videos)
    .all();
  const totals = vids.reduce(
    (a, v) => {
      a.views += v.views;
      a.likes += v.likes;
      a.comments += v.comments;
      if (v.isShort) a.shorts += 1;
      else a.videos += 1;
      return a;
    },
    { views: 0, videos: 0, shorts: 0, likes: 0, comments: 0 },
  );

  const [chRow, usRow, subRow, watchRow] = await Promise.all([
    db.select({ n: count() }).from(channels).get(),
    db.select({ n: count() }).from(users).get(),
    db.select({ n: count() }).from(follows).where(isNotNull(follows.channelId)).get(),
    db
      .select({ s: sql<number>`coalesce(sum(${watchHistory.positionSeconds}), 0)` })
      .from(watchHistory)
      .get(),
  ]);

  const since = (Math.floor(Date.now() / DAY_MS) - 27) * DAY_MS;
  const dayExpr = sql<number>`(${watchHistory.watchedAt} / ${DAY_MS}) * ${DAY_MS}`;
  const actRows = await db
    .select({ day: dayExpr, count: count() })
    .from(watchHistory)
    .where(gte(watchHistory.watchedAt, since))
    .groupBy(dayExpr)
    .all();

  const topVideoRows = await db
    .select({ video: videos, channel: channels })
    .from(videos)
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .orderBy(desc(videos.views))
    .limit(5)
    .all();

  const viewsSum = sql<number>`coalesce(sum(${videos.views}), 0)`;
  const topChannelRows = await db
    .select({
      id: channels.id,
      handle: channels.handle,
      name: channels.name,
      avatarPath: channels.avatarPath,
      views: viewsSum,
    })
    .from(channels)
    .leftJoin(videos, eq(videos.channelId, channels.id))
    .groupBy(channels.id)
    .orderBy(desc(viewsSum))
    .limit(5)
    .all();

  return {
    totals: {
      ...totals,
      channels: Number(chRow?.n ?? 0),
      users: Number(usRow?.n ?? 0),
      subscribers: Number(subRow?.n ?? 0),
      watchHours: Math.round(((watchRow?.s ?? 0) / 3600) * 10) / 10,
    },
    activity: fillDays(
      actRows.map((r) => ({ day: Number(r.day), count: Number(r.count) })),
      28,
    ),
    topVideos: topVideoRows.map((r) => ({
      id: r.video.id,
      title: r.video.title,
      isShort: r.video.isShort,
      views: r.video.views,
      thumbnailUrl: mediaUrl(r.video.thumbnailPath),
      channelName: r.channel.name,
    })),
    topChannels: topChannelRows.map((r) => ({
      id: r.id,
      handle: r.handle,
      name: r.name,
      avatarUrl: mediaUrl(r.avatarPath),
      views: Number(r.views),
    })),
  };
}
