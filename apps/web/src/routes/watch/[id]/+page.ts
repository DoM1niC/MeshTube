import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const [videoRes, relatedRes] = await Promise.all([
    apiFetch(`/api/v1/videos/${params.id}`, undefined, fetch),
    apiFetch(`/api/v1/videos/${params.id}/related`, undefined, fetch),
  ]);
  if (videoRes.status === 404) error(404, 'Dieses Video existiert nicht (mehr) oder ist privat.');
  if (!videoRes.ok)
    error(videoRes.status, 'Video konnte gerade nicht geladen werden — bitte neu laden.');
  let related: PublicVideo[] = [];
  if (relatedRes.ok) {
    try {
      related = ((await relatedRes.json()) as { items: PublicVideo[] }).items;
    } catch {
      related = [];
    }
  }
  return { video: (await videoRes.json()) as PublicVideo, related };
};
