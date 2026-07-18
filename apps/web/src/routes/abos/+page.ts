import { apiFetch } from '$lib/api';
import type { FeedItem, SubscriptionEntry } from '$lib/subscriptions';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, feed: [], subscriptions: [], shorts: [] };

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
  return { loggedIn: true, feed, subscriptions, shorts };
};
