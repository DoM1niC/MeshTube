// Typen & Helfer für Abos und föderierte (remote) Videos

import type { PublicChannel, PublicVideo } from '@meshtube/shared';
import { apiFetch } from './api';

/**
 * Meldet der eigenen Instanz, dass ein föderiertes Video nicht direkt abspielbar
 * war. Sie prüft den Host daraufhin selbst nach und liefert ihn — wenn sich der
 * Befund bestätigt — künftig über den eigenen Proxy aus. Fehler sind egal: Der
 * Player hat in diesem Moment längst auf die Ausweichquelle umgeschaltet.
 */
export function reportRemoteMediaFailure(videoId: string): void {
  void apiFetch('/api/v1/remote-media/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId }),
  }).catch(() => {});
}

export interface RemoteSubscription {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  domain: string;
}

export interface SubscriptionEntry {
  id: string;
  createdAt: number;
  channel: PublicChannel | null;
  remote: RemoteSubscription | null;
}

/** Föderierter (remote) Kanal für die Remote-Kanalseite. */
export interface RemoteChannel {
  id: string;
  handle: string;
  name: string;
  domain: string;
  avatarUrl: string | null;
  /** Banner-Bild des Remote-Kanals (AP-`image`), falls vorhanden. */
  bannerUrl: string | null;
  /** Kanalbeschreibung (AP-`summary`) für den „Über"-Tab. */
  description: string | null;
  /** AP-Actor-URL der Origin-Instanz (Link „auf Origin ansehen"). */
  uri: string;
  type: string;
  videoCount: number;
  isFollowing: boolean;
}

export interface RemoteVideo {
  id: string;
  uri: string;
  title: string;
  description: string;
  durationSeconds: number | null;
  /** Story-Erkennung wie lokal: Dauer ≤ shortMaxSeconds ⇒ Short */
  isShort: boolean;
  /** Sensibel-Flag der Origin (AP kennt keine Kategorien) */
  sensitive: boolean;
  /** Zähler der Origin-Instanz (beim Abo-Refresh aktualisiert) */
  views: number;
  likesCount: number;
  dislikesCount: number;
  commentsCount: number;
  /** Kapitel der Origin (nur im Detail-Endpoint enthalten) */
  chapters?: Array<{ start: number; title: string }>;
  thumbnailUrl: string | null;
  hlsUrl: string | null;
  /** Ausweich-Quelle (Proxy der eigenen Instanz), falls der Direktabruf scheitert */
  hlsFallbackUrl?: string | null;
  watchUrl: string;
  publishedAt: number;
  channel: {
    id: string;
    handle: string;
    name: string;
    avatarUrl: string | null;
  };
}

export type FeedItem =
  | { remote: false; publishedAt: number; video: PublicVideo }
  | { remote: true; publishedAt: number; video: RemoteVideo };

/** Domain der Original-Instanz eines Remote-Videos (aus watchUrl bzw. uri). */
export function remoteVideoDomain(video: RemoteVideo): string {
  try {
    return new URL(video.watchUrl || video.uri).hostname;
  } catch {
    return '';
  }
}

/** Handle inkl. Domain, z. B. „name@instanz.tld". */
export function remoteChannelHandle(video: RemoteVideo): string {
  const domain = remoteVideoDomain(video);
  return video.channel.handle.includes('@') || domain === ''
    ? video.channel.handle
    : `${video.channel.handle}@${domain}`;
}

// Remote-Short als PublicVideo-kompatibles Feed-Item (remote:true) — dieselbe
// Form, die der Server bei „Föderierte Shorts im Shorts-Feed" liefert. Damit
// startet ein RemoteShortCard-Klick den normalen Swipe-Feed (/shorts/<id>).
export function remoteVideoToShortItem(video: RemoteVideo): PublicVideo {
  return { ...remoteVideoToItem(video), isShort: true };
}

// Föderiertes Video (Short ODER normales Video) in PublicVideo-Form mit
// remote:true — für Listen, die lokale und föderierte Einträge mischen
// (Playlists, Suche, #lib/playContext).
export function remoteVideoToItem(video: RemoteVideo): PublicVideo {
  return {
    id: video.id,
    title: video.title,
    description: video.description,
    visibility: 'public',
    status: 'ready',
    isShort: video.isShort,
    shortPreference: 'auto',
    sensitiveType: video.sensitive ? 'other' : null,
    durationSeconds: video.durationSeconds,
    thumbnailUrl: video.thumbnailUrl,
    previewUrl: null,
    hlsUrl: video.hlsUrl,
    hlsFallbackUrl: video.hlsFallbackUrl ?? null,
    views: video.views,
    likes: video.likesCount,
    dislikes: video.dislikesCount,
    commentsCount: video.commentsCount,
    createdAt: video.publishedAt ?? 0,
    publishedAt: video.publishedAt,
    tags: [],
    category: null,
    downloadEnabled: false,
    downloadable: false,
    hasChatReplay: false,
    remote: true,
    channel: {
      id: video.channel.id,
      handle: video.channel.handle,
      name: video.channel.name,
      avatarUrl: video.channel.avatarUrl,
      live: false,
      // Föderierte Inhalte sind per Definition öffentlich (sie kamen über AP)
      audience: 'public',
    },
    collaborators: [],
  };
}
