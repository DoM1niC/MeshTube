import { apiFetch } from '#lib/api.ts';
import { error } from '@sveltejs/kit';
import type { PublicChannel, PublicLiveStream, PublicVideo } from '@meshtube/shared';
import { t } from '#lib/i18n/index.svelte.ts';
import type { PageLoad } from './$types';

export type ChannelSort = 'newest' | 'popular' | 'oldest';

export interface VideoPage {
  items: PublicVideo[];
  nextCursor: number | null;
}

async function readPage(res: Response | null): Promise<VideoPage> {
  if (!res?.ok) return { items: [], nextCursor: null };
  const body = (await res.json()) as VideoPage;
  return { items: body.items ?? [], nextCursor: body.nextCursor ?? null };
}

export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const rawSort = url.searchParams.get('sort');
  const sort: ChannelSort = rawSort === 'popular' || rawSort === 'oldest' ? rawSort : 'newest';
  const base = `/api/v1/channels/${params.handle}/videos`;

  const [channelRes, videosRes, shortsRes, popularRes, latestRes, liveRes] = await Promise.all([
    apiFetch(`/api/v1/channels/${params.handle}`, undefined, fetch),
    // Getrennte Listen je Reiter (type=video|short). Eine gemischte Liste würde
    // beim Nachladen Seiten liefern, die zum aktiven Reiter nichts beitragen —
    // der Sentinel bewegt sich dann nicht und der Infinite Scroll bleibt stehen.
    apiFetch(`${base}?type=video${sort !== 'newest' ? `&sort=${sort}` : ''}`, undefined, fetch),
    // Die Sortierung gilt für BEIDE Reiter: Der Shorts-Reiter hat dieselben
    // Chips, und der Swipe-Feed übernimmt die Reihenfolge dieser Liste, wenn man
    // von hier aus einen Short öffnet.
    apiFetch(`${base}?type=short${sort !== 'newest' ? `&sort=${sort}` : ''}`, undefined, fetch),
    apiFetch(`${base}?type=video&sort=popular&limit=12`, undefined, fetch),
    // Übersicht zeigt „Neueste" — unabhängig davon, wie der Videos-Reiter sortiert
    // ist. Bei sort=newest ist die Hauptliste bereits die richtige, kein Extra-Call.
    sort === 'newest' ? null : apiFetch(`${base}?type=video&limit=8`, undefined, fetch),
    apiFetch(`/api/v1/live/${params.handle}`, undefined, fetch),
  ]);
  if (!channelRes.ok) {
    // Erst übersetzen, wenn das Wörterbuch sicher da ist (Root-Layout)
    await parent();
    error(channelRes.status, t('error.channelNotFound'));
  }

  // Vollen Stream (inkl. Wiedergabe-URLs) nur behalten, wenn wirklich live
  let liveStream: PublicLiveStream | null = null;
  if (liveRes.ok) {
    const s = (await liveRes.json()) as PublicLiveStream;
    if (s.status === 'live') liveStream = s;
  }

  const videos = await readPage(videosRes);
  const shorts = await readPage(shortsRes);
  const popular = await readPage(popularRes);
  const latest = latestRes ? await readPage(latestRes) : null;

  return {
    channel: (await channelRes.json()) as PublicChannel,
    videos,
    shorts,
    popular: popular.items,
    latest: (latest ? latest.items : videos.items).slice(0, 8),
    sort,
    isLive: liveStream !== null,
    liveStream,
    // Absolute Basis-URL für die Link-Vorschau (og:-Tags brauchen absolute URLs)
    origin: url.origin,
  };
};
