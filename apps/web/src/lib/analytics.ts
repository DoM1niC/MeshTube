// Client-seitige Analytics-Typen (spiegeln services/analytics.ts). Bewusst hier
// statt in @meshtube/shared, um Konflikte mit parallelen shared-Änderungen zu vermeiden.
import { intlLocale } from '#lib/format.ts';
import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';

// Chat-Zeitreihe (Live): Ereignis-Zählung pro Tag.
export interface DayPoint {
  day: number;
  count: number;
}

// Video-Zeitreihe: präzise Aufrufe + Wiedergabezeit pro Tag.
export interface VideoDayPoint {
  day: number;
  views: number;
  watchSeconds: number;
}

export type AnalyticsRangeKey = '7d' | '28d' | '90d' | '12m' | 'all';
export type AnalyticsBucket = 'day' | 'week' | 'month';

/** Zeitraum-Chips (Admin-Übersicht, Studio-Statistik) */
export const ANALYTICS_RANGES: { key: AnalyticsRangeKey; label: MessageKey }[] = [
  { key: '7d', label: 'analytics.range7d' },
  { key: '28d', label: 'analytics.range28d' },
  { key: '90d', label: 'analytics.range90d' },
  { key: '12m', label: 'analytics.range12m' },
  { key: 'all', label: 'analytics.rangeAll' },
];

/** „Pro Tag/Woche/Monat" — folgt der Bucket-Größe des Servers */
export function bucketLabel(bucket: AnalyticsBucket): string {
  if (bucket === 'month') return t('analytics.perMonth');
  return bucket === 'week' ? t('analytics.perWeek') : t('analytics.perDay');
}

/** Welcher Zeitraum steckt in `activity` (Server-Antwort)? */
export interface AnalyticsRangeInfo {
  key: AnalyticsRangeKey;
  bucket: AnalyticsBucket;
  from: number;
  to: number;
  /** Summen NUR über diesen Zeitraum — totals sind Gesamtwerte */
  views: number;
  watchHours: number;
}

export interface LivestreamActivity {
  isLive: boolean;
  lastStartedAt: number | null;
  lastEndedAt: number | null;
  totalMessages: number;
  chatActivity: DayPoint[];
}

export interface ChannelAnalytics {
  totals: {
    views: number;
    videos: number;
    shorts: number;
    subscribers: number;
    likes: number;
    comments: number;
    watchHours: number;
  };
  activity: VideoDayPoint[];
  range: AnalyticsRangeInfo;
  topVideos: {
    id: string;
    title: string;
    isShort: boolean;
    views: number;
    thumbnailUrl: string | null;
  }[];
  livestream: LivestreamActivity | null;
}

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
  activity: VideoDayPoint[];
  range: AnalyticsRangeInfo;
  topVideos: {
    id: string;
    title: string;
    isShort: boolean;
    views: number;
    thumbnailUrl: string | null;
    channelName: string;
  }[];
  topChannels: {
    id: string;
    handle: string;
    name: string;
    avatarUrl: string | null;
    views: number;
  }[];
}

function dayLabel(day: number, bucket: AnalyticsBucket = 'day'): string {
  const d = new Date(day);
  // Monatsbuckets brauchen Monat + Jahr (sonst sind Juli 2025 und Juli 2026
  // nicht auseinanderzuhalten), Wochen den Datumsbeginn.
  // Die Buckets des Servers beginnen um Mitternacht UTC (statsDayKey). In der
  // Zeitzone des Browsers gelesen, stünde westlich von UTC der Vortag bzw. der
  // Vormonat an der Achse — deshalb auch in UTC beschriften.
  if (bucket === 'month')
    return d.toLocaleDateString(intlLocale(), { month: 'short', year: '2-digit', timeZone: 'UTC' });
  return d.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
}

// Chat-Tagesreihe → Chart-Punkte mit Datums-Beschriftung in der Oberflächensprache.
export function daysToPoints(
  days: DayPoint[],
  bucket: AnalyticsBucket = 'day',
): { label: string; value: number }[] {
  return days.map((p) => ({ label: dayLabel(p.day, bucket), value: p.count }));
}

// Video-Tagesreihe → Aufrufe pro Tag.
export function viewsToPoints(
  days: VideoDayPoint[],
  bucket: AnalyticsBucket = 'day',
): { label: string; value: number }[] {
  return days.map((p) => ({ label: dayLabel(p.day, bucket), value: p.views }));
}

// Video-Tagesreihe → Wiedergabezeit pro Tag in Minuten (gerundet).
export function watchMinutesToPoints(
  days: VideoDayPoint[],
  bucket: AnalyticsBucket = 'day',
): { label: string; value: number }[] {
  return days.map((p) => ({
    label: dayLabel(p.day, bucket),
    value: Math.round(p.watchSeconds / 60),
  }));
}
