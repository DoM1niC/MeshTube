import { apiFetch } from '$lib/api';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, url, params, parent }) => {
  const { user } = await parent();
  // browse=1: immersiver Swipe-Feed — die Instanz-Regel „sexuell/gewalttätig
  // von Discovery fernhalten" greift hier bewusst nicht (Warnschirm übernimmt).
  const res = await apiFetch('/api/v1/videos/feed?type=short&limit=24&browse=1', undefined, fetch);
  let items: PublicVideo[] = [];
  let nextCursor: number | null = null;
  if (res.ok) {
    const body = (await res.json()) as { items: PublicVideo[]; nextCursor: number | null };
    items = body.items;
    nextCursor = body.nextCursor;
  }

  // Deep-Link: /shorts/<videoId> beginnt bei genau diesem Short.
  // ?start=<id> bleibt als alter Query-Deeplink unterstützt (Abwärtskompatibilität).
  const startId = params.id ?? url.searchParams.get('start');
  if (startId && !items.some((v) => v.id === startId)) {
    const single = await apiFetch(`/api/v1/videos/${startId}`, undefined, fetch);
    if (single.ok) {
      const video = (await single.json()) as PublicVideo;
      if (video.isShort && video.status === 'ready') items = [video, ...items];
    } else {
      // Föderierter Short (RemoteShortCard-Link): als Start-Item einreihen —
      // exakt dieselbe Swipe-Ansicht wie bei lokalen Shorts.
      const remote = await apiFetch(
        `/api/v1/subscriptions/remote-videos/${startId}`,
        undefined,
        fetch,
      );
      if (remote.ok) {
        const { remoteVideoToShortItem } = await import('$lib/subscriptions');
        const video = (await remote.json()) as import('$lib/subscriptions').RemoteVideo;
        if (video.isShort && video.hlsUrl) items = [remoteVideoToShortItem(video), ...items];
      }
    }
  }

  // Für URL-Vorschau (OG/Twitter-Cards): Metadaten des geteilten Shorts. Bild als
  // absolute URL (Crawler folgen relativen og:image-Pfaden nicht zuverlässig).
  const startVideo = startId ? (items.find((v) => v.id === startId) ?? null) : null;
  const ogImage = startVideo?.thumbnailUrl
    ? new URL(startVideo.thumbnailUrl, url.origin).href
    : null;

  // Deep-Link aus einer Kommentar-Benachrichtigung: diesen Kommentar auf dem
  // Einstiegs-Short aufklappen + hervorheben (?comment=<id>).
  const commentId = url.searchParams.get('comment');

  return { items, nextCursor, startId, commentId, loggedIn: user !== null, startVideo, ogImage };
};
