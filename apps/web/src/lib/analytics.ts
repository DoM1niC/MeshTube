// Client-seitige Analytics-Typen (spiegeln services/analytics.ts). Bewusst hier
// statt in @meshtube/shared, um Konflikte mit parallelen shared-Änderungen zu vermeiden.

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
  if (bucket === 'month') return d.toLocaleDateString('de-DE', { month: 'short', year: '2-digit' });
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
}

// Chat-Tagesreihe → Chart-Punkte mit deutscher Datums-Beschriftung.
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
