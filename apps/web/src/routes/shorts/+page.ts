import { apiFetch } from '$lib/api';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { user } = await parent();
  const res = await apiFetch('/api/v1/videos/feed?type=short&limit=24', undefined, fetch);
  let items: PublicVideo[] = [];
  let nextCursor: number | null = null;
  if (res.ok) {
    const body = (await res.json()) as { items: PublicVideo[]; nextCursor: number | null };
    items = body.items;
    nextCursor = body.nextCursor;
  }

  // Deep-Link: /shorts?start=<videoId> beginnt bei genau diesem Short
  const startId = url.searchParams.get('start');
  if (startId && !items.some((v) => v.id === startId)) {
    const single = await apiFetch(`/api/v1/videos/${startId}`, undefined, fetch);
    if (single.ok) {
      const video = (await single.json()) as PublicVideo;
      if (video.isShort && video.status === 'ready') items = [video, ...items];
    }
  }

  return { items, nextCursor, startId, loggedIn: user !== null };
};
