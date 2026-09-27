import { apiFetch } from '$lib/api';
import { browser } from '$app/environment';
import { loadShortsRun, readPlayContext, type PlayContext } from '$lib/playContext';
import { rememberShorts, seenShortsParam } from '$lib/shortsSeen';
import { error, redirect } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

/** Reihenfolge des Kanal-Laufs — dieselben Werte wie die Chips der Kanalseite. */
type ChannelSort = 'newest' | 'popular' | 'oldest';

export const load: PageLoad = async ({ fetch, url, params, parent }) => {
  const { user } = await parent();
  // browse=1: immersiver Swipe-Feed — die Instanz-Regel „sexuell/gewalttätig
  // von Discovery fernhalten" greift hier bewusst nicht (Warnschirm übernimmt).
  //
  // Einstieg über eine Kanalseite (?channel=<handle>&sort=<…>): Der Server
  // spielt ALLE Shorts dieses Kanals in der Reihenfolge der Kanalseite durch —
  // beginnend hinter dem angetippten Short (`channelAnchor`) und am Listenende
  // umlaufend — und empfiehlt erst danach normal weiter.
  const channel = url.searchParams.get('channel');
  const rawSort = url.searchParams.get('sort');
  const channelSort: ChannelSort =
    rawSort === 'popular' || rawSort === 'oldest' ? rawSort : 'newest';
  // Deep-Link: /shorts/<videoId> beginnt bei genau diesem Short.
  // ?start=<id> bleibt als alter Query-Deeplink unterstützt (Abwärtskompatibilität).
  const startId = params.id ?? url.searchParams.get('start');
  // Deep-Link aus einer Kommentar-Benachrichtigung: diesen Kommentar auf dem
  // Einstiegs-Short aufklappen + hervorheben (?comment=<id>).
  const commentId = url.searchParams.get('comment');

  // Einstieg aus einer Liste (Playlist/Tag/Suche, ?list=/?tag=/?search=): erst
  // ALLE Shorts dieser Liste, in ihrer Reihenfolge — ab dem angetippten, am
  // Ende umlaufend (wie der Kanal-Lauf). Der normale Feed kommt erst dahinter:
  // `nextCursor` ist dann nur der Merker „es geht weiter", die Seitenzählung
  // beginnt bei 0 — Seite 1 holt das Nachladen, wenn die Liste fast durch ist.
  // So liefert der Server nichts aus (feed_impressions), bevor es dran ist.
  const playContext: PlayContext | null = channel ? null : readPlayContext(url.searchParams);
  if (playContext && startId) {
    const shorts = await loadShortsRun(playContext, { fetch });
    const at = shorts ? shorts.findIndex((v) => v.id === startId) : -1;
    if (shorts && at >= 0) {
      const run = [...shorts.slice(at), ...shorts.slice(0, at)];
      const startVideo = run[0];
      return {
        items: run,
        nextCursor: 1 as number | null,
        session: null as string | null,
        feedPageStart: 0,
        runLength: run.length,
        playContext,
        channel: null as string | null,
        channelSort,
        channelCursor: null as number | null,
        startId,
        commentId,
        loggedIn: user !== null,
        startVideo,
        ogImage: startVideo.thumbnailUrl ? new URL(startVideo.thumbnailUrl, url.origin).href : null,
        origin: url.origin,
      };
    }
    // Short steht nicht (mehr) in der Liste: normaler Einstieg, ohne Lauf
  }

  // Gäste haben kein serverseitiges Gedächtnis — ihre zuletzt gesehenen Shorts
  // liegen im localStorage und werden mitgeschickt (nur im Browser verfügbar).
  const exclude = browser && !user ? seenShortsParam() : '';
  const feedUrl =
    '/api/v1/videos/feed?type=short&limit=24&browse=1' +
    (channel
      ? `&channel=${encodeURIComponent(channel)}&channelSort=${channelSort}` +
        (startId ? `&channelAnchor=${encodeURIComponent(startId)}` : '')
      : '') +
    (exclude ? `&exclude=${encodeURIComponent(exclude)}` : '');
  const res = await apiFetch(feedUrl, undefined, fetch);
  let items: PublicVideo[] = [];
  let nextCursor: number | null = null;
  // Feed-Sitzung: klammert alle Seiten EINES Durchwischens. Der Server schließt
  // damit beim Nachladen alles aus, was er in dieser Sitzung schon geliefert hat
  // — deshalb kann keine Seite Duplikate der vorigen enthalten.
  let session: string | null = null;
  // Position im Kanal-Lauf; null = kein Kanal-Einstieg bzw. Kanal schon durch.
  let channelCursor: number | null = null;
  if (res.ok) {
    const body = (await res.json()) as {
      items: PublicVideo[];
      nextCursor: number | null;
      session?: string;
      channelCursor?: number | null;
    };
    items = body.items;
    nextCursor = body.nextCursor;
    session = body.session ?? null;
    channelCursor = body.channelCursor ?? null;
    if (browser && !user) rememberShorts(items.map((v) => v.id));
  }

  if (startId && !items.some((v) => v.id === startId)) {
    // Ein Deep-Link zeigt auf EINEN bestimmten Short. Lässt der sich nicht
    // öffnen, wird der Feed nicht stillschweigend weitergespielt — sonst sieht
    // der Empfänger irgendein fremdes Video und hält den Link für funktionierend.
    const single = await apiFetch(`/api/v1/videos/${startId}`, undefined, fetch);
    if (single.ok) {
      const video = (await single.json()) as PublicVideo;
      // Normales Video hinter einem /shorts-Link (z. B. umgewidmet): dorthin, wo es hingehört.
      if (!video.isShort) redirect(307, `/watch/${startId}`);
      // Noch nicht fertig (das sieht nur der Inhaber): kommt trotzdem als erste
      // Karte in den Feed — sie zeigt den Fortschritt live und spielt los,
      // sobald der Short fertig ist.
      items = [video, ...items];
    } else {
      // Föderierter Short (RemoteShortCard-Link): als Start-Item einreihen —
      // exakt dieselbe Swipe-Ansicht wie bei lokalen Shorts.
      const remote = await apiFetch(
        `/api/v1/subscriptions/remote-videos/${startId}`,
        undefined,
        fetch,
      );
      const remoteVideo = remote.ok
        ? ((await remote.json()) as import('$lib/subscriptions').RemoteVideo)
        : null;
      if (remoteVideo?.isShort && remoteVideo.hlsUrl) {
        const { remoteVideoToShortItem } = await import('$lib/subscriptions');
        items = [remoteVideoToShortItem(remoteVideo), ...items];
      } else {
        error(404, {
          code: 'no-access',
          message: 'Dieser Short ist privat, wurde entfernt — oder du brauchst eine Freigabe.',
        });
      }
    }
  }

  // Für URL-Vorschau (OG/Twitter-Cards): Metadaten des geteilten Shorts. Bild als
  // absolute URL (Crawler folgen relativen og:image-Pfaden nicht zuverlässig).
  const startVideo = startId ? (items.find((v) => v.id === startId) ?? null) : null;
  const ogImage = startVideo?.thumbnailUrl
    ? new URL(startVideo.thumbnailUrl, url.origin).href
    : null;

  return {
    items,
    nextCursor,
    session,
    feedPageStart: 1,
    runLength: 0,
    playContext: null as PlayContext | null,
    channel,
    channelSort,
    channelCursor,
    startId,
    commentId,
    loggedIn: user !== null,
    startVideo,
    ogImage,
    // Für die absoluten URLs in og:video / og:url / oEmbed-Discovery — wie in
    // der watch-Route. Relative Angaben wertet keine Gegenstelle zuverlässig aus.
    origin: url.origin,
  };
};
