import { apiFetch } from '#lib/api.ts';
import type { PublicPlaylist } from '#lib/playlists.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, playlists: [] as PublicPlaylist[] };
  const res = await apiFetch('/api/v1/playlists/mine', undefined, fetch);
  const playlists = res.ok ? ((await res.json()) as PublicPlaylist[]) : [];
  return { loggedIn: true, playlists };
};
