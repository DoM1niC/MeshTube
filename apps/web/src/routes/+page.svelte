<script lang="ts">
  import { apiFetch } from '$lib/api';
  import type { PublicVideo } from '@meshtube/shared';
  import HorizontalScroller from '$lib/components/HorizontalScroller.svelte';
  import ShortCard from '$lib/components/ShortCard.svelte';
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
      const res = await apiFetch(`/api/v1/videos/feed?type=video&cursor=${nextCursor}`);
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
    <HorizontalScroller fit>
      {#each data.shorts as short (short.id)}
        <div>
          <ShortCard video={short} fluid />
        </div>
      {/each}
    </HorizontalScroller>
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
  <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
    <svg
      class="text-accent h-5 w-5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
      <path d="M10 9.2v5.6l5-2.8z" fill="currentColor" stroke="none" />
    </svg>
    Videos
  </h2>
  <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
    {#each videos as video (video.id)}
      <VideoCard {video} />
    {/each}
    {#if loadingMore}
      {#each Array(4) as _, i (i)}
        <div>
          <div class="bg-surface-3 shimmer aspect-video rounded-xl"></div>
          <div class="mt-3 flex gap-3">
            <div class="bg-surface-3 shimmer h-9 w-9 shrink-0 rounded-full"></div>
            <div class="w-full space-y-2">
              <div class="bg-surface-3 shimmer h-3.5 w-4/5 rounded"></div>
              <div class="bg-surface-3 shimmer h-3 w-1/2 rounded"></div>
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
