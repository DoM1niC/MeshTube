import { apiFetch } from '$lib/api';
import type { InstanceAnalytics } from '$lib/analytics';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/analytics', undefined, fetch);
  return { instance: (res.ok ? await res.json() : null) as InstanceAnalytics | null };
};
