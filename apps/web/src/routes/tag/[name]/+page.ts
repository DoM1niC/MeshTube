import { apiFetch } from '$lib/api';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, url }) => {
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
    // Absolute Basis-URL für die Link-Vorschau (og:-Tags brauchen absolute URLs)
    origin: url.origin,
  };
};
