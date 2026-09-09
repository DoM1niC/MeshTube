import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { PublicLiveStream } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, url }) => {
  const res = await apiFetch(`/api/v1/live/${params.handle}`, undefined, fetch);
  if (res.status === 404) error(404, 'Für diesen Kanal gibt es keinen Livestream.');
  if (!res.ok) error(res.status, 'Der Livestream konnte gerade nicht geladen werden.');
  return {
    stream: (await res.json()) as PublicLiveStream,
    // Absolute Basis-URL für die Link-Vorschau (og:-Tags brauchen absolute URLs)
    origin: url.origin,
  };
};
