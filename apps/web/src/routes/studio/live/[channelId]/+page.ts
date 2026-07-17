import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { StudioLiveStream } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await apiFetch(`/api/v1/live/studio/${params.channelId}`, undefined, fetch);
  if (res.status === 401 || res.status === 403) error(403, 'Kein Zugriff auf diesen Kanal.');
  if (res.status === 404) error(404, 'Kanal nicht gefunden.');
  if (!res.ok) error(res.status, 'Die Live-Einstellungen konnten nicht geladen werden.');
  return {
    channelId: params.channelId,
    stream: (await res.json()) as StudioLiveStream,
  };
};
