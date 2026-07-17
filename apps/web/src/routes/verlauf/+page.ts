import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export interface HistoryEntry {
  watchedAt: number;
  video: PublicVideo;
}

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, history: [] };
  const res = await fetch('/api/v1/history');
  const history = res.ok ? (((await res.json()) as { items: HistoryEntry[] }).items ?? []) : [];
  return { loggedIn: true, history };
};
