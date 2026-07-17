import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PublicPlaylist } from '$lib/playlists';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await apiFetch(`/api/v1/playlists/${params.id}`, undefined, fetch);
  if (res.status === 404) error(404, 'Diese Playlist existiert nicht (mehr) oder ist privat.');
  if (!res.ok) error(res.status, 'Playlist konnte gerade nicht geladen werden — bitte neu laden.');
  const body = (await res.json()) as { playlist: PublicPlaylist; items: PublicVideo[] };
  return { playlist: body.playlist, items: body.items };
};
