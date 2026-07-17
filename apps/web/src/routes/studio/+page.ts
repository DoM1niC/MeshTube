import { redirect } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const res = await fetch('/api/v1/videos/mine');
  if (res.status === 401) redirect(302, '/login');
  return { videos: (res.ok ? await res.json() : []) as PublicVideo[] };
};
