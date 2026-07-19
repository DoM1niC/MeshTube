import { apiFetch } from '$lib/api';
import { error, redirect } from '@sveltejs/kit';
import type { RemoteVideo } from '$lib/subscriptions';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await apiFetch(`/api/v1/subscriptions/remote-videos/${params.id}`, undefined, fetch);
  if (res.status === 401) redirect(302, '/login');
  if (res.status === 404) error(404, 'Dieses föderierte Video ist hier nicht (mehr) bekannt.');
  if (!res.ok) error(res.status, 'Video konnte gerade nicht geladen werden — bitte neu laden.');
  const video = (await res.json()) as RemoteVideo;
  // Föderierte Shorts nutzen die normale Shorts-Swipe-Ansicht (exakt wie lokale)
  if (video.isShort && video.hlsUrl) redirect(302, `/shorts/${video.id}`);
  return { video };
};
