<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { afterNavigate, goto, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { cast, castLoad, castShowing, setCastPageItem } from '#lib/cast/sender.svelte.ts';
  import CastRemote from '#lib/components/CastRemote.svelte';
  import { parseChaptersFromDescription } from '#lib/chapters.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import PartyButton from '#lib/components/PartyButton.svelte';
  import PartyPanel from '#lib/components/PartyPanel.svelte';
  import Player from '#lib/components/Player.svelte';
  import PlayListPanel from '#lib/components/PlayListPanel.svelte';
  import {
    extendPlayList,
    playContextQuery,
    playItemHref,
    stripPlayContext,
    type PlayList,
  } from '#lib/playContext.ts';
  import RelatedVideos from '#lib/components/RelatedVideos.svelte';
  import RemoteCommentSection from '#lib/components/RemoteCommentSection.svelte';
  import SaveToPlaylistDialog from '#lib/components/SaveToPlaylistDialog.svelte';
  import SensitiveGate from '#lib/components/SensitiveGate.svelte';
  import ShortPlayer from '#lib/components/ShortPlayer.svelte';
  import { descriptionText } from '#lib/emoji.ts';
  import { needsConfirmation } from '#lib/sensitive.svelte.ts';
  import { shareLink } from '#lib/share.ts';
  import type { PublicVideo } from '@meshtube/shared';
  import { formatExactDateTime, formatRelativeTime, formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import {
    remoteChannelHandle,
    remoteVideoDomain,
    reportRemoteMediaFailure,
    type RemoteVideo,
  } from '#lib/subscriptions.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import { recordWatch, watchNav, watchUrl } from '#lib/watchNav.svelte.ts';
  import { untrack } from 'svelte';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { isPartyHost, isPartyVideo, party, partyPageNavigated } from '#lib/party/party.svelte.ts';

  let { data } = $props();

  // Auf dem Fernseher abspielen — wie auf der Watch-Seite: Verbunden ⇒ die
  // Fernbedienung statt des Players, Antippen startet am Fernseher.
  const castRef = $derived({ kind: 'remote' as const, id: data.video.id });
  const casting = $derived(cast.session !== null && !!data.video.hlsUrl);
  afterNavigate((nav) => {
    if (nav.type !== 'link' && nav.type !== 'goto') return;
    if (!cast.session || !data.video.hlsUrl || castShowing(castRef)) return;
    castLoad(castRef, undefined, castList);
  });
  $effect(() => {
    if (!data.video.hlsUrl) return;
    const list = castList;
    return setCastPageItem(castRef, undefined, list);
  });
  // Gemeinsam ansehen (Watch Party) — wie auf der Watch-Seite, auch für
  // föderierte Videos (PeerTube & Co.). Nur normale Videos mit Stream.
  const partyHere = $derived(party.current !== null && isPartyVideo(data.video.id));
  const partyCapable = $derived(!!data.video.hlsUrl && !data.video.isShort);
  let playerTime = $state(0);
  afterNavigate((nav) => {
    partyPageNavigated(nav.type, 'remote', data.video.id, partyCapable);
  });

  function playHere(position: number) {
    if (position < 1 || data.video.isShort) return;
    const url = new URL(page.url.href);
    url.searchParams.set('t', String(Math.floor(position)));
    replaceState(url, page.state);
  }

  // Session-Verlauf pflegen (föderiert) → Vor/Zurück seitenübergreifend.
  $effect(() => {
    const id = data.video.id;
    untrack(() => recordWatch(id, 'remote'));
  });

  // „Weitere Videos" für föderierte Inhalte = die anderen Videos DESSELBEN
  // föderierten Kanals (nach publishedAt absteigend, wie im Kanal-Grid). So
  // funktioniert „Vor" auch hier: aktuelles Video finden → das nächste spielen.
  let siblings = $state<RemoteVideo[]>([]);
  $effect(() => {
    const chId = data.video.channel.id;
    const type = data.video.isShort ? 'short' : 'video';
    let cancelled = false;
    void apiFetch(`/api/v1/subscriptions/remote-channels/${chId}/videos?type=${type}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ items: RemoteVideo[] }>) : null))
      .then((body) => {
        if (!cancelled) siblings = body?.items ?? [];
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  // Nächstes Kanal-Video nach dem aktuellen (oder erstes anderes, falls das
  // aktuelle nicht in der geladenen Seite liegt).
  const nextSibling = $derived.by(() => {
    const idx = siblings.findIndex((v) => v.id === data.video.id);
    if (idx >= 0) return siblings[idx + 1] ?? null;
    return siblings.find((v) => v.id !== data.video.id) ?? null;
  });

  // Rechte Spalte „Weitere Videos" — wie auf der Watch-Seite (Chips, Shorts-
  // Reihe, Liste), gemischt aus föderierten und lokalen Videos. „Ähnlich" fehlt
  // bewusst: föderierte Videos bringen keine Tags mit, der Chip wäre „Alle".
  type RelatedChip = { key: string; label: string; query: string };
  const relatedFilters = $derived<RelatedChip[]>([
    { key: 'alle', label: t('watch.filterAll'), query: 'filter=alle' },
    {
      key: 'kanal',
      label: t('watch.filterFromChannel', { name: data.video.channel.name }),
      query: 'filter=kanal',
    },
    { key: 'empfehlungen', label: t('watch.filterRecommendations'), query: 'filter=empfehlungen' },
    ...(data.user
      ? [{ key: 'angesehen', label: t('watch.filterWatched'), query: 'filter=angesehen' }]
      : []),
    { key: 'neu', label: t('watch.filterRecentlyUploaded'), query: 'filter=neu' },
  ]);
  // Beschreibbar abgeleitet: Ein Chip überschreibt beides, ein Videowechsel
  // (neue data) setzt auf „Alle" + die frisch geladene Liste zurück.
  let relatedItems = $derived<PublicVideo[]>(data.related);
  let relatedFilter = $derived.by(() => {
    void data.video.id;
    return 'alle';
  });
  let loadingRelated = $state(false);

  async function setRelatedFilter(chip: RelatedChip) {
    if (chip.key === relatedFilter || loadingRelated) return;
    relatedFilter = chip.key;
    loadingRelated = true;
    const id = data.video.id;
    const res = await apiFetch(
      `/api/v1/subscriptions/remote-videos/${id}/related?${chip.query}`,
    ).catch(() => null);
    loadingRelated = false;
    // Zwischenzeitlicher Videowechsel: veraltete Antwort verwerfen
    if (res?.ok && data.video.id === id) {
      relatedItems = ((await res.json()) as { items: PublicVideo[] }).items;
    }
  }

  // Ist der Kanal durch, geht es mit den Vorschlägen weiter (wie auf der
  // Watch-Seite) — sonst bliebe die Wiedergabe am Kanalende einfach stehen.
  const nextRelated = $derived(
    relatedItems.find((v) => !v.isShort && v.id !== data.video.id) ?? null,
  );

  // ── Aus einer Liste gestartet (Playlist / Tag / Suche) — wie auf der
  // Watch-Seite: deren Reihenfolge gilt vor Kanal und Vorschlägen.
  let listLeft = $state(false);
  let listExtended = $state<PlayList | null>(null);
  let listLoading = $state(false);
  const playList = $derived(listLeft ? null : (listExtended ?? data.playList));
  const listIndex = $derived(playList?.items.findIndex((v) => v.id === data.video.id) ?? -1);
  const listNext = $derived(
    playList && listIndex >= 0 ? (playList.items[listIndex + 1] ?? null) : null,
  );
  const listPrev = $derived(playList && listIndex > 0 ? playList.items[listIndex - 1] : null);
  // Zum Fernseher reist die Liste mit (solange das Video darin steht)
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

  // ⏮/⏭ (+ Autoplay): In einer Liste deren Nachbarn. Sonst bevorzugt „Vor" den
  // Verlauf-Vorwärts, dann das nächste Kanal-Video, dann den ersten Vorschlag.
  // „Zurück" → vorheriges Video im Verlauf (lokal oder remote).
  const hasNext = $derived(
    listNext !== null || watchNav.forward !== null || nextSibling !== null || nextRelated !== null,
  );
  function goNext() {
    const fwd = watchNav.forward;
    if (listNext && playList) void goto(playItemHref(listNext, playList.ctx));
    else if (fwd) void goto(watchUrl(fwd));
    else if (nextSibling) void goto(`/remote/${nextSibling.id}`);
    else if (nextRelated) {
      void goto(`/${nextRelated.remote ? 'remote' : 'watch'}/${nextRelated.id}`);
    }
  }
  function goPrevious() {
    const prev = watchNav.prev;
    if (listPrev && playList) void goto(playItemHref(listPrev, playList.ctx));
    else if (prev) void goto(watchUrl(prev));
  }

  let descriptionExpanded = $state(false);
  let theater = $state(false);
  let saveOpen = $state(false);
  // Watch Party: Panel breit oben in der rechten Spalte, sonst unter der Aktionszeile
  let viewportWidth = $state(0);
  const wide = $derived(viewportWidth >= 1024);

  async function shareVideo() {
    // Teilen-Popup/Share-Sheet liegt außerhalb des Vollbilds → erst beenden
    if (document.fullscreenElement) await document.exitFullscreen();
    await shareLink({
      title: data.video.title,
      path: `/remote/${data.video.id}`,
      startAtSeconds: data.video.isShort ? null : playerTime,
    });
  }

  async function openSaveDialog() {
    if (!data.user) {
      await goto(loginHref());
      return;
    }
    if (document.fullscreenElement) await document.exitFullscreen();
    saveOpen = true;
  }

  // Beide Player-Varianten exportieren seek() — damit springen Zeitmarken in
  // der Beschreibung auch bei föderierten Videos.
  let player = $state<{ seek: (seconds: number) => void; isPlaying?: () => boolean }>();

  const domain = $derived(remoteVideoDomain(data.video));

  // Kapitel: von der Origin übernommene (PeerTube) haben Vorrang,
  // sonst Timecode-Zeilen aus der Beschreibung (YouTube-Konvention)
  const chapters = $derived(
    data.video.chapters?.length
      ? data.video.chapters
      : parseChaptersFromDescription(data.video.description, data.video.durationSeconds),
  );

  // ── Likes/Dislikes (werden per ActivityPub an die Origin gesendet) ──
  type Reaction = 'like' | 'dislike' | null;
  // Zähler aus dem Load; Polling und eigene Reaktion überschreiben sie bis zum
  // nächsten Load (überschreibbares $derived)
  let likes = $derived(data.video.likesCount);
  let dislikes = $derived(data.video.dislikesCount);
  let myReaction = $state<Reaction>(null);
  let reactionBusy = false;

  $effect(() => {
    const id = data.video.id;
    myReaction = null;
    if (!data.user) return;
    let cancelled = false;
    void apiFetch(`/api/v1/subscriptions/remote-videos/${id}/reaction`)
      .then((res) => (res.ok ? (res.json() as Promise<{ myReaction: Reaction }>) : null))
      .then((body) => {
        if (!cancelled && body) myReaction = body.myReaction;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  async function react(type: 'like' | 'dislike') {
    if (!data.user) {
      await goto(loginHref());
      return;
    }
    if (reactionBusy) return;
    reactionBusy = true;
    try {
      const res = await apiFetch(`/api/v1/subscriptions/remote-videos/${data.video.id}/reaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type }),
      });
      const body = (await res.json().catch(() => null)) as {
        likesCount?: number;
        dislikesCount?: number;
        myReaction?: Reaction;
        error?: { message?: string };
      } | null;
      if (res.ok && body && body.likesCount !== undefined) {
        likes = body.likesCount;
        dislikes = body.dislikesCount ?? dislikes;
        myReaction = body.myReaction ?? null;
      } else {
        toast(body?.error?.message ?? t('watch.actionFailed'), 'error');
      }
    } catch {
      toast(t('watch.actionFailed'), 'error');
    } finally {
      reactionBusy = false;
    }
  }

  // ── Aufruf zählen (10 s) + View an die Origin föderieren ────────────
  let viewTimer: ReturnType<typeof setTimeout> | null = null;
  let viewSent = false;

  function handleFirstPlay() {
    if (viewSent || viewTimer !== null) return;
    const id = data.video.id;
    viewTimer = setTimeout(() => {
      viewSent = true;
      void apiFetch(`/api/v1/subscriptions/remote-videos/${id}/view`, { method: 'POST' }).catch(
        () => {},
      );
    }, 10_000);
  }

  // Sensibler Inhalt: Warnschirm vor der Wiedergabe
  let sensitiveConfirmed = $state(false);
  const sensitiveGate = $derived(
    !sensitiveConfirmed && data.video.sensitive && needsConfirmation('other'),
  );

  // Bei Videowechsel auf derselben Route zurücksetzen
  $effect(() => {
    void data.video.id;
    return () => {
      descriptionExpanded = false;
      sensitiveConfirmed = false;
      if (viewTimer !== null) clearTimeout(viewTimer);
      viewTimer = null;
      viewSent = false;
    };
  });
