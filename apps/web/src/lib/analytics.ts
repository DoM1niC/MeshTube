// Client-seitige Analytics-Typen (spiegeln services/analytics.ts). Bewusst hier
// statt in @meshtube/shared, um Konflikte mit parallelen shared-Änderungen zu vermeiden.

export interface DayPoint {
  day: number;
  count: number;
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
  activity: DayPoint[];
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
  activity: DayPoint[];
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

// Tagesreihe → Chart-Punkte mit deutscher Datums-Beschriftung.
export function daysToPoints(days: DayPoint[]): { label: string; value: number }[] {
  return days.map((p) => ({
    label: new Date(p.day).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }),
    value: p.count,
  }));
}
