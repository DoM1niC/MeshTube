import { apiFetch } from '#lib/api.ts';
import type { FeedItem, SubscriptionEntry } from '#lib/subscriptions.ts';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, feed: [], subscriptions: [], shorts: [], shortsSeed: 0 };

  const [feedRes, subsRes, shortsRes] = await Promise.all([
    apiFetch('/api/v1/subscriptions/feed', undefined, fetch),
    apiFetch('/api/v1/subscriptions', undefined, fetch),
    // Shorts abonnierter Kanäle getrennt vom Video-Feed (wie auf der Startseite)
    apiFetch('/api/v1/videos/feed?type=short&feed=abos&limit=12', undefined, fetch),
  ]);
  const feed = feedRes.ok ? (((await feedRes.json()) as { items: FeedItem[] }).items ?? []) : [];
  const subscriptions = subsRes.ok ? ((await subsRes.json()) as SubscriptionEntry[]) : [];
  const shorts = shortsRes.ok
    ? (((await shortsRes.json()) as { items: PublicVideo[] }).items ?? [])
    : [];
  // Startversatz für die föderierten Shorts. Bewusst hier und nicht in der
  // Komponente: `load` läuft bei SSR auf dem Server und wird ins HTML
  // serialisiert — ein Zufall in der Komponente würde beim Hydrate springen.
  return {
    loggedIn: true,
    feed,
    subscriptions,
    shorts,
    shortsSeed: Math.floor(Math.random() * 997),
  };
};
