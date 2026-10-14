import { apiFetch } from '#lib/api.ts';
import type { InstanceAnalytics } from '#lib/analytics.ts';
import type { PageLoad } from './$types';

export interface AdminStats {
  users: number;
  videos: number;
  channels: number;
  pendingJobs: number;
  runners: number;
  runnersOnline: number;
}

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  const isAdmin = user?.role === 'admin';
  // Instanzweite Analytics sind Admin-only (403 für Moderatoren) → nur dann laden.
  const [statsRes, analyticsRes] = await Promise.all([
    apiFetch('/api/v1/admin/stats', undefined, fetch),
    isAdmin ? apiFetch('/api/v1/admin/analytics', undefined, fetch) : Promise.resolve(null),
  ]);
  return {
    stats: (statsRes.ok ? await statsRes.json() : null) as AdminStats | null,
    instance: (analyticsRes?.ok ? await analyticsRes.json() : null) as InstanceAnalytics | null,
  };
};
