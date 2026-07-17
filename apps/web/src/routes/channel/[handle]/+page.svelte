<script lang="ts">
  import { resolveUrl } from '$lib/api';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ShortCard from '$lib/components/ShortCard.svelte';
  import SubscribeButton from '$lib/components/SubscribeButton.svelte';
  import VideoCard from '$lib/components/VideoCard.svelte';
  import { formatDate, formatViews } from '$lib/format';
  import { openLightbox } from '$lib/ui.svelte';
  import type { ChannelSort } from './+page';

  let { data } = $props();

  let tab = $state<'videos' | 'shorts' | 'about'>('videos');

  // Abonnenten-Zähler: aus dem Load, Abo/Deabo passt live an (writable derived)
  let subscriberCount = $derived(data.channel.subscriberCount ?? 0);

  function subscriberLabel(count: number): string {
    if (count === 1) return '1 Abonnent';
    return `${formatViews(count)} Abonnenten`;
  }

  const longVideos = $derived(data.videos.filter((v) => !v.isShort));
  const shorts = $derived(data.videos.filter((v) => v.isShort));

  // Sortier-Chips (YT-Stil): Neueste / Beliebt / Älteste — serverseitig sortiert
  const sortOptions: [ChannelSort, string][] = [
    ['newest', 'Neueste'],
    ['popular', 'Beliebt'],
    ['oldest', 'Älteste'],
  ];

  function setSort(sort: ChannelSort) {
    const target = sort === 'newest' ? page.url.pathname : `${page.url.pathname}?sort=${sort}`;
    void goto(target, { noScroll: true, keepFocus: true });
  }
</script>

<svelte:head>
  <title>{data.channel.name} — MeshTube</title>
</svelte:head>

<!-- Banner -->
<div class="bg-surface-3 -mx-4 -mt-4 sm:mx-0 sm:mt-0 sm:rounded-2xl h-32 overflow-hidden sm:h-48">
  {#if data.channel.bannerUrl}
    <button
      type="button"
      onclick={() => openLightbox(data.channel.bannerUrl!, `Banner von ${data.channel.name}`)}
      class="h-full w-full cursor-zoom-in"
    >
      <img src={resolveUrl(data.channel.bannerUrl)} alt="" class="h-full w-full object-cover" />
    </button>
  {:else}
    <div
      class="from-accent/30 to-surface-2 h-full w-full bg-gradient-to-br via-purple-900/30"
    ></div>
  {/if}
</div>

<div class="mt-4 flex items-center gap-4 sm:mt-6">
  <div
    class="border-surface h-20 w-20 shrink-0 overflow-hidden rounded-full border-4 sm:h-28 sm:w-28"
  >
    {#if data.channel.avatarUrl}
      <button
        type="button"
        onclick={() => openLightbox(data.channel.avatarUrl!, data.channel.name, true)}
        class="h-full w-full cursor-zoom-in"
      >
        <img
          src={resolveUrl(data.channel.avatarUrl)}
          alt={data.channel.name}
          class="h-full w-full object-cover"
        />
      </button>
    {:else}
      <div
        class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-3xl font-bold text-white"
      >
        {data.channel.name.slice(0, 1).toUpperCase()}
      </div>
    {/if}
  </div>
  <div class="min-w-0">
    <h1 class="truncate text-xl font-bold sm:text-2xl">{data.channel.name}</h1>
    <p class="text-sm text-zinc-400">
      @{data.channel.handle}
      · {subscriberLabel(subscriberCount)}
      {#if data.channel.videoCount !== undefined}
        · {data.channel.videoCount}
        {data.channel.videoCount === 1 ? 'Video' : 'Videos'}
      {/if}
    </p>
  </div>
  <div class="ml-auto shrink-0">
    {#key data.channel.id}
      <SubscribeButton
        channelId={data.channel.id}
        loggedIn={data.user !== null}
        onSubscribedChange={(subscribed) => (subscriberCount += subscribed ? 1 : -1)}
      />
    {/key}
  </div>
</div>

<!-- Tabs -->
<div class="border-line mt-6 flex gap-6 border-b text-sm font-medium">
  {#each [['videos', 'Videos'], ['shorts', 'Shorts'], ['about', 'Über']] as [key, label] (key)}
    <button
      onclick={() => (tab = key as typeof tab)}
      class="-mb-px border-b-2 pb-2 transition-colors {tab === key
        ? 'border-accent text-zinc-100'
        : 'border-transparent text-zinc-400 hover:text-zinc-100'}"
    >
      {label}
    </button>
  {/each}
</div>

{#if tab !== 'about'}
  <div class="mt-4 flex gap-2">
    {#each sortOptions as [key, label] (key)}
      <button
        onclick={() => setSort(key)}
        class="rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors {data.sort === key
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
        aria-pressed={data.sort === key}
      >
        {label}
      </button>
    {/each}
  </div>
{/if}

<div class="mt-6">
  {#if tab === 'videos'}
    {#if longVideos.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">Noch keine Videos.</p>
    {:else}
      <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {#each longVideos as video (video.id)}
          <VideoCard {video} />
        {/each}
      </div>
    {/if}
  {:else if tab === 'shorts'}
    {#if shorts.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">Noch keine Shorts.</p>
    {:else}
      <div class="flex flex-wrap gap-4">
        {#each shorts as video (video.id)}
          <ShortCard {video} />
        {/each}
      </div>
    {/if}
  {:else}
    <div class="max-w-2xl space-y-4 text-sm">
      {#if data.channel.description}
        <p class="whitespace-pre-wrap">{data.channel.description}</p>
      {:else}
        <p class="text-zinc-500">Keine Beschreibung.</p>
      {/if}
      <p class="text-zinc-500">Kanal erstellt am {formatDate(data.channel.createdAt)}</p>
    </div>
  {/if}
</div>
