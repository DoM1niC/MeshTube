<script lang="ts">
  import type { PublicVideo } from '@meshtube/shared';
  import VideoCard from '$lib/components/VideoCard.svelte';

  let { data } = $props();

  // Nachgeladene Seiten (Infinite Scroll) getrennt vom Load-Ergebnis halten,
  // damit ein invalidiertes `data` den Zustand sauber zurücksetzt.
  let extraVideos = $state<PublicVideo[]>([]);
  let cursorOverride = $state<number | null | undefined>(undefined);
  let loadingMore = $state(false);
  let sentinel = $state<HTMLDivElement>();

  const videos = $derived([...data.videos, ...extraVideos]);
  const nextCursor = $derived(cursorOverride === undefined ? data.nextCursor : cursorOverride);

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    try {
      const res = await fetch(`/api/v1/videos/feed?type=video&cursor=${nextCursor}`);
      if (!res.ok) {
        cursorOverride = null;
        return;
      }
      const page = (await res.json()) as { items: PublicVideo[]; nextCursor: number | null };
      extraVideos = [...extraVideos, ...page.items];
      cursorOverride = page.nextCursor;
    } catch {
      cursorOverride = null;
    } finally {
      loadingMore = false;
    }
  }

  $effect(() => {
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { rootMargin: '400px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });
</script>

<svelte:head>
  <title>MeshTube</title>
  <meta name="description" content="MeshTube — dezentrale Videoplattform" />
</svelte:head>

{#if data.shorts.length > 0}
  <section class="mb-8">
    <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
      <svg class="text-accent h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
        <path d="M13 2 4.5 13.5h5L8 22l10.5-11.5h-5z" />
      </svg>
      Shorts
    </h2>
    <div class="flex gap-3 overflow-x-auto pb-2">
      {#each data.shorts as short (short.id)}
        <a href="/watch/{short.id}" class="group w-40 shrink-0">
          <div class="bg-surface-3 aspect-[9/16] overflow-hidden rounded-xl">
            {#if short.thumbnailUrl}
              <img
                src={short.thumbnailUrl}
                alt={short.title}
                loading="lazy"
                class="h-full w-full object-cover transition-transform group-hover:scale-105"
              />
            {:else}
              <div
                class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
              >
                <svg class="h-8 w-8 text-zinc-600" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5.5v13l11-6.5z" />
                </svg>
              </div>
            {/if}
          </div>
          <h3 class="mt-2 line-clamp-2 text-sm leading-snug font-semibold">{short.title}</h3>
        </a>
      {/each}
    </div>
  </section>
{/if}

{#if videos.length === 0}
  <div class="py-24 text-center">
    <p class="mb-2 text-lg font-semibold">Noch keine Videos — lade das erste hoch!</p>
    <p class="mb-6 text-sm text-zinc-400">
      Sobald Videos veröffentlicht sind, erscheinen sie hier.
    </p>
    <a
      href="/upload"
      class="bg-accent hover:bg-accent-hover inline-flex items-center gap-2 rounded-full px-5 py-2 text-sm font-medium text-white transition-colors"
    >
      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" d="M12 5v14M5 12h14" />
      </svg>
      Video hochladen
    </a>
  </div>
{:else}
  <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
    {#each videos as video (video.id)}
      <VideoCard {video} />
    {/each}
    {#if loadingMore}
      {#each Array(4) as _, i (i)}
        <div>
          <div class="bg-surface-3 aspect-video animate-pulse rounded-xl"></div>
          <div class="mt-3 flex gap-3">
            <div class="bg-surface-3 h-9 w-9 shrink-0 animate-pulse rounded-full"></div>
            <div class="w-full space-y-2">
              <div class="bg-surface-3 h-3.5 w-4/5 animate-pulse rounded"></div>
              <div class="bg-surface-3 h-3 w-1/2 animate-pulse rounded"></div>
            </div>
          </div>
        </div>
      {/each}
    {/if}
  </div>
  {#if nextCursor !== null}
    <div bind:this={sentinel} class="h-1"></div>
  {/if}
{/if}