</script>

<svelte:head>
  <title>{data.video.title} — {instanceName()}</title>
</svelte:head>

<svelte:window bind:innerWidth={viewportWidth} />

<!-- Aufbau wie die Watch-Seite: Player-Spalte + rechte Spalte „Weitere Videos";
     Kinomodus nutzt die volle Breite und legt die Spalte darunter -->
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
          <CastRemote
            item={{
              kind: 'remote',
              id: data.video.id,
              title: data.video.title,
              thumbnailUrl: data.video.thumbnailUrl,
              channelName: data.video.channel.name,
              channelHandle: data.video.channel.handle,
              durationSeconds: data.video.durationSeconds,
              isShort: data.video.isShort,
            }}
            poster={resolveUrl(data.video.thumbnailUrl)}
            onPlayHere={playHere}
          />
        {:else if data.video.hlsUrl && data.video.isShort}
          <!-- Föderierte Shorts: derselbe minimalistische Hochformat-Player wie
             bei lokalen Shorts (Tap = Pause, Zeitstrahl, Loop) -->
          <ShortPlayer
            bind:this={player}
            src={resolveUrl(data.video.hlsUrl)}
            fallbackSrc={resolveUrl(data.video.hlsFallbackUrl ?? null)}
            onSourceFailed={() => reportRemoteMediaFailure(data.video.id)}
            poster={resolveUrl(data.video.thumbnailUrl)}
            onFirstPlay={handleFirstPlay}
          />
        {:else if data.video.hlsUrl}
          <!-- resumeKey: Wiedergabeposition überlebt den Reload (localStorage).
           Kein trackProgress — den serverseitigen Verlauf gibt es nur für
           lokale Videos (watch_history referenziert videos.id). -->
          <Player
            bind:this={player}
            src={resolveUrl(data.video.hlsUrl)}
            fallbackSrc={resolveUrl(data.video.hlsFallbackUrl ?? null)}
            onSourceFailed={() => reportRemoteMediaFailure(data.video.id)}
            poster={resolveUrl(data.video.thumbnailUrl)}
            title={data.video.title}
            channelName={data.video.channel.name}
            artworkUrl={resolveUrl(data.video.thumbnailUrl)}
            onFirstPlay={handleFirstPlay}
            tvPrimary
            castItem={castRef}
            partyVideoId={partyHere && partyCapable ? data.video.id : null}
            paused={sensitiveGate || saveOpen}
            onEnded={() => {
              // Watch Party: weiter geht es nur beim Gastgeber, alle folgen ihm
              if (partyHere && !isPartyHost()) return;
              goNext();
            }}
            onNext={goNext}
            onPrevious={goPrevious}
            {hasNext}
            hasPrevious={listPrev !== null || watchNav.hasPrev}
            resumeKey={`remote-${data.video.id}`}
            portrait={data.video.isShort}
            mediaSession={!data.video.isShort}
            {chapters}
            bind:currentTime={playerTime}
            bind:theater
          />
        {:else}
          <div class="border-line bg-surface-2 rounded-2xl border p-6 text-sm">
            <p class="font-medium">{t('watch.remoteNoStream')}</p>
            <p class="mt-1 text-zinc-400">
              {t('watch.remoteWatchAtSource')}
              <a
                href={data.video.watchUrl}
                target="_blank"
                rel="noopener"
                class="text-accent-text break-all hover:underline"
              >
                {data.video.watchUrl}
              </a>
            </p>
          </div>
        {/if}
        {#if sensitiveGate && !casting}
          <SensitiveGate type="other" onConfirm={() => (sensitiveConfirmed = true)} />
        {/if}
      </div>
    {/key}

    <span
      class="border-line bg-surface-2 mt-4 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs text-zinc-300"
    >
      <svg
        class="h-3.5 w-3.5 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
      </svg>
      {t('watch.federatedFrom', { domain })}
    </span>

    <h1 class="mt-2 text-xl font-bold">{data.video.title}</h1>
    <p class="mt-1 text-sm text-zinc-400">
      {data.video.views === 0
        ? t('watch.noViews')
        : t('watch.viewsCount', { views: formatViews(data.video.views) })}
      ·
      <span use:tooltip={formatExactDateTime(data.video.publishedAt)}>
        {formatRelativeTime(data.video.publishedAt)}
      </span>
    </p>

    <div class="mt-3 flex flex-wrap items-center gap-3">
      <a
        href="/remote-channel/{data.video.channel.id}"
        class="group flex min-w-0 items-center gap-3"
      >
        <LiveAvatar
          avatarUrl={data.video.channel.avatarUrl}
          name={data.video.channel.name}
          pill={false}
          size="h-10 w-10"
        />
        <div class="min-w-0">
          <p class="truncate text-sm font-semibold transition-colors group-hover:text-zinc-50">
            {data.video.channel.name}
          </p>
          <p class="truncate text-xs text-zinc-400">{remoteChannelHandle(data.video)}</p>
        </div>
      </a>

      <!-- max-w-full: sonst wird die Zeile (shrink-0) auf dem Handy breiter als der
         Bildschirm, statt umzubrechen -->
      <div class="ml-auto flex max-w-full shrink-0 flex-wrap items-center gap-2">
        <!-- Like/Dislike-Pille — Reaktion wird an die Origin-Instanz föderiert -->
        <div class="bg-surface-3 flex items-stretch overflow-hidden rounded-full">
          <button
            type="button"
            onclick={() => react('like')}
            aria-pressed={myReaction === 'like'}
            use:tooltip={t('watch.likeFederated')}
            class="hover:bg-line flex items-center gap-1.5 py-1.5 pr-3 pl-3.5 text-sm font-semibold transition-colors {myReaction ===
            'like'
              ? 'text-accent-text'
              : ''}"
          >
            <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
              <path
                d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.58 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.72v-2.01z"
              />
            </svg>
            <span class="sr-only">{t('watch.like')}</span>
            <span class="tabular-nums">{formatViews(likes)}</span>
          </button>
          <div class="bg-line my-1.5 w-px shrink-0"></div>
          <button
            type="button"
            onclick={() => react('dislike')}
            aria-pressed={myReaction === 'dislike'}
            use:tooltip={t('watch.dislikeFederated')}
            class="hover:bg-line flex items-center gap-1.5 py-1.5 pr-3.5 pl-3 text-sm font-semibold transition-colors {myReaction ===
            'dislike'
              ? 'text-accent-text'
              : ''}"
          >
            <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
              <path
                d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.72v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.58-6.59c.37-.36.59-.86.59-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z"
              />
            </svg>
            <span class="sr-only">{t('watch.dislike')}</span>
            <span class="tabular-nums">{formatViews(dislikes)}</span>
          </button>
        </div>

        {#if data.user && partyCapable && !casting}
          <PartyButton
            kind="remote"
            videoId={data.video.id}
            loggedIn
            position={() => playerTime}
            playing={() => player?.isPlaying?.() ?? false}
          />
        {/if}

        <button
          type="button"
          onclick={shareVideo}
          use:tooltip={t('watch.share')}
          aria-label={t('watch.share')}
          class="bg-surface-3 hover:bg-line flex items-center gap-1.5 rounded-full p-2 text-sm font-semibold transition-colors sm:py-1.5 sm:pr-3.5 sm:pl-3"
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path
              d="M13.5 9.2V5.4a.7.7 0 0 1 1.2-.5l6.6 6.3a.7.7 0 0 1 0 1l-6.6 6.4a.7.7 0 0 1-1.2-.5v-3.9c-4.5 0-7.6 1.4-10 4.5.8-4.8 3.9-9.1 10-9.5z"
            />
          </svg>
          <span class="hidden sm:inline">{t('watch.share')}</span>
        </button>

        <button
          type="button"
          onclick={openSaveDialog}
          use:tooltip={t('watch.saveToPlaylist')}
          aria-label={t('watch.saveToPlaylist')}
          class="bg-surface-3 hover:bg-line flex items-center gap-1.5 rounded-full p-2 text-sm font-semibold transition-colors sm:py-1.5 sm:pr-3.5 sm:pl-3"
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
          <span class="hidden sm:inline">{t('common.save')}</span>
        </button>

        <a
          href={data.video.watchUrl}
          target="_blank"
          rel="noopener"
          class="border-line hover:bg-surface-3 shrink-0 rounded-full border px-4 py-2 text-sm font-semibold transition-colors"
        >
          {t('watch.viewOnOrigin')}
        </a>
      </div>
    </div>

    {#if partyHere && !wide}
      <div class="mt-4">
        <PartyPanel videoTitle={data.video.title} />
      </div>
    {/if}

    <!-- Liste (schmal und im Kinomodus) unter der Aktionszeile, wie auf der Watch-Seite -->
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

    <div class="border-line bg-surface-2 mt-4 rounded-xl border p-4 text-sm">
      {#if data.video.description}
        <!-- Siehe Watch-Seite: eingeklappt für die Fernbedienung gesperrt, sonst
           scrollt der abgeschnittene Kasten beim Fokussieren in sich. -->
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
    </div>

    <div class="mt-6">
      <RemoteCommentSection
        remoteVideoId={data.video.id}
        user={data.user}
        initialTotal={data.video.commentsCount}
        {domain}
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
        <PartyPanel videoTitle={data.video.title} />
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

    <!-- Weitere Videos: Chips, Shorts-Reihe, Liste (wie auf der Watch-Seite) -->
    <RelatedVideos
      filters={relatedFilters}
      active={relatedFilter}
      onSelect={setRelatedFilter}
      items={relatedItems}
      {theater}
    />
  </aside>
</div>

<SaveToPlaylistDialog videoId={data.video.id} kind="remote" bind:open={saveOpen} />
