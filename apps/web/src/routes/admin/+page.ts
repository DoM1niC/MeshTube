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
  const res = await fetch('/api/v1/admin/stats');
  return { stats: (res.ok ? await res.json() : null) as AdminStats | null };
};
