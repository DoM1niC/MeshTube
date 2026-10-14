<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import type { PublicVideo } from '@meshtube/shared';
  import VideoCard from '#lib/components/VideoCard.svelte';
  import ShortCard from '#lib/components/ShortCard.svelte';
  import HorizontalScroller from '#lib/components/HorizontalScroller.svelte';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { playItemHref, type PlayContext } from '#lib/playContext.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';

  let { data } = $props();

  // Aus dem Tag abspielen: Watch-Seite bzw. Swipe-Feed spielen dann ALLE
  // Videos bzw. Shorts dieses Tags der Reihe nach (#lib/playContext)
  const tagCtx = $derived<PlayContext>({ kind: 'tag', name: data.name });
  // „Alle abspielen": ab dem neuesten Video — gibt es keine, ab dem neuesten Short
  const playAllHref = $derived.by(() => {
    const first = data.videos[0] ?? data.shorts[0];
    return first ? playItemHref(first, tagCtx) : null;
  });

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
        `/api/v1/tags/${encodeURIComponent(name)}/videos?type=video&cursor=${nextCursor}`,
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

<div class="mb-6 flex flex-wrap items-center gap-x-4 gap-y-3">
  <h1 class="min-w-0 text-xl font-bold break-words">#{data.name}</h1>
  {#if playAllHref}
    <a
      href={playAllHref}
      {...swipeFeedLink(playAllHref)}
      class="bg-accent hover:bg-accent-hover flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold text-white transition-colors"
    >
      <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="currentColor">
        <path d="M8 5.5v13l11-6.5z" />
      </svg>
      {t('playList.playAll')}
    </a>
  {/if}
</div>

{#if data.shorts.length > 0}
  <section class="mb-8">
    <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
      <svg class="text-accent-text h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
        <path d="M13 2 4.5 13.5h5L8 22l10.5-11.5h-5z" />
      </svg>
      {t('nav.shorts')}
    </h2>
    {#key data.name}
      <HorizontalScroller fit>
        {#each data.shorts as short (short.id)}
          <div>
            <ShortCard video={short} fluid context={tagCtx} />
          </div>
        {/each}
      </HorizontalScroller>
    {/key}
  </section>
{/if}

{#if videos.length === 0 && data.shorts.length === 0}
  <p class="py-16 text-center text-sm text-zinc-500">{t('feed.noTagVideos')}</p>
{:else if videos.length > 0}
  {#if data.shorts.length > 0}
    <h2 class="mb-3 text-lg font-bold">{t('feed.videos')}</h2>
  {/if}
  <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
    {#each videos as video (video.id)}
      <VideoCard {video} context={tagCtx} />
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
