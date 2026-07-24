import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { PublicChannel, PublicLiveStream, PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export type ChannelSort = 'newest' | 'popular' | 'oldest';

export const load: PageLoad = async ({ fetch, params, url }) => {
  const rawSort = url.searchParams.get('sort');
  const sort: ChannelSort = rawSort === 'popular' || rawSort === 'oldest' ? rawSort : 'newest';

  const [channelRes, videosRes, popularRes, liveRes] = await Promise.all([
    apiFetch(`/api/v1/channels/${params.handle}`, undefined, fetch),
    apiFetch(
      `/api/v1/channels/${params.handle}/videos${sort === 'newest' ? '' : `?sort=${sort}`}`,
      undefined,
      fetch,
    ),
    // Übersicht-Reiter: „Beliebteste" braucht eine eigene Abfrage, weil die
    // Hauptliste der gewählten Sortierung folgt.
    apiFetch(`/api/v1/channels/${params.handle}/videos?sort=popular&limit=12`, undefined, fetch),
    apiFetch(`/api/v1/live/${params.handle}`, undefined, fetch),
  ]);
  if (!channelRes.ok) error(channelRes.status, 'Kanal nicht gefunden');
  // Vollen Stream (inkl. Wiedergabe-URLs) nur behalten, wenn wirklich live
  let liveStream: PublicLiveStream | null = null;
  if (liveRes.ok) {
    const s = (await liveRes.json()) as PublicLiveStream;
    if (s.status === 'live') liveStream = s;
  }
  // nextCursor MUSS erhalten bleiben — sonst zeigt die Kanalseite für immer nur
  // die erste Seite (24 Videos), egal wie weit man scrollt.
  const videosBody = (
    videosRes.ok ? await videosRes.json() : { items: [], nextCursor: null }
  ) as {
    items: PublicVideo[];
    nextCursor: number | null;
  };
  return {
    channel: (await channelRes.json()) as PublicChannel,
    videos: videosBody.items,
    nextCursor: videosBody.nextCursor ?? null,
    popular: (popularRes.ok ? (await popularRes.json()).items : []) as PublicVideo[],
    sort,
    isLive: liveStream !== null,
    liveStream,
  };
};
