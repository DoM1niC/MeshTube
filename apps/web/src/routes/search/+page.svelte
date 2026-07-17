<script lang="ts">
  import { goto } from '$app/navigation';
  import VideoCard from '$lib/components/VideoCard.svelte';

  let { data } = $props();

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
  <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
    {#each data.items as video (video.id)}
      <VideoCard {video} />
    {/each}
  </div>
{/if}
