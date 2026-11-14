import { apiFetch } from '#lib/api.ts';
import type { PublicLiveStream } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, depends }) => {
  // Der 8-s-Takt der Seite lädt gezielt nur diese Liste neu
  depends('app:admin-live');
  const res = await apiFetch('/api/v1/admin/live', undefined, fetch);
  return { streams: (res.ok ? await res.json() : []) as PublicLiveStream[] };
};
