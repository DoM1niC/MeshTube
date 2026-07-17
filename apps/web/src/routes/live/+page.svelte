<script lang="ts">
  import { apiFetch } from '$lib/api';
  import type { PublicLiveStream } from '@meshtube/shared';
  import LiveCard from '$lib/components/LiveCard.svelte';

  let { data } = $props();

  // Live-Liste in Echtzeit halten (Streams gehen offline/online) — alle 10 s.
  let streams = $derived<PublicLiveStream[]>(data.streams);
  $effect(() => {
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch('/api/v1/live/feed');
        if (res.ok) streams = ((await res.json()) as { items: PublicLiveStream[] }).items;
      } catch {
        /* kurz nicht erreichbar */
      }
    }, 10000);
    return () => clearInterval(timer);
  });

  // Live-Kategorien sind Freitext → Filter-Chips aus den tatsächlich laufenden Streams.
  let activeCat = $state('');
  const liveCategories = $derived(
    [...new Set(streams.map((s) => s.category.trim()).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'de'),
    ),
  );
  const filtered = $derived(
    activeCat ? streams.filter((s) => s.category.trim() === activeCat) : streams,
  );
  // Gewählte Kategorie verschwindet (Streamer offline) → zurück auf „Alle".
  $effect(() => {
    if (activeCat && !liveCategories.includes(activeCat)) activeCat = '';
  });
</script>

<svelte:head>
  <title>Live — MeshTube</title>
</svelte:head>

<h1 class="mb-5 flex items-center gap-3 text-2xl font-bold">
  <span
    class="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-red-500 to-pink-600 shadow-lg shadow-red-500/30"
  >
    <svg
      class="h-5 w-5 text-white"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
    >
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <path
        stroke-linecap="round"
        d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"
      />
    </svg>
  </span>
  Live
</h1>

{#if liveCategories.length > 0}
  <div
    class="mb-6 flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
  >
    <button
      onclick={() => (activeCat = '')}
      class="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors {activeCat ===
      ''
        ? 'bg-accent text-white'
        : 'bg-surface-3 hover:bg-line text-zinc-300'}"
    >
      Alle
    </button>
    {#each liveCategories as cat (cat)}
      <button
        onclick={() => (activeCat = cat)}
        class="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors {activeCat ===
        cat
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
      >
        {cat}
      </button>
    {/each}
  </div>
{/if}

{#if streams.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="mb-2 font-medium">Gerade streamt niemand.</p>
    <p class="text-sm">Schau später wieder vorbei — oder geh im Studio selbst live.</p>
  </div>
{:else}
  <div class="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
    {#each filtered as stream (stream.id)}
      <LiveCard {stream} />
    {/each}
  </div>
{/if}
