<script lang="ts">
  import { apiFetch } from '$lib/api';
  import type { PublicVideo } from '@meshtube/shared';
  import type { PublicLiveStream } from '@meshtube/shared';
  import HorizontalScroller from '$lib/components/HorizontalScroller.svelte';
  import LiveCard from '$lib/components/LiveCard.svelte';
  import ShortCard from '$lib/components/ShortCard.svelte';
  import VideoCard from '$lib/components/VideoCard.svelte';

  let { data } = $props();

  // „Jetzt live"-Sektion in Echtzeit halten (Streams gehen offline/online) — alle 10 s,
  // ohne den Video-Grid + Infinite-Scroll zurückzusetzen.
  let liveStreams = $derived<PublicLiveStream[]>(data.liveStreams);
  $effect(() => {
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch('/api/v1/live/feed');
        if (res.ok) liveStreams = ((await res.json()) as { items: PublicLiveStream[] }).items;
      } catch {
        /* kurz nicht erreichbar */
      }
    }, 10000);
    return () => clearInterval(timer);
  });

  // Nachgeladene Seiten (Infinite Scroll) getrennt vom Load-Ergebnis halten,
  // damit ein invalidiertes `data` den Zustand sauber zurücksetzt.
  let extraVideos = $state<PublicVideo[]>([]);
  let cursorOverride = $state<number | null | undefined>(undefined);
  let loadingMore = $state(false);
  let sentinel = $state<HTMLDivElement>();

  const activeCategory = $derived(data.activeCategory ?? '');

  // Kategoriewechsel (neuer Query-Param) → Infinite-Scroll-Zustand zurücksetzen,
  // sonst blieben die Videos der vorigen Kategorie angehängt.
  $effect(() => {
    void data.activeCategory;
    extraVideos = [];
    cursorOverride = undefined;
  });

  const videos = $derived([...data.videos, ...extraVideos]);
  const nextCursor = $derived(cursorOverride === undefined ? data.nextCursor : cursorOverride);

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    try {
      const catParam = activeCategory ? `&category=${encodeURIComponent(activeCategory)}` : '';
      const res = await apiFetch(`/api/v1/videos/feed?type=video&cursor=${nextCursor}${catParam}`);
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

{#if data.categories.length > 0}
  <div
    class="mb-6 flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
  >
    <a
      href="/"
      class="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors {activeCategory ===
      ''
        ? 'bg-accent text-white'
        : 'bg-surface-3 hover:bg-line text-zinc-300'}"
    >
      Alle
    </a>
    {#each data.categories as category (category.id)}
      <a
        href="/?category={category.slug}"
        class="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors {activeCategory ===
        category.slug
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
      >
        {category.name}
      </a>
    {/each}
  </div>
{/if}

{#if !activeCategory && liveStreams.length > 0}
  <section class="mb-8">
    <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
      <span
        class="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-red-500 to-pink-600"
      >
        <svg class="h-4 w-4 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <path
            stroke-linecap="round"
            d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"
          />
        </svg>
      </span>
      Jetzt live
    </h2>
    <div class="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {#each liveStreams as stream (stream.id)}
        <LiveCard {stream} />
      {/each}
    </div>
  </section>
{/if}

{#if !activeCategory && data.shorts.length > 0}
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

{#if videos.length === 0 && activeCategory}
  <div class="py-24 text-center">
    <p class="mb-2 text-lg font-semibold">Keine Videos in dieser Kategorie.</p>
    <a href="/" class="text-accent text-sm hover:underline">Alle Videos anzeigen</a>
  </div>
{:else if videos.length === 0}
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
