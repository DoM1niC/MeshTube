import type { FeedItem, SubscriptionEntry } from '$lib/subscriptions';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, feed: [], subscriptions: [] };

  const [feedRes, subsRes] = await Promise.all([
    fetch('/api/v1/subscriptions/feed'),
    fetch('/api/v1/subscriptions'),
  ]);
  const feed = feedRes.ok ? (((await feedRes.json()) as { items: FeedItem[] }).items ?? []) : [];
  const subscriptions = subsRes.ok ? ((await subsRes.json()) as SubscriptionEntry[]) : [];
  return { loggedIn: true, feed, subscriptions };
};
