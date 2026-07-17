import { apiFetch } from '$lib/api';
import type { FeedItem, SubscriptionEntry } from '$lib/subscriptions';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, feed: [], subscriptions: [] };

  const [feedRes, subsRes] = await Promise.all([
    apiFetch('/api/v1/subscriptions/feed', undefined, fetch),
    apiFetch('/api/v1/subscriptions', undefined, fetch),
  ]);
  const feed = feedRes.ok ? (((await feedRes.json()) as { items: FeedItem[] }).items ?? []) : [];
  const subscriptions = subsRes.ok ? ((await subsRes.json()) as SubscriptionEntry[]) : [];
  return { loggedIn: true, feed, subscriptions };
};
