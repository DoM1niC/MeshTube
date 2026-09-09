import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { PlaylistEntry, PublicPlaylist } from '$lib/playlists';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, url }) => {
  const res = await apiFetch(`/api/v1/playlists/${params.id}`, undefined, fetch);
  if (res.status === 404) error(404, 'Diese Playlist existiert nicht (mehr) oder ist privat.');
  if (!res.ok) error(res.status, 'Playlist konnte gerade nicht geladen werden — bitte neu laden.');
  const body = (await res.json()) as { playlist: PublicPlaylist; items: PlaylistEntry[] };
  return {
    playlist: body.playlist,
    items: body.items,
    // Absolute Basis-URL für die Link-Vorschau (og:-Tags brauchen absolute URLs)
    origin: url.origin,
  };
};
