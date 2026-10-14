import { apiFetch } from '#lib/api.ts';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export interface HistoryEntry {
  watchedAt: number;
  video: PublicVideo;
}

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, history: [] };
  const res = await apiFetch('/api/v1/history', undefined, fetch);
  const history = res.ok ? (((await res.json()) as { items: HistoryEntry[] }).items ?? []) : [];
  return { loggedIn: true, history };
};
