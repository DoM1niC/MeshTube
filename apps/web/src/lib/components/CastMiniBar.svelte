<script lang="ts">
  // Leiste „Läuft auf <Fernseher>" am unteren Rand (Handy/Browser), solange
  // eine Verbindung besteht — wie YouTubes Mini-Fernbedienung. Ausgeblendet
  // dort, wo die große Fernbedienung ohnehin im Bild ist (Seite des laufenden
  // Elements), im Shorts-Feed (volle Höhe) und neben einem lokalen Miniplayer.
  import { fly } from 'svelte/transition';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { castItemPath } from '#lib/cast/common.ts';
  import { cast, castCommand, castPosition, endCastSession } from '#lib/cast/sender.svelte.ts';
  import CastIcon from '#lib/components/CastIcon.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { mini } from '#lib/miniplayer.svelte.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  const session = $derived(cast.session);
  const tvState = $derived(session?.state ?? null);
  const item = $derived(tvState && tvState.status !== 'idle' ? tvState.item : null);
  const itemPath = $derived(item && !item.restricted ? castItemPath(item) : null);

  const hidden = $derived(
    !session ||
      tv.active ||
      mini.active ||
      cast.remotesVisible > 0 ||
      page.url.pathname.startsWith('/shorts') ||
      (itemPath !== null && page.url.pathname === itemPath.split('?')[0]),
  );

  let now = $state(performance.now());
  $effect(() => {
    if (tvState?.status !== 'playing') return;
    const timer = setInterval(() => (now = performance.now()), 1000);
    return () => clearInterval(timer);
  });
  const progress = $derived(
    session && tvState && tvState.duration > 0
      ? Math.min(100, (castPosition(session, now) / tvState.duration) * 100)
      : 0,
  );

  const title = $derived.by(() => {
    if (!session) return '';
    if (!session.online) return t('cast.offline');
    if (item?.restricted) return t('cast.tvBusyRestricted', { name: session.name });
    if (item) return item.title;
    return t('cast.connectedTo', { name: session.name });
  });

  function open() {
    if (itemPath) void goto(itemPath);
  }
</script>

{#if !hidden && session}
  <div
    transition:fly={{ y: 24, duration: 180 }}
    class="border-line bg-surface-2/95 fixed inset-x-2 bottom-[calc(4.25rem+var(--mt-safe-bottom))] z-[45] overflow-hidden rounded-xl border shadow-2xl backdrop-blur sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-96"
    data-cast-minibar
  >
    {#if progress > 0}
      <div class="bg-line h-0.5 w-full">
        <div class="bg-accent h-full" style="width: {progress}%"></div>
      </div>
    {/if}
    <div class="flex items-center gap-3 p-2">
      <button
        type="button"
        onclick={open}
        disabled={!itemPath}
        class="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
        aria-label={t('cast.openRemote')}
      >
        <span
          class="bg-surface-3 relative flex aspect-video w-20 shrink-0 items-center justify-center overflow-hidden rounded-md"
        >
          {#if item?.thumbnailUrl}
            <img
              src={thumbUrl(item.thumbnailUrl)}
              alt=""
              class="h-full w-full object-cover"
              decoding="async"
            />
          {:else}
            <CastIcon connected class="text-accent-text h-6 w-6" />
          {/if}
        </span>
        <span class="min-w-0">
          <span class="line-clamp-1 text-sm font-semibold">{title}</span>
          <span class="flex items-center gap-1 truncate text-xs text-zinc-400">
            <CastIcon connected class="text-accent-text h-3.5 w-3.5 shrink-0" />
            <span class="truncate">{session.name}</span>
          </span>
        </span>
      </button>
      {#if item && tvState && session.online && tvState.status !== 'error'}
        <button
          type="button"
          onclick={() => castCommand({ action: tvState.status === 'playing' ? 'pause' : 'play' })}
          aria-label={tvState.status === 'playing' ? t('player.pause') : t('player.play')}
          class="hover:bg-surface-3 shrink-0 rounded-full p-2"
        >
          {#if tvState.status === 'playing'}
            <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
              <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
            </svg>
          {:else}
            <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
          {/if}
        </button>
      {/if}
      <button
        type="button"
        onclick={() => endCastSession()}
        aria-label={t('cast.disconnect')}
        class="hover:bg-surface-3 shrink-0 rounded-full p-2 text-zinc-400"
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
  </div>
{/if}
