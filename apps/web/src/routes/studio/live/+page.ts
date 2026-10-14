import { apiFetch } from '#lib/api.ts';
import type { PublicChannel } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/channels/mine', undefined, fetch);
  return { channels: (res.ok ? await res.json() : []) as PublicChannel[] };
};
