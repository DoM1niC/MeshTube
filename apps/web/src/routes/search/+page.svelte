<script lang="ts">
  import { goto } from '$app/navigation';
  import ShortCard from '$lib/components/ShortCard.svelte';
  import VideoCard from '$lib/components/VideoCard.svelte';

  let { data } = $props();

  // Videos (Landscape) und Shorts (Portrait) getrennt darstellen
  const longVideos = $derived(data.items.filter((v) => !v.isShort));
  const shorts = $derived(data.items.filter((v) => v.isShort));

  const filters: [key: '' | 'video' | 'short', label: string][] = [
    ['', 'Alle'],
    ['video', 'Videos'],
    ['short', 'Shorts'],
  ];

  function setType(type: '' | 'video' | 'short') {
    const params = [`q=${encodeURIComponent(data.q)}`];
    if (type) params.push(`type=${type}`);
    void goto(`/search?${params.join('&')}`, { keepFocus: true, noScroll: true });
  }
</script>

<svelte:head>
  <title>Suche: {data.q} — MeshTube</title>
</svelte:head>

<h1 class="mb-4 text-xl font-bold">
  {#if data.q}
    Suche: „{data.q}“
  {:else}
    Suche
  {/if}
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
{:else if data.items.length === 0}
  <p class="py-16 text-center text-sm text-zinc-500">Keine Ergebnisse für „{data.q}“.</p>
{:else}
  {#if shorts.length > 0}
    <section class="mb-8">
      {#if longVideos.length > 0}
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
    {#if shorts.length > 0}
      <h2 class="mb-3 text-base font-bold">Videos</h2>
    {/if}
    <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {#each longVideos as video (video.id)}
        <VideoCard {video} />
      {/each}
    </div>
  {/if}
{/if}
