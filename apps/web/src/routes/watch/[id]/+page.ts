import { error } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await fetch(`/api/v1/videos/${params.id}`);
  if (!res.ok) error(res.status, 'Video nicht gefunden');
  return { video: (await res.json()) as PublicVideo };
};
