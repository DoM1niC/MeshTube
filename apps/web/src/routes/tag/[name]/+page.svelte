<script lang="ts">
  import { apiFetch } from '$lib/api';
  import { t } from '$lib/i18n/index.svelte';
  import type { PublicVideo } from '@meshtube/shared';
  import VideoCard from '$lib/components/VideoCard.svelte';
  import { instanceName } from '$lib/instance.svelte';

  let { data } = $props();

  // Nachgeladene Seiten pro Tag-Name halten, damit ein Tag-Wechsel sauber zurücksetzt
  let extra = $state<{ name: string; videos: PublicVideo[]; cursor: number | null | undefined }>({
    name: '',
    videos: [],
    cursor: undefined,
  });
  let loadingMore = $state(false);
  let sentinel = $state<HTMLDivElement>();

  const videos = $derived(
    extra.name === data.name ? [...data.videos, ...extra.videos] : data.videos,
  );
  const nextCursor = $derived(
    extra.name === data.name && extra.cursor !== undefined ? extra.cursor : data.nextCursor,
  );

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    const name = data.name;
    try {
      const res = await apiFetch(
        `/api/v1/tags/${encodeURIComponent(name)}/videos?cursor=${nextCursor}`,
      );
      if (!res.ok) {
        extra = { name, videos: extra.name === name ? extra.videos : [], cursor: null };
        return;
      }
      const page = (await res.json()) as { items: PublicVideo[]; nextCursor: number | null };
      extra = {
        name,
        videos: [...(extra.name === name ? extra.videos : []), ...page.items],
        cursor: page.nextCursor,
      };
    } catch {
      extra = { name, videos: extra.name === name ? extra.videos : [], cursor: null };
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

  // Link-Vorschau (Open Graph)
  const ogDescription = $derived(
    t('meta.tagDescription', { tag: data.name, instance: instanceName() }),
  );
</script>

<svelte:head>
  <title>#{data.name} — {instanceName()}</title>
  <meta name="description" content={ogDescription} />
  <meta property="og:type" content="website" />
  <meta property="og:title" content={`#${data.name}`} />
  <meta property="og:description" content={ogDescription} />
  <meta property="og:site_name" content={instanceName()} />
  <meta property="og:url" content={`${data.origin}/tag/${encodeURIComponent(data.name)}`} />
  <!-- Bewusst das Instanz-Logo statt eines der gelisteten Videos: welches
       Video oben steht, wechselt mit jedem Upload — die Vorschau würde bei den
       Crawlern trotzdem auf dem ersten Stand einfrieren. -->
  <meta property="og:image" content={`${data.origin}/og-image.png`} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={`#${data.name}`} />
  <meta name="twitter:description" content={ogDescription} />
  <meta name="twitter:image" content={`${data.origin}/og-image.png`} />
</svelte:head>

<h1 class="mb-6 text-xl font-bold">#{data.name}</h1>

{#if videos.length === 0}
  <p class="py-16 text-center text-sm text-zinc-500">{t('feed.noTagVideos')}</p>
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
