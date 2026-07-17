import { redirect } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export interface HistoryEntry {
  watchedAt: number;
  video: PublicVideo;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await fetch('/api/v1/history');
  if (res.status === 401) redirect(302, '/login');
  const history = res.ok ? (((await res.json()) as { items: HistoryEntry[] }).items ?? []) : [];
  return { history };
};
