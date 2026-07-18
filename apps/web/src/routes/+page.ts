import { apiFetch } from '$lib/api';
import type { PublicLiveStream, PublicVideo, VideoCategory } from '@meshtube/shared';
import type { RemoteVideo } from '$lib/subscriptions';
import type { PageLoad } from './$types';

export type HomeFeed = 'neu' | 'fuer-dich' | 'abos' | 'weiterschauen';

const FEED_KEYS: HomeFeed[] = ['neu', 'fuer-dich', 'abos', 'weiterschauen'];

export const load: PageLoad = async ({ fetch, url, parent }) => {
  const { user } = await parent();
  const category = url.searchParams.get('category') ?? '';
  // Feed-Variante nur für eingeloggte Nutzer; ungültige Werte ignorieren.
  // Mit ?category (z. B. Kategorie-Link) implizit chronologisch, sonst „Für dich".
  const raw = url.searchParams.get('feed');
  const requested = raw && (FEED_KEYS as string[]).includes(raw) ? (raw as HomeFeed) : null;
  const feed: HomeFeed = user ? (requested ?? (category ? 'neu' : 'fuer-dich')) : 'neu';
  // Kategorie-Filter nur im chronologischen Feed
  const useCategory = feed === 'neu' ? category : '';

  const feedQuery = new URLSearchParams({ type: 'video' });
  if (feed !== 'neu') feedQuery.set('feed', feed);
  if (useCategory) feedQuery.set('category', useCategory);

  // Shorts-Reihe: Abos-Tab → Shorts abonnierter Kanäle; Neueste-Tab → strikt
  // chronologisch (feed=neu, damit neue Shorts sofort auftauchen); „Für dich" →
  // personalisierte allgemeine Shorts-Reihe (kein feed-Param).
  const shortsQuery = new URLSearchParams({ type: 'short', limit: '12' });
  if (feed === 'abos') shortsQuery.set('feed', 'abos');
  else if (feed === 'neu') shortsQuery.set('feed', 'neu');

  const [feedRes, shortsRes, liveRes, catRes, remoteRes] = await Promise.all([
    apiFetch(`/api/v1/videos/feed?${feedQuery.toString()}`, undefined, fetch),
    apiFetch(`/api/v1/videos/feed?${shortsQuery.toString()}`, undefined, fetch),
    apiFetch('/api/v1/live/feed', undefined, fetch),
    apiFetch('/api/v1/categories?ranked=1', undefined, fetch),
    // Föderierte Abo-Videos (nur wenn der Admin es aktiviert hat — sonst leer)
    apiFetch('/api/v1/videos/home-remote?limit=12', undefined, fetch),
  ]);
  const feedData = feedRes.ok ? await feedRes.json() : { items: [], nextCursor: null };
  const shorts = shortsRes.ok ? await shortsRes.json() : { items: [] };
  const live = liveRes.ok ? await liveRes.json() : { items: [] };
  const categories = catRes.ok ? await catRes.json() : [];
  const remote = remoteRes.ok ? await remoteRes.json() : { items: [] };
  return {
    videos: feedData.items as PublicVideo[],
    nextCursor: (feedData.nextCursor ?? null) as number | null,
    shorts: shorts.items as PublicVideo[],
    liveStreams: live.items as PublicLiveStream[],
    categories: categories as VideoCategory[],
    remoteVideos: remote.items as RemoteVideo[],
    activeCategory: useCategory,
    activeFeed: feed,
    loggedIn: !!user,
    // Für die Link-Vorschau (OG): absolute Basis-URL zum instanzeigenen OG-Bild
    origin: url.origin,
  };
};
