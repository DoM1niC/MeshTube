<script lang="ts">
  // Fernbedienung am Handy: ersetzt auf Watch-, Remote- und Live-Seite den
  // Player, solange ein Fernseher verbunden ist (YouTube-Verhalten — das Video
  // läuft dort, hier bleiben Titel, Kommentare und die Knöpfe).
  //
  // Läuft auf dem Fernseher gerade genau das Element dieser Seite, gibt es die
  // volle Steuerung; sonst den Knopf „Auf <Fernseher> abspielen".
  import { onMount } from 'svelte';
  import type { CastItem } from '@meshtube/shared';
  import { resolveUrl } from '#lib/api.ts';
  import { castItemPath, sameCastRef } from '#lib/cast/common.ts';
  import {
    cast,
    castCommand,
    castLoad,
    castPosition,
    castShowing,
    endCastSession,
  } from '#lib/cast/sender.svelte.ts';
  import CastIcon from '#lib/components/CastIcon.svelte';
  import { formatDuration } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let {
    item,
    poster = null,
    onPlayHere,
  }: {
    /** Inhalt DIESER Seite */
    item: CastItem;
    /** Bereits aufgelöstes Vorschaubild (sonst das des Elements) */
    poster?: string | null;
    /** „Auf diesem Gerät ansehen": Seite übernimmt ab `position` selbst */
    onPlayHere?: (position: number) => void;
  } = $props();

  const session = $derived(cast.session);
  const tvState = $derived(session?.state ?? null);
  const showing = $derived(castShowing(item));
  // Genau DIESES Element: ein anderes, gerade gestartetes Video (Karte
  // angetippt) soll hier nicht „Wird geladen" anzeigen
  const onTv = $derived(sameCastRef(tvState?.item, item));
  const loadingHere = $derived(
    sameCastRef(session?.loading, item) || (onTv && tvState?.status === 'loading'),
  );
  const failedHere = $derived(onTv && tvState?.status === 'error');
  const controllable = $derived(
    showing && !!tvState && !loadingHere && !failedHere && !!session?.online,
  );
  const isLive = $derived(item.kind === 'live');
  const image = $derived(poster ?? resolveUrl(item.thumbnailUrl));

  // Solange die große Fernbedienung zu sehen ist, braucht es die Leiste unten
  // nicht. onMount statt $effect: Lesen UND Schreiben desselben Zählers in
  // einem Effekt würde ihn endlos neu auslösen.
  onMount(() => {
    cast.remotesVisible++;
    return () => {
      cast.remotesVisible--;
    };
  });

  // Position am Fernseher, während der Wiedergabe mehrmals je Sekunde
  // hochgerechnet (der Fernseher selbst meldet nur alle paar Sekunden).
  let now = $state(performance.now());
  $effect(() => {
    if (tvState?.status !== 'playing') return;
    const timer = setInterval(() => (now = performance.now()), 250);
    return () => clearInterval(timer);
  });
  const position = $derived(session ? castPosition(session, now) : 0);
  const duration = $derived(tvState?.duration ?? 0);

  // Zeitleiste: Beim Ziehen die eigene Position zeigen, erst beim Loslassen springen
  let dragValue = $state<number | null>(null);
  const shownPosition = $derived(dragValue ?? position);

  function togglePlay() {
    if (!tvState) return;
    castCommand({ action: tvState.status === 'playing' ? 'pause' : 'play' });
  }

  function playHere() {
    const at = showing ? position : 0;
    endCastSession();
    onPlayHere?.(at);
  }

  // Was läuft sonst gerade dort? (für den Hinweis über dem Startknopf)
  const otherTitle = $derived(
    tvState?.item && !showing && tvState.status !== 'idle'
      ? tvState.item.restricted
        ? null
        : tvState.item.title
      : null,
  );
</script>

