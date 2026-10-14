import { apiFetch } from '#lib/api.ts';
import type { PublicLiveStream } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, url }) => {
  const res = await apiFetch('/api/v1/live/feed', undefined, fetch);
  const body = res.ok ? await res.json() : { items: [] };
  return {
    streams: body.items as PublicLiveStream[],
    // Absolute Basis-URL für die Link-Vorschau (og:-Tags brauchen absolute URLs)
    origin: url.origin,
  };
};
