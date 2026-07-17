import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await fetch(`/api/v1/tags/${encodeURIComponent(params.name)}/videos`);
  const page = res.ok
    ? ((await res.json()) as { items: PublicVideo[]; nextCursor: number | null })
    : { items: [], nextCursor: null };
  return {
    name: params.name,
    videos: page.items,
    nextCursor: page.nextCursor ?? null,
  };
};