{#if session}
  <div
    class="relative aspect-video w-full overflow-hidden rounded-2xl bg-black text-white"
    data-cast-remote
  >
    {#if image}
      <img
        src={image}
        alt=""
        class="absolute inset-0 h-full w-full object-cover opacity-35"
        decoding="async"
      />
    {/if}
    <div class="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/50"></div>

    <!-- oben rechts: hier weiterschauen / trennen -->
    <div class="absolute top-2 right-2 z-10 flex items-center gap-1.5">
      {#if onPlayHere}
        <button
          type="button"
          onclick={playHere}
          class="flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-xs font-semibold backdrop-blur hover:bg-black/75"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <rect x="7" y="2.5" width="10" height="19" rx="2" />
            <path stroke-linecap="round" d="M11 18.5h2" />
          </svg>
          <span class="max-sm:hidden">{t('cast.playHere')}</span>
        </button>
      {/if}
      <button
        type="button"
        onclick={() => endCastSession()}
        aria-label={t('cast.disconnect')}
        use:tooltip={t('cast.disconnect')}
        class="rounded-full bg-black/55 p-1.5 backdrop-blur hover:bg-black/75"
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>

    <!-- Mitte: Status -->
    <div
      class="absolute inset-x-0 top-0 bottom-16 flex flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <CastIcon connected class="text-accent-text h-9 w-9 drop-shadow" />
      {#if !session.ready}
        <p class="text-sm font-medium">{t('cast.connecting')}</p>
      {:else if !session.online}
        <p class="text-sm font-medium">{t('cast.offline')}</p>
        <p class="max-w-sm text-xs text-zinc-300">{t('cast.offlineHint')}</p>
      {:else if failedHere}
        <p class="max-w-sm text-sm font-medium">
          {tvState?.error === 'NOT_AVAILABLE' ? t('cast.errorTvNoAccess') : t('cast.errorPlayback')}
        </p>
      {:else if loadingHere}
        <p class="flex items-center gap-2 text-sm font-medium">
          <span class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
          ></span>
          {t('cast.loadingOnTv', { name: session.name })}
        </p>
      {:else if onTv && tvState?.error === 'CONFIRM_ON_TV'}
        <p class="max-w-sm text-sm font-medium">{t('cast.confirmOnTv')}</p>
      {:else if showing}
        <p class="text-sm font-medium">{t('cast.playingOn', { name: session.name })}</p>
      {:else}
        <p class="max-w-sm text-sm text-zinc-200">
          {#if otherTitle}
            {t('cast.tvBusy', { name: session.name, title: otherTitle })}
          {:else if tvState?.item?.restricted}
            {t('cast.tvBusyRestricted', { name: session.name })}
          {:else}
            {t('cast.tvIdle', { name: session.name })}
          {/if}
        </p>
        <button
          type="button"
          onclick={() => castLoad({ kind: item.kind, id: item.id })}
          class="bg-accent hover:bg-accent-hover mt-1 flex items-center gap-2 rounded-full px-5 py-2 text-sm font-semibold text-white shadow-lg"
        >
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5.5v13l11-6.5z" />
          </svg>
          {t('cast.playOnTv', { name: session.name })}
        </button>
      {/if}
    </div>

    <!-- unten: Steuerung (nur wenn dort genau dieses Element läuft) -->
    {#if controllable && tvState}
      <div class="absolute inset-x-0 bottom-0 z-10 px-3 pb-2">
        {#if isLive}
          <div class="mb-1 flex items-center gap-2 px-1">
            <span
              class="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold tracking-wide uppercase"
              >{t('nav.live')}</span
            >
          </div>
        {:else if tvState.canSeek && duration > 0}
          <input
            type="range"
            min="0"
            max={Math.max(1, Math.floor(duration))}
            step="1"
            value={Math.floor(shownPosition)}
            oninput={(event) => (dragValue = Number(event.currentTarget.value))}
            onchange={(event) => {
              const time = Number(event.currentTarget.value);
              dragValue = null;
              castCommand({ action: 'seek', time });
            }}
            aria-label={t('player.progress')}
            class="accent-accent h-1 w-full cursor-pointer"
          />
        {/if}
        <div class="mt-1 flex items-center gap-0.5">
          {#if tvState.canPrevious}
            <button
              type="button"
              onclick={() => castCommand({ action: 'previous' })}
              aria-label={t('player.previousVideo')}
              class="rounded-full p-2 hover:bg-white/10"
            >
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M6 5v14H4V5zM20 5 9 12l11 7z" />
              </svg>
            </button>
          {/if}
          {#if tvState.canSeek}
            <button
              type="button"
              onclick={() => castCommand({ action: 'skip', seconds: -10 })}
              aria-label={t('player.seekBack')}
              class="rounded-full p-2 hover:bg-white/10"
            >
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" d="M12 4.5A7.5 7.5 0 1 1 4.5 12" />
                <path stroke-linecap="round" d="M12 1.5 8.5 4.5 12 7.5" />
                <text
                  x="12"
                  y="15.5"
                  text-anchor="middle"
                  font-size="7.5"
                  font-weight="700"
                  fill="currentColor"
                  stroke="none">10</text
                >
              </svg>
            </button>
          {/if}
          <button
            type="button"
            onclick={togglePlay}
            aria-label={tvState.status === 'playing' ? t('player.pause') : t('player.play')}
            class="bg-accent hover:bg-accent-hover mx-1 flex h-11 w-11 items-center justify-center rounded-full text-white shadow"
          >
            {#if tvState.status === 'playing'}
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
              </svg>
            {:else}
              <svg class="ml-0.5 h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M8 5.5v13l11-6.5z" />
              </svg>
            {/if}
          </button>
          {#if tvState.canSeek}
            <button
              type="button"
              onclick={() => castCommand({ action: 'skip', seconds: 10 })}
              aria-label={t('player.seekForward')}
              class="rounded-full p-2 hover:bg-white/10"
            >
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" d="M12 4.5a7.5 7.5 0 1 0 7.5 7.5" />
                <path stroke-linecap="round" d="m12 1.5 3.5 3L12 7.5" />
                <text
                  x="12"
                  y="15.5"
                  text-anchor="middle"
                  font-size="7.5"
                  font-weight="700"
                  fill="currentColor"
                  stroke="none">10</text
                >
              </svg>
            </button>
          {/if}
          {#if tvState.canNext}
            <button
              type="button"
              onclick={() => castCommand({ action: 'next' })}
              aria-label={t('player.nextVideo')}
              class="rounded-full p-2 hover:bg-white/10"
            >
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M18 5v14h2V5zM4 5l11 7L4 19z" />
              </svg>
            </button>
          {/if}
          {#if !isLive && duration > 0}
            <span class="ml-1 text-xs whitespace-nowrap text-zinc-200 tabular-nums max-sm:hidden">
              {formatDuration(shownPosition)} / {formatDuration(duration)}
            </span>
          {/if}

          <div class="ml-auto flex items-center gap-1">
            <button
              type="button"
              onclick={() => castCommand({ action: 'mute', muted: !tvState.muted })}
              aria-label={tvState.muted ? t('player.unmute') : t('player.mute')}
              class="rounded-full p-2 hover:bg-white/10"
            >
              {#if tvState.muted || tvState.volume === 0}
                <svg
                  class="h-5 w-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path stroke-linejoin="round" d="M11 5 6 9H3v6h3l5 4z" />
                  <path stroke-linecap="round" d="m16 9 5 6m0-6-5 6" />
                </svg>
              {:else}
                <svg
                  class="h-5 w-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path stroke-linejoin="round" d="M11 5 6 9H3v6h3l5 4z" />
                  <path stroke-linecap="round" d="M15.5 8.5a5 5 0 0 1 0 7" />
                  <path stroke-linecap="round" d="M18.5 6a9 9 0 0 1 0 12" />
                </svg>
              {/if}
            </button>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={tvState.muted ? 0 : tvState.volume}
              onchange={(event) =>
                castCommand({ action: 'volume', volume: Number(event.currentTarget.value) })}
              aria-label={t('player.volume')}
              class="accent-accent h-1 w-16 cursor-pointer sm:w-24"
            />
            <button
              type="button"
              onclick={() => castCommand({ action: 'stop' })}
              aria-label={t('cast.stop')}
              use:tooltip={t('cast.stop')}
              class="rounded-full p-2 hover:bg-white/10"
            >
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="6" width="12" height="12" rx="1.5" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    {/if}
  </div>

  <!-- Warteschlange am Fernseher (nur Videos, die dieses Konto sehen darf) -->
  {#if tvState && tvState.queue.length > 0}
    <div class="border-line bg-surface-2/60 mt-3 rounded-xl border p-3">
      <div class="mb-2 flex items-center justify-between gap-2">
        <p class="text-sm font-semibold">
          {t('cast.queueTitle')} · {tvState.queue.length}
        </p>
        <button
          type="button"
          onclick={() => castCommand({ action: 'clearQueue' })}
          class="text-xs font-medium text-zinc-400 hover:text-red-400"
        >
          {t('cast.queueClear')}
        </button>
      </div>
      <ul class="flex flex-col gap-1">
        {#each tvState.queue as entry (entry.id)}
          <li class="flex items-center gap-3">
            <a href={castItemPath(entry)} class="flex min-w-0 flex-1 items-center gap-3">
              <span class="bg-surface-3 aspect-video w-24 shrink-0 overflow-hidden rounded-md">
                {#if entry.thumbnailUrl}
                  <img
                    src={thumbUrl(entry.thumbnailUrl)}
                    alt=""
                    class="h-full w-full object-cover"
                    decoding="async"
                  />
                {/if}
              </span>
              <span class="min-w-0">
                <span class="line-clamp-2 text-sm font-medium">{entry.title}</span>
                <span class="block truncate text-xs text-zinc-400">{entry.channelName}</span>
              </span>
            </a>
            <button
              type="button"
              onclick={() => castCommand({ action: 'dequeue', id: entry.id })}
              aria-label={t('cast.queueRemove')}
              class="hover:bg-surface-3 shrink-0 rounded-full p-2 text-zinc-400"
            >
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
{/if}
