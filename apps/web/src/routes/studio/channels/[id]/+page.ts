import { apiFetch } from '$lib/api';
import { error, redirect } from '@sveltejs/kit';
import type { PublicChannel } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await apiFetch('/api/v1/channels/mine', undefined, fetch);
  if (res.status === 401) redirect(302, '/login');
  const channels = (res.ok ? await res.json() : []) as PublicChannel[];
  let channel = channels.find((c: { id: string }) => c.id === params.id);
  // Nicht unter den eigenen Kanälen? Admins/Bearbeiter laden ihn per ID
  // (assertChannelEditor lässt Admins durch → fremde Kanäle bearbeitbar).
  if (!channel) {
    const byId = await apiFetch(`/api/v1/channels/by-id/${params.id}`, undefined, fetch);
    if (byId.ok) channel = (await byId.json()) as PublicChannel;
  }
  if (!channel) error(404, 'Kanal nicht gefunden');
  return { channel };
};
