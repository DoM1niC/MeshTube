<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { apiFetch, downloadUrl, resolveUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { parseChaptersFromDescription } from '#lib/chapters.ts';
  import { descriptionText } from '#lib/emoji.ts';
  import SensitiveGate from '#lib/components/SensitiveGate.svelte';
  import { needsConfirmation } from '#lib/sensitive.svelte.ts';
  import { shareLink } from '#lib/share.ts';
  import { dequeueNext, queue } from '#lib/queue.svelte.ts';
  import { recordWatch, watchNav, watchUrl } from '#lib/watchNav.svelte.ts';
  import type { PublicVideo } from '@meshtube/shared';
  import { untrack } from 'svelte';
  import { afterNavigate, goto, invalidate, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { castItemFromVideo } from '#lib/cast/common.ts';
  import { cast, castLoad, castShowing, setCastPageItem } from '#lib/cast/sender.svelte.ts';
  import CastButton from '#lib/components/CastButton.svelte';
  import CastRemote from '#lib/components/CastRemote.svelte';
  import AnimatedCount from '#lib/components/AnimatedCount.svelte';
  import CommentSection from '#lib/components/CommentSection.svelte';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import Player from '#lib/components/Player.svelte';
  import ReportDialog from '#lib/components/ReportDialog.svelte';
  import SaveToPlaylistDialog from '#lib/components/SaveToPlaylistDialog.svelte';
  import ShortPlayer from '#lib/components/ShortPlayer.svelte';
  import SubscribeButton from '#lib/components/SubscribeButton.svelte';
  import VideoProcessingState from '#lib/components/VideoProcessingState.svelte';
  import { formatExactDateTime, formatRelativeTime } from '#lib/format.ts';
  import ChatReplay from '#lib/components/ChatReplay.svelte';
  import PartyButton from '#lib/components/PartyButton.svelte';
  import PartyPanel from '#lib/components/PartyPanel.svelte';
  import { isPartyHost, isPartyVideo, party, partyPageNavigated } from '#lib/party/party.svelte.ts';
  import RelatedVideos from '#lib/components/RelatedVideos.svelte';
  import PlayListPanel from '#lib/components/PlayListPanel.svelte';
  import {
    extendPlayList,
    playContextQuery,
    playItemHref,
    stripPlayContext,
    type PlayList,
  } from '#lib/playContext.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { categoryName } from '#lib/categories.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { blockChannel } from '#lib/blocks.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { absoluteUrl, jsonLd, metaDescription, videoObject } from '#lib/meta.ts';

  let { data } = $props();

  // ── Auf dem Fernseher abspielen ──────────────────────────────────────
  // Ist ein Fernseher verbunden, läuft das Video DORT: Statt des Players zeigt
  // die Seite die Fernbedienung (CastRemote). Wer ein Video antippt, während
  // die Verbindung steht, startet es direkt am Fernseher (YouTube-Verhalten) —
  // beim Neuladen oder über „Zurück" nicht, dort entscheidet der Knopf.
  const castRef = $derived({ kind: 'video' as const, id: data.video.id });
  // Vorschaubilder beim Spulen (URL wie Poster/Quelle aufgelöst)
  const storyboard = $derived(
    data.video.storyboard
      ? { ...data.video.storyboard, url: resolveUrl(data.video.storyboard.url) }
      : null,
  );
  const playable = $derived(data.video.status === 'ready' && !!data.video.hlsUrl);
  const casting = $derived(cast.session !== null && playable);

  // Verbindet man sich über die Kopfleiste, wandert dieses Video mit
  $effect(() => {
    if (!playable) return;
    const ref = castRef;
    const list = castList;
    return setCastPageItem(ref, () => (data.video.isShort ? 0 : playerTime), list);
  });

  afterNavigate((nav) => {
    if (nav.type !== 'link' && nav.type !== 'goto') return;
    const session = cast.session;
    if (!session || !playable || castShowing(castRef)) return;
    // ?t= aus einem geteilten Link gilt auch für den Fernseher
    const tParam = Number(page.url.searchParams.get('t'));
    castLoad(castRef, Number.isFinite(tParam) && tParam > 0 ? tParam : undefined, castList);
  });

  /** „Auf diesem Gerät ansehen": ab der Position des Fernsehers weiter. */
  function playHere(position: number) {
    if (position >= 1 && !data.video.isShort) {
      const url = new URL(page.url.href);
      url.searchParams.set('t', String(Math.floor(position)));
      // Nur die Adresse — der Player liest ?t= beim Start selbst
      replaceState(url, page.state);
    }
  }

  // ── Gemeinsam ansehen (Watch Party) ─────────────────────────────────
  // Gehört diese Seite zur laufenden Party, übernimmt die Party den Player
  // (partyVideoId) und das Panel erscheint. Wer steuern darf und per Link ein
  // anderes normales Video öffnet, nimmt die Party dorthin mit — Zurück/Vor im
  // Browser nicht (das ist Stöbern), und ein neuer Tab tritt gar nicht erst bei.
  const partyHere = $derived(party.current !== null && isPartyVideo(data.video.id));
  const partyCapable = $derived(playable && !data.video.isShort);
  let viewportWidth = $state(0);
  const wide = $derived(viewportWidth >= 1024);

  afterNavigate((nav) => {
    partyPageNavigated(nav.type, 'video', data.video.id, partyCapable);
  });

  // Player-Instanz (für seek() aus klickbaren Zeitstempeln der Beschreibung)
  let player = $state<{
    seek: (seconds: number) => void;
    leaveFullscreen: () => void;
    isPlaying: () => boolean;
  }>();
  let descriptionExpanded = $state(false);
  let theater = $state(false);
  let saveOpen = $state(false);
  let reportOpen = $state(false);
  let moreOpen = $state(false);
  // Zurück-Geste schließt das „Mehr"-Menü, statt zu navigieren
  $effect(() => {
    if (moreOpen) return registerDismiss(() => (moreOpen = false));
  });
  // Aktuelle Wiedergabezeit (vom Player) — für „Anfangen bei" im Teilen-Popup
  let playerTime = $state(0);
  // Bei Videowechsel zurücksetzen: der Player mountet per {#key} neu, aber die
  // gebundene playerTime würde sonst die Position des vorherigen Videos behalten
  // (currentTime ist bindable → Eltern-Wert gewinnt über den 0-Default).
  $effect(() => {
    const id = data.video.id;
    if (id) playerTime = 0;
  });

  // Markdown-Rohtext taugt nicht als Vorschautext — metaDescription() macht
  // eine Zeile ohne ##/**/[…](…) daraus.
  const ogDescription = $derived(metaDescription(data.video.description, data.video.title));
  // Link-Previews (Slack/Discord/X) brauchen ABSOLUTE URLs — thumbnailUrl ist bei
  // leerem MEDIA_BASE_URL ein relativer /media-Pfad, deshalb mit origin präfixen.
  const ogImage = $derived(absoluteUrl(data.origin, data.video.thumbnailUrl));
  const embedUrl = $derived(`${data.origin}/embed/${data.video.id}`);
  const canEmbed = $derived(data.video.status === 'ready' && !!data.video.hlsUrl);
  // Suchmaschinen: VideoObject (nur öffentliche — alles andere bekommt noindex)
  const videoLd = $derived(
    jsonLd(
      videoObject({
        origin: data.origin,
        path: `/watch/${data.video.id}`,
        title: data.video.title,
        description: ogDescription,
        thumbnailUrl: data.video.thumbnailUrl,
        publishedAt: data.video.publishedAt,
        durationSeconds: data.video.durationSeconds,
        views: data.video.views,
        embedUrl: canEmbed ? embedUrl : null,
        channel: data.video.channel,
      }),
    ),
  );
  // Player-Maße für Rich-Previews: Shorts hochkant (9:16). Mit festen
  // 16:9-Werten quetschen Mastodon & Co. ein Hochformat-Video in eine breite
  // Karte — übrig bleibt ein winziger Streifen in der Mitte.
  const playerSize = $derived(
    data.video.isShort ? { width: 405, height: 720 } : { width: 640, height: 360 },
  );
  // Vorschaubilder erzeugt der Runner hochkant für Shorts, sonst 16:9
  const thumbSize = $derived(
    data.video.isShort ? { width: 720, height: 1280 } : { width: 1280, height: 720 },
  );

  // Kapitel aus Timecode-Zeilen der Beschreibung (YouTube-Konvention) —
  // Marker + Kapitelname im Seek-Tooltip des Players
  const chapters = $derived(
    parseChaptersFromDescription(data.video.description, data.video.durationSeconds),
  );

  // Sensibler Inhalt: Warnschirm vor der Wiedergabe (pro Video bestätigen)
  let sensitiveConfirmed = $state(false);
  const sensitiveGate = $derived(
    !sensitiveConfirmed && needsConfirmation(data.video.sensitiveType),
  );
  $effect(() => {
    void data.video.id;
    sensitiveConfirmed = false;
  });

  // Rechte Spalte: verwandte Videos mit Filter-Chips (YouTube-Stil).
  // „Angesehen" (Watch-History) nur eingeloggt. Der Server kann zusätzlich
  // filter=tag&tag=<name> (Themen-Chips) — bewusst nicht in der Leiste.
  type RelatedChip = { key: string; label: string; query: string };
  const relatedFilters = $derived<RelatedChip[]>([
    { key: 'alle', label: t('watch.filterAll'), query: 'filter=alle' },
    {
      key: 'kanal',
      label: t('watch.filterFromChannel', { name: data.video.channel.name }),
      query: 'filter=kanal',
    },
    { key: 'aehnlich', label: t('watch.filterSimilar'), query: 'filter=aehnlich' },
    { key: 'empfehlungen', label: t('watch.filterRecommendations'), query: 'filter=empfehlungen' },
    ...(data.loggedIn
      ? [{ key: 'angesehen', label: t('watch.filterWatched'), query: 'filter=angesehen' }]
      : []),
    { key: 'neu', label: t('watch.filterRecentlyUploaded'), query: 'filter=neu' },
  ]);
  // Neue Seitendaten (Videowechsel, Neuladen) → auf „Alle" + die frisch
  // geladene Liste zurück; Filter-Chips überschreiben beides bis dahin
  let relatedFilter = $derived.by(() => {
    void data.related;
    return 'alle';
  });
  let relatedItems = $derived<PublicVideo[]>(data.related);
  let loadingRelated = $state(false);

  async function setRelatedFilter(chip: RelatedChip) {
    if (chip.key === relatedFilter || loadingRelated) return;
    relatedFilter = chip.key;
    loadingRelated = true;
    const vid = data.video.id;
    try {
      const res = await apiFetch(`/api/v1/videos/${vid}/related?${chip.query}`);
      // Bei zwischenzeitlichem Videowechsel die veraltete Antwort verwerfen
      if (res.ok && data.video.id === vid) {
        relatedItems = ((await res.json()) as { items: PublicVideo[] }).items;
      }
    } catch {
      /* Netzfehler: Liste bleibt, die Chips müssen aber wieder klickbar werden */
    } finally {
      loadingRelated = false;
    }
  }

  const relatedVideos = $derived(relatedItems.filter((v) => !v.isShort));

  // „Nächstes" arbeitet die Videos DESSELBEN Kanals der Reihe nach ab (wie im
  // Kanal-Grid, newest first) — NICHT die symmetrischen Related-Empfehlungen,
  // die sonst zwischen zwei Videos hin- und herspringen. (Related bleibt nur für
  // die Empfehlungsliste rechts.)
  //
  // Der Server sucht den Nachfolger direkt in der Kanalliste. Vorher lud die
  // Seite nur deren ERSTE Seite und suchte darin: Bei einem Kanal mit 200 Videos
  // war ab Video 25 Schluss — das laufende Video stand nicht in der Liste, und
  // der Abspann sprang mitten im Kanal in die globalen Empfehlungen.
  let nextInChannel = $state<PublicVideo | null>(null);
  $effect(() => {
    const handle = data.video.channel.handle;
    const type = data.video.isShort ? 'short' : 'video';
    const after = data.video.id;
    let cancelled = false;
    nextInChannel = null;
    void apiFetch(
      `/api/v1/channels/${encodeURIComponent(handle)}/videos/next` +
        `?type=${type}&sort=newest&after=${encodeURIComponent(after)}`,
    )
      .then((res) => (res.ok ? (res.json() as Promise<{ item: PublicVideo | null }>) : null))
      .then((body) => {
        if (!cancelled) nextInChannel = body?.item ?? null;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  // Ist der Kanal durchgespielt, geht es mit den Empfehlungen weiter — sonst
  // bliebe die Wiedergabe beim letzten Video des Kanals einfach stehen. Shorts
  // bleiben außen vor (die laufen im Swipe-Feed, nicht auf der Watch-Seite).
  // Nur lokale: das Weiterspielen läuft über /watch (föderierte Einträge aus
  // gemischten Empfehlungen lägen unter /remote).
  const nextRecommended = $derived(
    relatedVideos.find((v) => v.id !== data.video.id && v.status === 'ready' && !v.remote) ?? null,
  );

  // ── Aus einer Liste gestartet (Playlist / Tag / Suche) ──────────────
  // Dann gilt die Reihenfolge der LISTE: „Weiter", „Zurück" und Autoplay gehen
  // zum Nachbarn in der Liste — vor Warteschlange, Kanal und Empfehlungen. Erst
  // nach dem letzten Eintrag geht es wie gewohnt weiter. Aktiv nur, solange das
  // laufende Video in der Liste steht; ✕ im Panel verlässt sie.
  let listLeft = $state(false);
  // Tag-Listen kommen seitenweise — nachgeladene Seiten ersetzen die aus dem Load
  let listExtended = $state<PlayList | null>(null);
  let listLoading = $state(false);
  const playList = $derived(listLeft ? null : (listExtended ?? data.playList));
  const listIndex = $derived(playList?.items.findIndex((v) => v.id === data.video.id) ?? -1);
  const listNext = $derived(
    playList && listIndex >= 0 ? (playList.items[listIndex + 1] ?? null) : null,
  );
  const listPrev = $derived(playList && listIndex > 0 ? playList.items[listIndex - 1] : null);
  // Zum Fernseher reist die Liste mit (solange das Video darin steht) — dort
  // geht es dann ebenfalls der Reihe nach weiter
  const castList = $derived(playList && listIndex >= 0 ? playContextQuery(playList.ctx) : null);

  async function loadMoreList() {
    const list = playList;
    if (!list || list.more === null || listLoading) return;
    listLoading = true;
    try {
      listExtended = await extendPlayList(list);
    } catch {
      /* Netzfehler: Liste bleibt, der Knopf im Panel versucht es erneut */
    } finally {
      listLoading = false;
    }
  }
  // Letzter geladener Eintrag einer Tag-Liste läuft: nächste Seite holen,
  // damit „Weiter" nicht fälschlich am Listenende steht. Jede Seite nur EINMAL
  // von selbst — scheitert der Abruf, bliebe es sonst eine Schleife (der Knopf
  // im Panel versucht es auf Wunsch erneut). untrack: hängt nicht am Ladezustand.
  let listAutoTried: number | null = null;
  $effect(() => {
    const list = playList;
    if (!list || listIndex < 0 || listNext !== null || list.more === null) return;
    if (list.more === listAutoTried) return;
    listAutoTried = list.more;
    untrack(() => void loadMoreList());
  });

  function leaveList() {
    listLeft = true;
    const url = new URL(page.url.href);
    stripPlayContext(url);
    replaceState(url, page.state);
  }

  // Wer gerade im Kommentarbereich beschäftigt ist, wird vom Autoplay nicht
  // mitten im Satz auf das nächste Video geworfen. „Beschäftigt" heißt: der
  // Fokus steht im Bereich, ein Entwurf ist unabgeschickt, oder es gab dort
  // eben noch einen Klick (Safari fokussiert Buttons beim Klick nicht, deshalb
  // reicht der Fokus allein nicht). Der ⏭-Button bleibt unberührt — das ist
  // eine bewusste Handlung.
  let commentsEl = $state<HTMLDivElement>();
  let lastCommentPointerAt = 0;
  const COMMENT_BUSY_MS = 15_000;

  function commentsBusy(): boolean {
    const root = commentsEl;
    if (!root) return false;
    if (Date.now() - lastCommentPointerAt < COMMENT_BUSY_MS) return true;
    const active = document.activeElement;
    if (active instanceof HTMLElement && root.contains(active)) return true;
    return [...root.querySelectorAll('textarea')].some((el) => el.value.trim().length > 0);
  }

  // Autoplay nach Videoende / ⏭: erst die Wiedergabe-Warteschlange, dann das
  // nächste Video des Kanals, danach die Empfehlungen (der Player prüft für
  // Autoplay die Einstellung).
  function playNext(opts: { auto?: boolean } = {}) {
    if (opts.auto && commentsBusy()) return;
    // Watch Party: Jeder hätte ein anderes „Nächstes" (eigene Warteschlange,
    // eigene Empfehlungen) — weiter geht es nur beim Gastgeber, alle folgen ihm
    if (opts.auto && partyHere && !isPartyHost()) return;
    // Liste zuerst: Wer „Alle abspielen" drückt, will keine alte Warteschlange dazwischen
    if (listNext && playList) {
      void goto(playItemHref(listNext, playList.ctx));
      return;
    }
    const queued = dequeueNext();
    const nextId = queued?.id ?? nextInChannel?.id ?? nextRecommended?.id;
    if (nextId) void goto(`/watch/${nextId}`);
  }

  // Session-Verlauf pflegen (folgt Player-Buttons UND Browser-Vor/Zurück).
  // untrack: nur von data.video.id abhängen — recordWatch liest+schreibt seinen
  // eigenen State, was sonst den Effect selbst neu auslösen würde.
  $effect(() => {
    const id = data.video.id;
    // Nicht abspielbare Videos (Verarbeitung läuft/fehlgeschlagen) NICHT in den
    // Verlauf aufnehmen — sonst landet ⏮/⏭ später wieder auf einer Fehlerseite.
    const playable = data.video.status === 'ready';
    untrack(() => {
      if (playable) recordWatch(id, 'local');
    });
  });

  // ⏮/⏭ im Player. In einer Liste: deren Nachbarn. Sonst bevorzugt „Vor" den
  // Verlauf-Vorwärts (falls zuvor zurückgesprungen), dann Warteschlange, dann
  // das nächste Kanal-Video. „Zurück" → vorheriges Video im Verlauf (lokal ODER
  // föderiert) — am Listenanfang ebenso.
  const hasNext = $derived(
    listNext !== null ||
      watchNav.forward !== null ||
      queue.items.length > 0 ||
      nextInChannel !== null ||
      nextRecommended !== null,
  );
  function goNext() {
    const fwd = watchNav.forward;
    if (listNext && playList) void goto(playItemHref(listNext, playList.ctx));
    else if (fwd) void goto(watchUrl(fwd));
    else playNext();
  }
  function goPrevious() {
    const prev = watchNav.prev;
    if (listPrev && playList) void goto(playItemHref(listPrev, playList.ctx));
    else if (prev) void goto(watchUrl(prev));
  }

  async function shareVideo() {
    // Der Teilen-Hinweis (Toast/Share-Sheet) liegt außerhalb des Vollbilds → erst beenden.
    if (document.fullscreenElement) await document.exitFullscreen();
    await shareLink({
      title: data.video.title,
      path: `/watch/${data.video.id}`,
      // Shorts haben keinen sinnvollen Zeitstempel (Loop)
      startAtSeconds: data.video.isShort ? null : playerTime,
    });
  }

  // Vollbild-Aktionsleiste „Kommentare": Vollbild verlassen und zu den Kommentaren scrollen
  function exitFullscreenToComments() {
    // leaveFullscreen beendet auch das Fernseher-Vollbild (CSS, kein fullscreenElement)
    player?.leaveFullscreen();
    setTimeout(
      () => document.getElementById('kommentare')?.scrollIntoView({ behavior: 'smooth' }),
      200,
    );
  }

  async function openSaveDialog() {
    if (!data.user) {
      await goto(loginHref());
      return;
    }
    // Der Dialog liegt außerhalb des Vollbild-Elements → im Vollbild erst beenden,
    // sonst ist das Popup nicht sichtbar (no-op außerhalb des Vollbilds).
    if (document.fullscreenElement) await document.exitFullscreen();
    saveOpen = true;
  }

  async function openReportDialog() {
    if (!data.user) {
      await goto(loginHref());
      return;
    }
    reportOpen = true;
  }

  // Kanal blockieren — verschwindet danach aus Feeds, Empfehlungen und Suche.
  async function blockThisChannel() {
    moreOpen = false;
    const ok = await confirmDialog({
      title: t('channel.block'),
      message: t('settings.blockedChannelsHint'),
      confirmLabel: t('channel.block'),
      danger: true,
    });
    if (!ok) return;
    await blockChannel(data.video.channel.id, data.video.channel.name);
  }

  // View-Zählung: nach dem ersten 'play' 10 s warten, dann genau einmal melden
  let viewTimer: ReturnType<typeof setTimeout> | null = null;
  let viewSent = false;

  function handleFirstPlay() {
    if (viewSent || viewTimer !== null) return;
    const id = data.video.id;
    viewTimer = setTimeout(() => {
      viewSent = true;
      void apiFetch(`/api/v1/videos/${id}/view`, { method: 'POST' }).catch(() => {});
    }, 10_000);
  }

  // Bei Videowechsel (Navigation auf derselben Route) und beim Unmount aufräumen
  $effect(() => {
    void data.video.id;
    return () => {
      if (viewTimer !== null) clearTimeout(viewTimer);
      viewTimer = null;
      viewSent = false;
      descriptionExpanded = false;
    };
  });

  // ── Likes / Dislikes ─────────────────────────────────────────────────
  type Reaction = 'like' | 'dislike' | null;
  // Zähler aus dem Load; Polling und eigene Reaktion überschreiben sie bis zum
  // nächsten Load (überschreibbares $derived)
  let likes = $derived(data.video.likes);
  let dislikes = $derived(data.video.dislikes);
  let views = $derived(data.video.views);
  let commentsCount = $derived(data.video.commentsCount);
  let myReaction = $state<Reaction>(null);
  let reactionBusy = false;

  // Eigene Reaktion laden (auch bei Videowechsel)
  $effect(() => {
    const id = data.video.id;
    myReaction = null;
    if (!data.user) return;
    let cancelled = false;
    void apiFetch(`/api/v1/videos/${id}/reaction`)
      .then((res) => (res.ok ? (res.json() as Promise<{ myReaction: Reaction }>) : null))
      .then((body) => {
        if (!cancelled && body) myReaction = body.myReaction;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  // Live-Zähler: alle 8 s die aktuellen Aufrufe/Likes holen (zeigt Änderungen
  // anderer Zuschauer, zählt animiert hoch). Likes/Dislikes nur übernehmen, wenn
  // gerade keine eigene Reaktion in Arbeit ist (sonst überschreibt das Polling die
  // optimistische Anzeige).
  $effect(() => {
    const id = data.video.id;
    return pollWhileVisible(async () => {
      try {
        const res = await apiFetch(`/api/v1/videos/${id}/stats`);
        if (!res.ok || data.video.id !== id) return;
        const s = (await res.json()) as {
          views: number;
          likes: number;
          dislikes: number;
          commentsCount: number;
        };
        views = s.views;
        commentsCount = s.commentsCount;
        if (!reactionBusy) {
          likes = s.likes;
          dislikes = s.dislikes;
        }
      } catch {
        /* kurz nicht erreichbar */
      }
    }, 8000);
  });

  async function react(type: 'like' | 'dislike') {
    if (!data.user) {
      await goto(loginHref());
      return;
    }
    if (reactionBusy) return;
    reactionBusy = true;
    const prev = { likes, dislikes, myReaction };
    // Optimistisch umschalten (gleiche Reaktion erneut = zurücknehmen)
    if (myReaction === type) {
      myReaction = null;
      if (type === 'like') likes = Math.max(0, likes - 1);
      else dislikes = Math.max(0, dislikes - 1);
    } else {
      if (myReaction === 'like') likes = Math.max(0, likes - 1);
      if (myReaction === 'dislike') dislikes = Math.max(0, dislikes - 1);
      myReaction = type;
      if (type === 'like') likes += 1;
      else dislikes += 1;
    }
    try {
      const res = await apiFetch(`/api/v1/videos/${data.video.id}/reaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type }),
      });
      const body = (await res.json().catch(() => null)) as
        | { likes: number; dislikes: number; myReaction: Reaction }
        | { error?: { message?: string } }
        | null;
      if (res.ok && body && 'likes' in body) {
        likes = body.likes;
        dislikes = body.dislikes;
        myReaction = body.myReaction;
      } else {
        likes = prev.likes;
        dislikes = prev.dislikes;
        myReaction = prev.myReaction;
        const message = body && 'error' in body ? body.error?.message : undefined;
        toast(message ?? t('watch.reactionFailed'), 'error');
      }
    } catch {
      likes = prev.likes;
      dislikes = prev.dislikes;
      myReaction = prev.myReaction;
      toast(t('watch.reactionFailed'), 'error');
    } finally {
      reactionBusy = false;
    }
  }
</script>

<svelte:head>
  <title>{data.video.title} — {instanceName()}</title>
  <meta name="description" content={ogDescription} />
  <meta property="og:title" content={data.video.title} />
  <meta property="og:description" content={ogDescription} />
  <meta property="og:type" content="video.other" />
  <meta property="og:site_name" content={instanceName()} />
  <meta property="og:url" content={`${data.origin}/watch/${data.video.id}`} />
  {#if ogImage}
    <meta property="og:image" content={ogImage} />
    <!-- Maße mitgeben: sonst rät die Gegenstelle 16:9 und rahmt das hochkante
         Short-Vorschaubild in eine breite Karte -->
    <meta property="og:image:width" content={String(thumbSize.width)} />
    <meta property="og:image:height" content={String(thumbSize.height)} />
    <meta name="twitter:image" content={ogImage} />
  {/if}
  {#if canEmbed}
    <!-- Einbettbarer Player für Rich-Previews (X/Slack „player"-Card, og:video) -->
    <meta property="og:video" content={embedUrl} />
    <meta property="og:video:url" content={embedUrl} />
    <meta property="og:video:secure_url" content={embedUrl} />
    <meta property="og:video:type" content="text/html" />
    <meta property="og:video:width" content={String(playerSize.width)} />
    <meta property="og:video:height" content={String(playerSize.height)} />
    {#if data.video.durationSeconds}
      <meta property="og:video:duration" content={String(data.video.durationSeconds)} />
    {/if}
    <meta name="twitter:card" content="player" />
    <meta name="twitter:player" content={embedUrl} />
    <meta name="twitter:player:width" content={String(playerSize.width)} />
    <meta name="twitter:player:height" content={String(playerSize.height)} />
  {:else}
    <meta name="twitter:card" content="summary_large_image" />
  {/if}
  <meta name="twitter:title" content={data.video.title} />
  <meta name="twitter:description" content={ogDescription} />
  <!-- oEmbed-Discovery: Konsumenten holen sich <iframe> über /api/v1/oembed -->
  <link
    rel="alternate"
    type="application/json+oembed"
    href={`${data.origin}/api/v1/oembed?format=json&url=${encodeURIComponent(
      `${data.origin}/watch/${data.video.id}`,
    )}`}
    title={data.video.title}
  />
  {#if data.video.visibility === 'public'}
    <!-- Video-Ergebnis in Suchmaschinen (Vorschaubild, Dauer) statt nur Textlink -->
    <svelte:element this={"script"} type="application/ld+json">{videoLd}</svelte:element>
  {:else}
    <!-- Nicht gelistet, privat, Kreis: per Link erreichbar, aber nicht in der Suche -->
    <meta name="robots" content="noindex" />
  {/if}
</svelte:head>

<svelte:window bind:innerWidth={viewportWidth} />

<!-- Volle Breite nutzen: Player wächst bis zur Höhen-Grenze, Kinomodus ohne Limit -->
<div
  class="mx-auto flex flex-col gap-6 {theater
    ? ''
    : 'max-w-[1900px] lg:flex-row lg:justify-center'}"
>
  <div
    data-watch-main
    class="min-w-0 flex-1 transition-[max-width,width] duration-300 motion-reduce:transition-none {theater
      ? ''
      : 'lg:max-w-[calc((100dvh-10rem)*(16/9))]'}"
  >
    {#key data.video.id}
      <div class="relative">
        {#if casting}
          <!-- Läuft auf dem Fernseher: hier nur die Fernbedienung -->
          <CastRemote
            item={castItemFromVideo(data.video)}
            poster={resolveUrl(data.video.thumbnailUrl)}
            onPlayHere={playHere}
          />
        {:else if data.video.status === 'ready' && data.video.hlsUrl && data.video.isShort}
          <!-- Shorts: minimalistischer Player (Tap = Pause, Zeitstrahl, Loop) -->
          <ShortPlayer
            src={resolveUrl(data.video.hlsUrl)}
            poster={resolveUrl(data.video.thumbnailUrl)}
            onFirstPlay={handleFirstPlay}
          />
        {:else if data.video.status === 'ready' && data.video.hlsUrl}
          <Player
            src={resolveUrl(data.video.hlsUrl)}
            poster={resolveUrl(data.video.thumbnailUrl)}
            {storyboard}
            title={data.video.title}
            channelName={data.video.channel.name}
            channelHandle={data.video.channel.handle}
            fullscreenActions={fsActions}
            artworkUrl={resolveUrl(data.video.thumbnailUrl)}
            resumeKey={data.video.id}
            trackProgress={data.loggedIn && !data.video.isShort}
            resumeFrom={data.resumeFrom}
            onFirstPlay={handleFirstPlay}
            onReport={openReportDialog}
            tvPrimary
            castItem={castRef}
            partyVideoId={partyHere && partyCapable ? data.video.id : null}
            onEnded={() => playNext({ auto: true })}
            onNext={goNext}
            onPrevious={goPrevious}
            {hasNext}
            hasPrevious={listPrev !== null || watchNav.hasPrev}
            paused={saveOpen || reportOpen || sensitiveGate}
            {chapters}
            captions={data.captions.map((c) => ({ ...c, url: resolveUrl(c.url) }))}
            bind:theater
            bind:currentTime={playerTime}
            bind:this={player}
          />
        {:else}
          <!-- Noch nicht abspielbar: Fortschritt live; ändert sich am Video etwas
               (fertig, Metadaten), lädt die Seite ihre Daten neu -->
          <div class="bg-surface-3 aspect-video overflow-hidden rounded-2xl">
            <div class="flex h-full items-center justify-center px-6 text-center">
              <VideoProcessingState video={data.video} onUpdate={() => invalidate('app:watch')} />
            </div>
          </div>
        {/if}
        {#if sensitiveGate && data.video.sensitiveType && !casting}
          <SensitiveGate
            type={data.video.sensitiveType}
            onConfirm={() => (sensitiveConfirmed = true)}
          />
        {/if}
      </div>
    {/key}

    <h1 class="mt-4 text-xl font-bold">{data.video.title}</h1>
    <p class="mt-1 text-sm text-zinc-400">
      {#if views === 0}
        {t('watch.noViews')}
      {:else}
        <AnimatedCount value={views} />
        {t('watch.viewsLabel')}
      {/if}
      ·
      <span use:tooltip={formatExactDateTime(data.video.publishedAt ?? data.video.createdAt)}>
        {formatRelativeTime(data.video.publishedAt ?? data.video.createdAt)}
      </span>
    </p>

    <div class="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div class="flex min-w-0 items-center gap-3">
        <a href="/channel/@{data.video.channel.handle}" class="flex min-w-0 items-center gap-3">
          <LiveAvatar
            avatarUrl={data.video.channel.avatarUrl}
            name={data.video.channel.name}
            live={data.video.channel.live}
            size="h-10 w-10"
            initialClass="text-sm"
          />
          <!-- Mobil nur Avatar (Platz für Abo-Button + Aktionszeile); Name ab sm -->
          <div class="hidden min-w-0 sm:block">
            <p class="truncate text-sm font-semibold">{data.video.channel.name}</p>
            <p class="truncate text-xs text-zinc-400">@{data.video.channel.handle}</p>
          </div>
        </a>
        {#key data.video.channel.id}
          <SubscribeButton channelId={data.video.channel.id} loggedIn={data.user !== null} small />
        {/key}
      </div>

      <!-- Aktionszeile (YouTube-Stil): Like/Dislike-Pille + Teilen + Speichern -->
      <div class="flex shrink-0 flex-wrap items-center gap-2">
        <!-- Like/Dislike-Pille -->
        <div class="bg-surface-3 flex items-stretch overflow-hidden rounded-full">
          <button
            type="button"
            onclick={() => react('like')}
            aria-pressed={myReaction === 'like'}
            use:tooltip={t('watch.like')}
            class="hover:bg-line flex items-center gap-1.5 py-1.5 pr-3 pl-3.5 text-sm font-semibold transition-colors {myReaction ===
            'like'
              ? 'text-accent-text'
              : ''}"
          >
            {#if myReaction === 'like'}
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.58 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.72v-2.01z"
                />
              </svg>
            {:else}
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M9 21h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.72v-2c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.58 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2zM9 9l4.34-4.34L12 10h9v2l-3 7H9V9zM1 9h4v12H1z"
                />
              </svg>
            {/if}
            <span class="sr-only">{t('watch.like')}</span>
            <span class="tabular-nums"><AnimatedCount value={likes} /></span>
          </button>
          <div class="bg-line my-1.5 w-px shrink-0"></div>
          <button
            type="button"
            onclick={() => react('dislike')}
            aria-pressed={myReaction === 'dislike'}
            use:tooltip={t('watch.dislike')}
            class="hover:bg-line flex items-center gap-1.5 py-1.5 pr-3.5 pl-3 text-sm font-semibold transition-colors {myReaction ===
            'dislike'
              ? 'text-accent-text'
              : ''}"
          >
            {#if myReaction === 'dislike'}
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.72v2.01c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.59-6.59c.36-.36.58-.86.58-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z"
                />
              </svg>
            {:else}
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.72v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.58-6.59c.37-.36.59-.86.59-1.41V5c0-1.1-.9-2-2-2zm0 12.01L10.66 19.34 12 13H3v-2l3-7h9v11.01zM19 3v12h4V3h-4z"
                />
              </svg>
            {/if}
            <span class="sr-only">{t('watch.dislike')}</span>
            <span class="tabular-nums"><AnimatedCount value={dislikes} /></span>
          </button>
        </div>

        <!-- Gemeinsam ansehen (Watch Party) — nur angemeldet, nur normale Videos -->
        {#if data.user && partyCapable && !casting}
          <PartyButton
            kind="video"
            videoId={data.video.id}
            loggedIn
            position={() => playerTime}
            playing={() => player?.isPlaying() ?? false}
          />
        {/if}

        <!-- Auf dem Fernseher abspielen (nur wenn es einen gibt; läuft es schon
             dort, steht die Fernbedienung oben) -->
        {#if playable && !casting}
          <CastButton
            place="actions"
            item={castRef}
            startAt={() => (data.video.isShort ? 0 : playerTime)}
            list={castList}
            label
            class="bg-surface-3 hover:bg-line flex items-center gap-1.5 rounded-full p-2 text-sm font-semibold transition-colors sm:py-1.5 sm:pr-3.5 sm:pl-3"
          />
        {/if}

        <!-- Teilen (auf schmalen Displays im 3-Punkte-Menü) -->
        <button
          type="button"
          onclick={shareVideo}
          use:tooltip={t('watch.share')}
          class="bg-surface-3 hover:bg-line hidden items-center gap-1.5 rounded-full py-1.5 pr-3.5 pl-3 text-sm font-semibold transition-colors sm:flex"
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path
              d="M13.5 9.2V5.4a.7.7 0 0 1 1.2-.5l6.6 6.3a.7.7 0 0 1 0 1l-6.6 6.4a.7.7 0 0 1-1.2-.5v-3.9c-4.5 0-7.6 1.4-10 4.5.8-4.8 3.9-9.1 10-9.5z"
            />
          </svg>
          {t('watch.share')}
        </button>

        <!-- Speichern (auf schmalen Displays im 3-Punkte-Menü) -->
        <button
          type="button"
          onclick={openSaveDialog}
          use:tooltip={t('watch.saveToPlaylist')}
          class="bg-surface-3 hover:bg-line hidden items-center gap-1.5 rounded-full py-1.5 pr-3.5 pl-3 text-sm font-semibold transition-colors sm:flex"
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path
              stroke-linejoin="round"
              d="M7 3.5h10a1 1 0 0 1 1 1V21l-6-3.8L6 21V4.5a1 1 0 0 1 1-1z"
            />
          </svg>
          {t('common.save')}
        </button>

        <!-- Mehr (3-Punkte): Herunterladen + Melden -->
        <div class="relative">
          <button
            type="button"
            onclick={() => (moreOpen = !moreOpen)}
            use:tooltip={t('watch.more')}
            aria-label={t('watch.more')}
            aria-expanded={moreOpen}
            class="bg-surface-3 hover:bg-line flex items-center justify-center rounded-full p-2 text-sm font-semibold transition-colors"
          >
            <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="12" cy="5" r="1.7" />
              <circle cx="12" cy="12" r="1.7" />
              <circle cx="12" cy="19" r="1.7" />
            </svg>
          </button>
          {#if moreOpen}
            <button
              type="button"
              class="fixed inset-0 z-40 cursor-default"
              aria-label={t('watch.closeMenu')}
              tabindex="-1"
              onclick={() => (moreOpen = false)}
            ></button>
            <div
              class="border-line bg-surface-2 absolute right-0 top-full z-50 mt-2 w-52 rounded-xl border py-1.5 text-sm shadow-xl"
            >
              <!-- Teilen + Speichern nur auf schmalen Displays (sonst in der Leiste) -->
              <button
                type="button"
                onclick={() => {
                  moreOpen = false;
                  shareVideo();
                }}
                class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-2 text-left sm:hidden"
              >
                <svg class="h-5 w-5 shrink-0 text-zinc-400" viewBox="0 0 24 24" fill="currentColor">
                  <path
                    d="M13.5 9.2V5.4a.7.7 0 0 1 1.2-.5l6.6 6.3a.7.7 0 0 1 0 1l-6.6 6.4a.7.7 0 0 1-1.2-.5v-3.9c-4.5 0-7.6 1.4-10 4.5.8-4.8 3.9-9.1 10-9.5z"
                  />
                </svg>
                {t('watch.share')}
              </button>
              <button
                type="button"
                onclick={() => {
                  moreOpen = false;
                  openSaveDialog();
                }}
                class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-2 text-left sm:hidden"
              >
                <svg
                  class="h-5 w-5 shrink-0 text-zinc-400"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                >
                  <path
                    stroke-linejoin="round"
                    d="M7 3.5h10a1 1 0 0 1 1 1V21l-6-3.8L6 21V4.5a1 1 0 0 1 1-1z"
                  />
                </svg>
                {t('common.save')}
              </button>
              {#if data.video.downloadable}
                <a
                  href={downloadUrl(data.video.id)}
                  download
                  onclick={() => (moreOpen = false)}
                  class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-2 text-left"
                >
                  <svg
                    class="h-5 w-5 shrink-0 text-zinc-400"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16"
                    />
                  </svg>
                  {t('watch.download')}
                </a>
              {/if}
              <button
                type="button"
                onclick={() => {
                  moreOpen = false;
                  void openReportDialog();
                }}
                class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-2 text-left"
              >
                <svg
                  class="h-5 w-5 shrink-0 text-zinc-400"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M5 21V4m0 0h11l-1.5 3.5L16 11H5"
                  />
                </svg>
                {t('report.report')}
              </button>
              {#if data.user}
                <button
                  type="button"
                  onclick={blockThisChannel}
                  class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-2 text-left text-red-400"
                >
                  <svg
                    class="h-5 w-5 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path stroke-linecap="round" d="M5.6 5.6l12.8 12.8" />
                  </svg>
                  {t('channel.block')}
                </button>
              {/if}
            </div>
          {/if}
        </div>
      </div>
    </div>

    <!-- Watch Party (schmal): gleich unter der Aktionszeile, nicht erst unter
         allen Kommentaren — breit steht das Panel oben in der rechten Spalte -->
    {#if partyHere && !wide}
      <div class="mt-4">
        <PartyPanel
          videoTitle={data.video.title}
          videoPrivate={data.video.visibility === 'private'}
        />
      </div>
    {/if}

    <!-- Liste (schmal und im Kinomodus): eingeklappt unter der Aktionszeile —
         die rechte Spalte stünde dort erst unter allen Kommentaren. Per CSS statt
         `wide`, damit schon das Server-Bild stimmt (kein Sprung nach rechts). -->
    {#if playList && listIndex >= 0}
      <div class="mt-4 {theater ? '' : 'lg:hidden'}">
        <PlayListPanel
          list={playList}
          currentId={data.video.id}
          onLeave={leaveList}
          onLoadMore={loadMoreList}
          loadingMore={listLoading}
          collapsed
        />
      </div>
    {/if}

    {#if data.video.collaborators.length > 0}
      <p class="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-zinc-400">
        <svg
          class="h-4 w-4 text-zinc-500"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <circle cx="9" cy="8" r="3.2" />
          <path
            stroke-linecap="round"
            d="M3.5 19c0-3 2.5-4.6 5.5-4.6M15 6.2a3.2 3.2 0 0 1 0 6M20.5 19c0-2.6-1.9-4.2-4.4-4.6"
          />
        </svg>
        {t('watch.collaboration')}
        {#each data.video.collaborators as collab, i (collab.id)}
          <a href="/channel/@{collab.handle}" class="text-accent-text font-medium hover:underline"
            >{collab.name}</a
          >{#if i < data.video.collaborators.length - 1}<span>,</span>{/if}
        {/each}
      </p>
    {/if}

    <div class="border-line bg-surface-2 mt-4 rounded-xl border p-4 text-sm">
      {#if data.video.description}
        <!-- Eingeklappt ist der Text abgeschnitten (line-clamp + overflow
             hidden). Die Fernbedienung darf dann NICHT hinein: Bekommt ein
             Zeitstempel oder Link im verborgenen Teil den Fokus, scrollt der
             Browser den abgeschnittenen Kasten intern — sichtbar wurde das als
             Text, der über den Nachbarzeilen liegt. Einstieg ist „Mehr
             anzeigen"; ausgeklappt sind die Marken normal anwählbar. -->
        <p
          data-tv-skip={descriptionExpanded ? undefined : ''}
          class="whitespace-pre-wrap {descriptionExpanded ? '' : 'line-clamp-3'}"
          use:descriptionText={{
            text: data.video.description,
            duration: data.video.durationSeconds,
            onSeek: (s) => player?.seek(s),
          }}
        ></p>
        {#if data.video.description.length > 200}
          <button
            onclick={() => (descriptionExpanded = !descriptionExpanded)}
            class="mt-2 text-xs font-semibold text-zinc-400 hover:text-zinc-100"
          >
            {descriptionExpanded ? t('watch.showLess') : t('watch.showMore')}
          </button>
        {/if}
      {:else}
        <p class="text-zinc-500">{t('watch.noDescription')}</p>
      {/if}
      {#if data.video.category || data.video.tags.length > 0}
        <div class="mt-3 flex flex-wrap items-center gap-1.5">
          {#if data.video.category}
            <a
              href="/?category={data.video.category.slug}"
              class="bg-accent/15 text-accent-text hover:bg-accent/25 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors"
            >
              {categoryName(data.video.category)}
            </a>
          {/if}
          {#each data.video.tags as tag (tag)}
            <a
              href="/tag/{encodeURIComponent(tag)}"
              class="bg-surface-3 hover:bg-line rounded-full px-2.5 py-0.5 text-xs text-zinc-300 transition-colors"
            >
              #{tag}
            </a>
          {/each}
        </div>
      {/if}
    </div>

    <!-- Anker für Deep-Links aus dem Shorts-Feed (/watch/:id#kommentare) -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      id="kommentare"
      class="scroll-mt-20"
      bind:this={commentsEl}
      onpointerdown={() => (lastCommentPointerAt = Date.now())}
      onfocusin={() => (lastCommentPointerAt = Date.now())}
    >
      <CommentSection
        videoId={data.video.id}
        user={data.user}
        initialTotal={data.video.commentsCount}
        highlightCommentId={data.commentId}
      />
    </div>
  </div>

  <aside
    class="shrink-0 transition-all duration-300 motion-reduce:transition-none {theater
      ? 'w-full'
      : 'lg:w-96'}"
  >
    {#if partyHere && wide}
      <div class="mb-4">
        <PartyPanel
          videoTitle={data.video.title}
          videoPrivate={data.video.visibility === 'private'}
        />
      </div>
    {/if}

    {#if playList && listIndex >= 0}
      <div class="mb-4 {theater ? 'hidden' : 'hidden lg:block'}">
        <PlayListPanel
          list={playList}
          currentId={data.video.id}
          onLeave={leaveList}
          onLoadMore={loadMoreList}
          loadingMore={listLoading}
        />
      </div>
    {/if}

    {#if data.video.hasChatReplay}
      <!-- Chat-Replay der Live-Session (läuft synchron zur Wiedergabezeit) -->
      <div class="mb-4">
        {#key data.video.id}
          <ChatReplay videoId={data.video.id} currentTime={playerTime} />
        {/key}
      </div>
    {/if}

    <!-- Weitere Videos: Chips, Shorts-Reihe, Liste (wie auf der Remote-Seite) -->
    <RelatedVideos
      filters={relatedFilters}
      active={relatedFilter}
      onSelect={setRelatedFilter}
      items={relatedItems}
      {theater}
    />
  </aside>
</div>

<!-- Vollbild-Aktionsleiste (rechts im Player-Vollbild): Like/Dislike/Kommentare/Speichern/Teilen -->
{#snippet fsActions()}
  <button
    type="button"
    onclick={() => react('like')}
    class="flex flex-col items-center gap-1 text-white"
  >
    <span
      class="flex h-10 w-10 items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-colors hover:bg-black/60 [@media(min-height:640px)]:h-11 [@media(min-height:640px)]:w-11 {myReaction ===
      'like'
        ? 'text-accent-text'
        : ''}"
    >
      <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
        <path
          d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.58 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.72v-2.01z"
        />
      </svg>
    </span>
    <span class="sr-only">{t('watch.like')}</span>
    <span class="text-[11px] font-semibold tabular-nums drop-shadow"
      ><AnimatedCount value={likes} /></span
    >
  </button>

  <button
    type="button"
    onclick={() => react('dislike')}
    class="flex flex-col items-center gap-1 text-white"
  >
    <span
      class="flex h-10 w-10 items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-colors hover:bg-black/60 [@media(min-height:640px)]:h-11 [@media(min-height:640px)]:w-11 {myReaction ===
      'dislike'
        ? 'text-accent-text'
        : ''}"
    >
      <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
        <path
          d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.72v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.58-6.59c.37-.36.59-.86.59-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z"
        />
      </svg>
    </span>
    <span class="sr-only">{t('watch.dislike')}</span>
    <span class="text-[11px] font-semibold tabular-nums drop-shadow"
      ><AnimatedCount value={dislikes} /></span
    >
  </button>

  <button
    type="button"
    onclick={exitFullscreenToComments}
    aria-label={t('watch.comments')}
    class="flex flex-col items-center gap-1 text-white"
  >
    <span
      class="flex h-10 w-10 items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-colors hover:bg-black/60 [@media(min-height:640px)]:h-11 [@media(min-height:640px)]:w-11"
    >
      <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
        <path
          d="M21 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1zm-4 6V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h11c.55 0 1-.45 1-1z"
        />
      </svg>
    </span>
    <span class="text-[11px] font-semibold tabular-nums drop-shadow">
      <AnimatedCount value={commentsCount} />
    </span>
  </button>

  <button
    type="button"
    onclick={openSaveDialog}
    aria-label={t('common.save')}
    class="flex flex-col items-center gap-1 text-white"
  >
    <span
      class="flex h-10 w-10 items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-colors hover:bg-black/60 [@media(min-height:640px)]:h-11 [@media(min-height:640px)]:w-11"
    >
      <svg class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M6 4h12a1 1 0 0 1 1 1v15l-7-4-7 4V5a1 1 0 0 1 1-1z"
        />
      </svg>
    </span>
    <span class="hidden text-[11px] font-semibold drop-shadow [@media(min-height:640px)]:block"
      >{t('common.save')}</span
    >
  </button>

  <button
    type="button"
    onclick={shareVideo}
    aria-label={t('watch.share')}
    class="flex flex-col items-center gap-1 text-white"
  >
    <span
      class="flex h-10 w-10 items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-colors hover:bg-black/60 [@media(min-height:640px)]:h-11 [@media(min-height:640px)]:w-11"
    >
      <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
        <path
          d="M13.5 9.2V5.4a.7.7 0 0 1 1.2-.5l6.6 6.3a.7.7 0 0 1 0 1l-6.6 6.4a.7.7 0 0 1-1.2-.5v-3.9c-4.5 0-7.6 1.4-10 4.5.8-4.8 3.9-9.1 10-9.5z"
        />
      </svg>
    </span>
    <span class="hidden text-[11px] font-semibold drop-shadow [@media(min-height:640px)]:block"
      >{t('watch.share')}</span
    >
  </button>
{/snippet}

<SaveToPlaylistDialog videoId={data.video.id} bind:open={saveOpen} />
<ReportDialog videoId={data.video.id} bind:open={reportOpen} />
