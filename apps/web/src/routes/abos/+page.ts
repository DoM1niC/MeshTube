import { redirect } from '@sveltejs/kit';
import type { FeedItem, SubscriptionEntry } from '$lib/subscriptions';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const [feedRes, subsRes] = await Promise.all([
    fetch('/api/v1/subscriptions/feed'),
    fetch('/api/v1/subscriptions'),
  ]);
  if (feedRes.status === 401 || subsRes.status === 401) redirect(302, '/login');
  const feed = feedRes.ok ? (((await feedRes.json()) as { items: FeedItem[] }).items ?? []) : [];
  const subscriptions = subsRes.ok ? ((await subsRes.json()) as SubscriptionEntry[]) : [];
  return { feed, subscriptions };
};
