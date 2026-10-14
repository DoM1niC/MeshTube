import { apiFetch } from '#lib/api.ts';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

type TagPage = { items: PublicVideo[]; nextCursor: number | null };

export const load: PageLoad = async ({ fetch, params, url }) => {
  // Videos und Shorts getrennt: Die Videos laufen als Raster mit Infinite
  // Scroll, die Shorts als Reihe — und beide öffnen ihre Liste der Reihe nach
  // (Watch-Seite bzw. Swipe-Feed mit ?tag=, siehe #lib/playContext).
  const tagPath = `/api/v1/tags/${encodeURIComponent(params.name)}/videos`;
  const [videosRes, shortsRes] = await Promise.all([
    apiFetch(`${tagPath}?type=video`, undefined, fetch),
    apiFetch(`${tagPath}?type=short&limit=24`, undefined, fetch),
  ]);
  const empty: TagPage = { items: [], nextCursor: null };
  const videos = videosRes.ok ? ((await videosRes.json()) as TagPage) : empty;
  const shorts = shortsRes.ok ? ((await shortsRes.json()) as TagPage) : empty;
  return {
    name: params.name,
    videos: videos.items,
    nextCursor: videos.nextCursor ?? null,
    shorts: shorts.items,
    // Absolute Basis-URL für die Link-Vorschau (og:-Tags brauchen absolute URLs)
    origin: url.origin,
  };
};
