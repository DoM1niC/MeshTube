import { apiFetch } from '#lib/api.ts';
import type { PlaylistEntry } from '#lib/playlists.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, items: [] as PlaylistEntry[] };
  const res = await apiFetch('/api/v1/playlists/watch-later', undefined, fetch);
  const items = res.ok ? ((await res.json()) as { items: PlaylistEntry[] }).items : [];
  return { loggedIn: true, items };
};
