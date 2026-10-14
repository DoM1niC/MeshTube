import { apiFetch } from '#lib/api.ts';
import type { PageLoad } from './$types';

export interface AdminEmote {
  id: string;
  code: string;
  url: string;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/emotes', undefined, fetch);
  return { emotes: (res.ok ? await res.json() : []) as AdminEmote[] };
};
