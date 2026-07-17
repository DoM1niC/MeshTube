import { apiFetch } from '$lib/api';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const [feedRes, shortsRes] = await Promise.all([
    apiFetch('/api/v1/videos/feed?type=video', undefined, fetch),
    apiFetch('/api/v1/videos/feed?type=short&limit=12', undefined, fetch),
  ]);
  const feed = feedRes.ok ? await feedRes.json() : { items: [], nextCursor: null };
  const shorts = shortsRes.ok ? await shortsRes.json() : { items: [] };
  return {
    videos: feed.items as PublicVideo[],
    nextCursor: (feed.nextCursor ?? null) as number | null,
    shorts: shorts.items as PublicVideo[],
  };
};
