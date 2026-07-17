import { apiFetch } from '$lib/api';
import { redirect } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/videos/mine', undefined, fetch);
  if (res.status === 401) redirect(302, '/login');
  return { videos: (res.ok ? await res.json() : []) as PublicVideo[] };
};
