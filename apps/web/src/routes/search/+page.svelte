<script lang="ts">
  import { resolveUrl } from '$lib/api';
  import { goto } from '$app/navigation';
  import SearchBox from '$lib/components/SearchBox.svelte';
  import ShortCard from '$lib/components/ShortCard.svelte';
  import SubscribeButton from '$lib/components/SubscribeButton.svelte';
  import VideoCard from '$lib/components/VideoCard.svelte';
  import type { SearchType } from './+page';

  let { data } = $props();

  // Videos (Landscape) und Shorts (Portrait) getrennt darstellen
  const longVideos = $derived(data.items.filter((v) => !v.isShort));
  const shorts = $derived(data.items.filter((v) => v.isShort));

  const filters: [key: SearchType, label: string][] = [
    ['', 'Alle'],
    ['video', 'Videos'],
    ['short', 'Shorts'],
    ['channel', 'Kanäle'],
  ];

  function setType(type: SearchType) {
    const params = [`q=${encodeURIComponent(data.q)}`];
    if (type) params.push(`type=${type}`);
    void goto(`/search?${params.join('&')}`, { keepFocus: true, noScroll: true });
  }
</script>

<svelte:head>
  <title>Suche: {data.q} — MeshTube</title>
</svelte:head>

<!-- Mobil hat die Topbar kein Suchfeld — hier eines mit Vorschlägen anbieten -->
<div class="mb-4 sm:hidden">
  <SearchBox initialQuery={data.q} />
</div>

<h1 class="mb-4 flex items-center gap-2 text-xl font-bold">
  <svg
    class="text-accent h-6 w-6 shrink-0"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
  >
    <circle cx="11" cy="11" r="7" />
    <path stroke-linecap="round" d="m20 20-3.5-3.5" />
  </svg>
  <span class="min-w-0">
    {#if data.q}
      Suche: „{data.q}“
    {:else}
      Suche
    {/if}
  </span>
</h1>

<div class="mb-6 flex gap-2">
  {#each filters as [key, label] (key)}
    <button
      onclick={() => setType(key)}
      class="rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors {data.type === key
        ? 'bg-accent text-white'
        : 'bg-surface-3 hover:bg-line text-zinc-300'}"
    >
      {label}
    </button>
  {/each}
</div>

{#if !data.q}
  <p class="py-16 text-center text-sm text-zinc-500">Gib oben einen Suchbegriff ein.</p>
{:else if data.items.length === 0 && data.channels.length === 0}
  <p class="py-16 text-center text-sm text-zinc-500">Keine Ergebnisse für „{data.q}“.</p>
{:else}
  {#if data.channels.length > 0}
    <!-- Kanal-Treffer (YT-Stil: Avatar, Infos, Abonnieren) -->
    <section class="mb-8">
      {#if data.items.length > 0}
        <h2 class="mb-1 flex items-center gap-1.5 text-base font-bold">
          <svg
            class="text-accent h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <circle cx="12" cy="8" r="4" />
            <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
          </svg>
          Kanäle
        </h2>
      {/if}
      <div class="divide-line divide-y">
        {#each data.channels as channel (channel.id)}
          <div class="flex items-center gap-4 py-4 sm:gap-6">
            <a href="/channel/@{channel.handle}" class="shrink-0">
              <div class="h-20 w-20 overflow-hidden rounded-full sm:h-28 sm:w-28">
                {#if channel.avatarUrl}
                  <img
                    src={resolveUrl(channel.avatarUrl)}
                    alt={channel.name}
                    class="h-full w-full object-cover"
                  />
                {:else}
                  <div
                    class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-2xl font-bold text-white"
                  >
                    {channel.name.slice(0, 1).toUpperCase()}
                  </div>
                {/if}
              </div>
            </a>
            <a href="/channel/@{channel.handle}" class="min-w-0 flex-1">
              <h3 class="truncate text-base font-semibold">{channel.name}</h3>
              <p class="mt-0.5 text-xs text-zinc-400">
                @{channel.handle}{channel.videoCount !== undefined
                  ? ` · ${channel.videoCount} ${channel.videoCount === 1 ? 'Video' : 'Videos'}`
                  : ''}
              </p>
              {#if channel.description}
                <p class="mt-1 line-clamp-2 text-sm text-zinc-400">{channel.description}</p>
              {/if}
            </a>
            <SubscribeButton channelId={channel.id} loggedIn={data.user !== null} small />
          </div>
        {/each}
      </div>
    </section>
  {/if}

  {#if shorts.length > 0}
    <section class="mb-8">
      {#if longVideos.length > 0 || data.channels.length > 0}
        <h2 class="mb-3 flex items-center gap-1.5 text-base font-bold">
          <svg class="text-accent h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
            <path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z" />
          </svg>
          Shorts
        </h2>
      {/if}
      <div class="flex flex-wrap gap-4">
        {#each shorts as video (video.id)}
          <ShortCard {video} />
        {/each}
      </div>
    </section>
  {/if}

  {#if longVideos.length > 0}
    {#if shorts.length > 0 || data.channels.length > 0}
      <h2 class="mb-3 text-base font-bold">Videos</h2>
    {/if}
    <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {#each longVideos as video (video.id)}
        <VideoCard {video} />
      {/each}
    </div>
  {/if}
{/if}
