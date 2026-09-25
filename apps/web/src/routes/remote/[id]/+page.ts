import { apiFetch } from '$lib/api';
import { error, redirect } from '@sveltejs/kit';
import type { RemoteVideo } from '$lib/subscriptions';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  // „Weitere Videos" gleich mitladen — die rechte Spalte steht wie auf der
  // Watch-Seite schon im ersten Bild (SSR), statt nachzuladen und zu springen.
  const [res, relatedRes] = await Promise.all([
    apiFetch(`/api/v1/subscriptions/remote-videos/${params.id}`, undefined, fetch),
    apiFetch(`/api/v1/subscriptions/remote-videos/${params.id}/related`, undefined, fetch),
  ]);
  if (res.status === 401) redirect(302, '/login');
  if (res.status === 404) error(404, 'Dieses föderierte Video ist hier nicht (mehr) bekannt.');
  if (!res.ok) error(res.status, 'Video konnte gerade nicht geladen werden — bitte neu laden.');
  const video = (await res.json()) as RemoteVideo;
  // Föderierte Shorts nutzen die normale Shorts-Swipe-Ansicht (exakt wie lokale)
  if (video.isShort && video.hlsUrl) redirect(302, `/shorts/${video.id}`);
  let related: PublicVideo[] = [];
  if (relatedRes.ok) {
    try {
      related = ((await relatedRes.json()) as { items: PublicVideo[] }).items;
    } catch {
      related = [];
    }
  }
  return { video, related };
};
