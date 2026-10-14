import { apiFetch } from '#lib/api.ts';
import type { VideoCategory } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/categories', undefined, fetch);
  return { categories: (res.ok ? await res.json() : []) as VideoCategory[] };
};
