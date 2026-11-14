import { loginPath } from '#lib/loginLink.ts';
import { apiFetch } from '#lib/api.ts';
import { loadPlayList, readPlayContext, withPlayContext } from '#lib/playContext.ts';
import { error, redirect } from '@sveltejs/kit';
import type { RemoteVideo } from '#lib/subscriptions.ts';
import type { PublicVideo } from '@meshtube/shared';
import { t } from '#lib/i18n/index.svelte.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  // „Weitere Videos" gleich mitladen — die rechte Spalte steht wie auf der
  // Watch-Seite schon im ersten Bild (SSR), statt nachzuladen und zu springen.
  // Ebenso die Liste, aus der abgespielt wird (Playlist/Tag/Suche).
  const playContext = readPlayContext(url.searchParams);
  const [res, relatedRes, playList] = await Promise.all([
    apiFetch(`/api/v1/subscriptions/remote-videos/${params.id}`, undefined, fetch),
    apiFetch(`/api/v1/subscriptions/remote-videos/${params.id}/related`, undefined, fetch),
    playContext ? loadPlayList(playContext, { fetch, around: params.id }) : Promise.resolve(null),
  ]);
  if (res.status === 401) redirect(302, loginPath(url));
  if (!res.ok) {
    // Erst übersetzen, wenn das Wörterbuch sicher da ist (Root-Layout)
    await parent();
    if (res.status === 404) error(404, t('error.remoteVideoGone'));
    error(res.status, t('error.videoLoadFailed'));
  }
  const video = (await res.json()) as RemoteVideo;
  // Föderierte Shorts nutzen die normale Shorts-Swipe-Ansicht (exakt wie lokale)
  // — die Liste, aus der sie kommen, geht mit (sonst liefe dort der Zufallsfeed)
  if (video.isShort && video.hlsUrl) {
    redirect(302, withPlayContext(`/shorts/${video.id}`, playContext));
  }
  let related: PublicVideo[] = [];
  if (relatedRes.ok) {
    try {
      related = ((await relatedRes.json()) as { items: PublicVideo[] }).items;
    } catch {
      related = [];
    }
  }
  return { video, related, playList };
};
