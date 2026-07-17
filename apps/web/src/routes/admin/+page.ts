import { apiFetch } from '$lib/api';
import type { PageLoad } from './$types';

export interface AdminStats {
  users: number;
  videos: number;
  channels: number;
  pendingJobs: number;
  runners: number;
  runnersOnline: number;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/stats', undefined, fetch);
  return { stats: (res.ok ? await res.json() : null) as AdminStats | null };
};
