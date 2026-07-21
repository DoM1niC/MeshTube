import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await apiFetch(`/api/v1/videos/${params.id}`, undefined, fetch);
  if (res.status === 404) error(404, 'Video nicht gefunden.');
  if (!res.ok) error(res.status, 'Video konnte nicht geladen werden.');
  return { video: (await res.json()) as PublicVideo };
};
