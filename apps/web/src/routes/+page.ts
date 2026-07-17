import { apiFetch } from '$lib/api';
import type { PublicLiveStream, PublicVideo, VideoCategory } from '@meshtube/shared';
import type { PageLoad } from './$types';

export type HomeFeed = 'neu' | 'fuer-dich' | 'abos' | 'weiterschauen';

export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { user } = await parent();
  const category = url.searchParams.get('category') ?? '';
  // Feed-Variante nur für eingeloggte Nutzer; Default „Für dich". Gäste: chronologisch.
  const requested = url.searchParams.get('feed') as HomeFeed | null;
  const feed: HomeFeed = user ? (requested ?? 'fuer-dich') : 'neu';
  // Kategorie-Filter nur im chronologischen Feed
  const useCategory = feed === 'neu' ? category : '';

  const feedQuery = new URLSearchParams({ type: 'video' });
  if (feed !== 'neu') feedQuery.set('feed', feed);
  if (useCategory) feedQuery.set('category', useCategory);

  const [feedRes, shortsRes, liveRes, catRes] = await Promise.all([
    apiFetch(`/api/v1/videos/feed?${feedQuery.toString()}`, undefined, fetch),
    apiFetch('/api/v1/videos/feed?type=short&limit=12', undefined, fetch),
    apiFetch('/api/v1/live/feed', undefined, fetch),
    apiFetch('/api/v1/categories', undefined, fetch),
  ]);
  const feedData = feedRes.ok ? await feedRes.json() : { items: [], nextCursor: null };
  const shorts = shortsRes.ok ? await shortsRes.json() : { items: [] };
  const live = liveRes.ok ? await liveRes.json() : { items: [] };
  const categories = catRes.ok ? await catRes.json() : [];
  return {
    videos: feedData.items as PublicVideo[],
    nextCursor: (feedData.nextCursor ?? null) as number | null,
    shorts: shorts.items as PublicVideo[],
    liveStreams: live.items as PublicLiveStream[],
    categories: categories as VideoCategory[],
    activeCategory: useCategory,
    activeFeed: feed,
    loggedIn: !!user,
  };
};
