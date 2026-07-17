import { error, redirect } from '@sveltejs/kit';
import type { PublicChannel } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await fetch('/api/v1/channels/mine');
  if (res.status === 401) redirect(302, '/login');
  const channels = (res.ok ? await res.json() : []) as PublicChannel[];
  const channel = channels.find((c: { id: string }) => c.id === params.id);
  if (!channel) error(404, 'Kanal nicht gefunden');
  return { channel };
};
