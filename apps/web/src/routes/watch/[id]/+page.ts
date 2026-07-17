import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, parent }) => {
  const { user } = await parent();
  const [videoRes, relatedRes, progressRes] = await Promise.all([
    apiFetch(`/api/v1/videos/${params.id}`, undefined, fetch),
    apiFetch(`/api/v1/videos/${params.id}/related`, undefined, fetch),
    // Fortschritt nur für eingeloggte Nutzer (sitzungsübergreifendes Fortsetzen)
    user
      ? apiFetch(`/api/v1/videos/${params.id}/progress`, undefined, fetch)
      : Promise.resolve(null),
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
  let resumeFrom: number | null = null;
  if (progressRes?.ok) {
    try {
      const p = (await progressRes.json()) as { position: number; completed: boolean };
      // Nur fortsetzen, wenn nennenswerter, unabgeschlossener Fortschritt vorliegt
      if (!p.completed && p.position > 10) resumeFrom = p.position;
    } catch {
      /* egal */
    }
  }
  return { video: (await videoRes.json()) as PublicVideo, related, resumeFrom, loggedIn: !!user };
};
