import { apiFetch } from '$lib/api';
import { error, redirect } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await apiFetch(`/api/v1/videos/${params.id}`, undefined, fetch);
  if (res.status === 401) redirect(302, '/login');
  if (!res.ok) error(res.status, 'Video nicht gefunden');
  return { video: (await res.json()) as PublicVideo };
};
