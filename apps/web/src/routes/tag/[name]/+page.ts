import { apiFetch } from '$lib/api';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const res = await apiFetch(
    `/api/v1/tags/${encodeURIComponent(params.name)}/videos`,
    undefined,
    fetch,
  );
  const page = res.ok
    ? ((await res.json()) as { items: PublicVideo[]; nextCursor: number | null })
    : { items: [], nextCursor: null };
  return {
    name: params.name,
    videos: page.items,
    nextCursor: page.nextCursor ?? null,
  };
};
