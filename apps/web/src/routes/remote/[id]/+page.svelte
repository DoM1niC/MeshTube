<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { afterNavigate, goto, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { cast, castLoad, castShowing, setCastPageItem } from '$lib/cast/sender.svelte';
  import CastRemote from '$lib/components/CastRemote.svelte';
  import { parseChaptersFromDescription } from '$lib/chapters';
  import LiveAvatar from '$lib/components/LiveAvatar.svelte';
  import PartyButton from '$lib/components/PartyButton.svelte';
  import PartyPanel from '$lib/components/PartyPanel.svelte';
  import Player from '$lib/components/Player.svelte';
  import RemoteCommentSection from '$lib/components/RemoteCommentSection.svelte';
  import SensitiveGate from '$lib/components/SensitiveGate.svelte';
  import ShortPlayer from '$lib/components/ShortPlayer.svelte';
  import { descriptionText } from '$lib/emoji';
  import { needsConfirmation } from '$lib/sensitive.svelte';
  import { formatExactDateTime, formatRelativeTime, formatViews } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import {
    remoteChannelHandle,
    remoteVideoDomain,
    reportRemoteMediaFailure,
    type RemoteVideo,
  } from '$lib/subscriptions';
  import { tooltip } from '$lib/tooltip';
  import { toast } from '$lib/ui.svelte';
  import { recordWatch, watchNav, watchUrl } from '$lib/watchNav.svelte';
  import { untrack } from 'svelte';
  import { instanceName } from '$lib/instance.svelte';
  import { isPartyHost, isPartyVideo, party, partyPageNavigated } from '$lib/party/party.svelte';

  let { data } = $props();

  // Auf dem Fernseher abspielen — wie auf der Watch-Seite: Verbunden ⇒ die
  // Fernbedienung statt des Players, Antippen startet am Fernseher.
  const castRef = $derived({ kind: 'remote' as const, id: data.video.id });
  const casting = $derived(cast.session !== null && !!data.video.hlsUrl);
  afterNavigate((nav) => {
    if (nav.type !== 'link' && nav.type !== 'goto') return;
    if (!cast.session || !data.video.hlsUrl || castShowing(castRef)) return;
    castLoad(castRef);
  });
  $effect(() => {
    if (!data.video.hlsUrl) return;
    return setCastPageItem(castRef);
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
    const url = new URL(page.url);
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

  // ⏮/⏭ (+ Autoplay): „Vor" bevorzugt den Verlauf-Vorwärts, sonst das nächste
  // Kanal-Video. „Zurück" → vorheriges Video im Verlauf (lokal oder remote).
  const hasNext = $derived(watchNav.forward !== null || nextSibling !== null);
  function goNext() {
    const fwd = watchNav.forward;
    if (fwd) void goto(watchUrl(fwd));
    else if (nextSibling) void goto(`/remote/${nextSibling.id}`);
  }
  function goPrevious() {
    const prev = watchNav.prev;
    if (prev) void goto(watchUrl(prev));
  }

  let descriptionExpanded = $state(false);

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
  let likes = $state(data.video.likesCount);
  let dislikes = $state(data.video.dislikesCount);
  let myReaction = $state<Reaction>(null);
  let reactionBusy = false;

  $effect(() => {
    const id = data.video.id;
    likes = data.video.likesCount;
    dislikes = data.video.dislikesCount;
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
      await goto('/login');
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

<div class="mx-auto max-w-5xl">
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
          showTheaterButton={false}
          onFirstPlay={handleFirstPlay}
          tvPrimary
          castItem={castRef}
          partyVideoId={partyHere && partyCapable ? data.video.id : null}
          paused={sensitiveGate}
          onEnded={() => {
            // Watch Party: weiter geht es nur beim Gastgeber, alle folgen ihm
            if (partyHere && !isPartyHost()) return;
            goNext();
          }}
          onNext={goNext}
          onPrevious={goPrevious}
          {hasNext}
          hasPrevious={watchNav.hasPrev}
          resumeKey={`remote-${data.video.id}`}
          portrait={data.video.isShort}
          mediaSession={!data.video.isShort}
          {chapters}
          bind:currentTime={playerTime}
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
              class="text-accent break-all hover:underline"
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
    <a href="/remote-channel/{data.video.channel.id}" class="group flex min-w-0 items-center gap-3">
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
          aria-label={t('watch.like')}
          use:tooltip={t('watch.likeFederated')}
          class="hover:bg-line flex items-center gap-1.5 py-1.5 pr-3 pl-3.5 text-sm font-semibold transition-colors {myReaction ===
          'like'
            ? 'text-accent'
            : ''}"
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path
              d="M1 21h4V9H1v12zm22-11c0-1.1-.9-2-2-2h-6.31l.95-4.57.03-.32c0-.41-.17-.79-.44-1.06L14.17 1 7.58 7.59C7.22 7.95 7 8.45 7 9v10c0 1.1.9 2 2 2h9c.83 0 1.54-.5 1.84-1.22l3.02-7.05c.09-.23.14-.47.14-.72v-2.01z"
            />
          </svg>
          <span class="tabular-nums">{formatViews(likes)}</span>
        </button>
        <div class="bg-line my-1.5 w-px shrink-0"></div>
        <button
          type="button"
          onclick={() => react('dislike')}
          aria-pressed={myReaction === 'dislike'}
          aria-label={t('watch.dislike')}
          use:tooltip={t('watch.dislikeFederated')}
          class="hover:bg-line flex items-center gap-1.5 py-1.5 pr-3.5 pl-3 text-sm font-semibold transition-colors {myReaction ===
          'dislike'
            ? 'text-accent'
            : ''}"
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path
              d="M15 3H6c-.83 0-1.54.5-1.84 1.22l-3.02 7.05c-.09.23-.14.47-.14.72v2c0 1.1.9 2 2 2h6.31l-.95 4.57-.03.32c0 .41.17.79.44 1.06L9.83 23l6.58-6.59c.37-.36.59-.86.59-1.41V5c0-1.1-.9-2-2-2zm4 0v12h4V3h-4z"
            />
          </svg>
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

  {#if partyHere}
    <div class="mt-4">
      <PartyPanel videoTitle={data.video.title} />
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
