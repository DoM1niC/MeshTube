import { error } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const [videoRes, relatedRes] = await Promise.all([
    fetch(`/api/v1/videos/${params.id}`),
    fetch(`/api/v1/videos/${params.id}/related`),
  ]);
  if (!videoRes.ok) error(videoRes.status, 'Video nicht gefunden');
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
