<script lang="ts">
  import Player from '$lib/components/Player.svelte';
  import { formatRelativeTime } from '$lib/format';

  let { data } = $props();
</script>

<svelte:head>
  <title>{data.video.title} — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-5xl">
  <div class="bg-surface-3 aspect-video overflow-hidden rounded-2xl">
    {#if data.video.status === 'ready' && data.video.hlsUrl}
      <Player src={data.video.hlsUrl} poster={data.video.thumbnailUrl} />
    {:else}
      <div class="flex h-full items-center justify-center text-center">
        <div>
          <p class="mb-1 font-medium">Video wird verarbeitet …</p>
          <p class="text-sm text-zinc-500">Status: {data.video.status}</p>
        </div>
      </div>
    {/if}
  </div>

  <h1 class="mt-4 text-xl font-bold">{data.video.title}</h1>

  <div class="mt-3 flex items-center gap-3">
    <a href="/channel/@{data.video.channel.handle}" class="flex items-center gap-3">
      <div class="h-10 w-10 overflow-hidden rounded-full">
        {#if data.video.channel.avatarUrl}
          <img
            src={data.video.channel.avatarUrl}
            alt={data.video.channel.name}
            class="h-full w-full object-cover"
          />
        {:else}
          <div
            class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 font-bold text-white"
          >
            {data.video.channel.name.slice(0, 1).toUpperCase()}
          </div>
        {/if}
      </div>
      <div>
        <p class="text-sm font-semibold">{data.video.channel.name}</p>
        <p class="text-xs text-zinc-400">@{data.video.channel.handle}</p>
      </div>
    </a>
  </div>

  <div class="border-line bg-surface-2 mt-4 rounded-xl border p-4 text-sm">
    <p class="mb-2 text-xs text-zinc-400">{formatRelativeTime(data.video.createdAt)}</p>
    {#if data.video.description}
      <p class="whitespace-pre-wrap">{data.video.description}</p>
    {:else}
      <p class="text-zinc-500">Keine Beschreibung.</p>
    {/if}
    {#if data.video.tags.length > 0}
      <div class="mt-3 flex flex-wrap gap-1.5">
        {#each data.video.tags as tag (tag)}
          <span class="bg-surface-3 rounded-full px-2.5 py-0.5 text-xs text-zinc-300">#{tag}</span>
        {/each}
      </div>
    {/if}
  </div>
</div>
