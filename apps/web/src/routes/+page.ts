import { apiFetch } from '$lib/api';
import type { PublicLiveStream, PublicVideo, VideoCategory } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, url }) => {
  const category = url.searchParams.get('category') ?? '';
  const feedUrl = `/api/v1/videos/feed?type=video${
    category ? `&category=${encodeURIComponent(category)}` : ''
  }`;
  const [feedRes, shortsRes, liveRes, catRes] = await Promise.all([
    apiFetch(feedUrl, undefined, fetch),
    apiFetch('/api/v1/videos/feed?type=short&limit=12', undefined, fetch),
    apiFetch('/api/v1/live/feed', undefined, fetch),
    apiFetch('/api/v1/categories', undefined, fetch),
  ]);
  const feed = feedRes.ok ? await feedRes.json() : { items: [], nextCursor: null };
  const shorts = shortsRes.ok ? await shortsRes.json() : { items: [] };
  const live = liveRes.ok ? await liveRes.json() : { items: [] };
  const categories = catRes.ok ? await catRes.json() : [];
  return {
    videos: feed.items as PublicVideo[],
    nextCursor: (feed.nextCursor ?? null) as number | null,
    shorts: shorts.items as PublicVideo[],
    liveStreams: live.items as PublicLiveStream[],
    categories: categories as VideoCategory[],
    activeCategory: category,
  };
};
