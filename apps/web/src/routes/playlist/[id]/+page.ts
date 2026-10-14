import { apiFetch } from '#lib/api.ts';
import { error } from '@sveltejs/kit';
import type { PlaylistEntry, PublicPlaylist } from '#lib/playlists.ts';
import { t } from '#lib/i18n/index.svelte.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const res = await apiFetch(`/api/v1/playlists/${params.id}`, undefined, fetch);
  if (!res.ok) {
    // Erst übersetzen, wenn das Wörterbuch sicher da ist (Root-Layout)
    await parent();
    if (res.status === 404) error(404, t('error.playlistGone'));
    error(res.status, t('error.playlistLoadFailed'));
  }
  const body = (await res.json()) as { playlist: PublicPlaylist; items: PlaylistEntry[] };
  return {
    playlist: body.playlist,
    items: body.items,
    // Absolute Basis-URL für die Link-Vorschau (og:-Tags brauchen absolute URLs)
    origin: url.origin,
  };
};
