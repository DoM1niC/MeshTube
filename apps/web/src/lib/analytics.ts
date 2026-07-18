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
  topVideos: {
    id: string;
    title: string;
    isShort: boolean;
    views: number;
    thumbnailUrl: string | null;
    channelName: string;
  }[];
  topChannels: { id: string; handle: string; name: string; avatarUrl: string | null; views: number }[];
}

function dayLabel(day: number): string {
  return new Date(day).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
}

// Chat-Tagesreihe → Chart-Punkte mit deutscher Datums-Beschriftung.
export function daysToPoints(days: DayPoint[]): { label: string; value: number }[] {
  return days.map((p) => ({ label: dayLabel(p.day), value: p.count }));
}

// Video-Tagesreihe → Aufrufe pro Tag.
export function viewsToPoints(days: VideoDayPoint[]): { label: string; value: number }[] {
  return days.map((p) => ({ label: dayLabel(p.day), value: p.views }));
}

// Video-Tagesreihe → Wiedergabezeit pro Tag in Minuten (gerundet).
export function watchMinutesToPoints(days: VideoDayPoint[]): { label: string; value: number }[] {
  return days.map((p) => ({ label: dayLabel(p.day), value: Math.round(p.watchSeconds / 60) }));
}
