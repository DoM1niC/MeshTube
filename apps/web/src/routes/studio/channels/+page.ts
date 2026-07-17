import { redirect } from '@sveltejs/kit';
import type { PublicChannel } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const res = await fetch('/api/v1/channels/mine');
  if (res.status === 401) redirect(302, '/login');
  return { channels: (res.ok ? await res.json() : []) as PublicChannel[] };
};
