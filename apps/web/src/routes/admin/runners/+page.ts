import { apiFetch } from '$lib/api';
import type { PageLoad } from './$types';

export interface AdminRunner {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt: number | null;
  currentJob: { id: string; videoId: string; progress: number } | null;
  createdAt: number;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/runners', undefined, fetch);
  return { runners: (res.ok ? await res.json() : []) as AdminRunner[] };
};
