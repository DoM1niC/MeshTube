<script lang="ts">
  import { resolveUrl } from '$lib/api';
  import Player from '$lib/components/Player.svelte';
  import { formatRelativeTime } from '$lib/format';
  import { remoteChannelHandle, remoteVideoDomain } from '$lib/subscriptions';

  let { data } = $props();

  let descriptionExpanded = $state(false);

  const domain = $derived(remoteVideoDomain(data.video));

  // Bei Videowechsel auf derselben Route zurücksetzen
  $effect(() => {
    void data.video.id;
    return () => {
      descriptionExpanded = false;
    };
  });
</script>

<svelte:head>
  <title>{data.video.title} — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-5xl">
  {#key data.video.id}
    {#if data.video.hlsUrl}
      <Player
        src={resolveUrl(data.video.hlsUrl)}
        poster={resolveUrl(data.video.thumbnailUrl)}
        showTheaterButton={false}
      />
    {:else}
      <div class="border-line bg-surface-2 rounded-2xl border p-6 text-sm">
        <p class="font-medium">Für dieses Video liegt hier kein abspielbarer Stream vor.</p>
        <p class="mt-1 text-zinc-400">
          Du kannst es direkt auf der Quellseite ansehen:
          <a
            href={data.video.watchUrl}
            target="_blank"
            rel="noopener"
            class="text-accent break-all hover:underline"
          >
            {data.video.watchUrl}
          </a>
        </p>
      </div>
    {/if}
  {/key}

  <span
    class="border-line bg-surface-2 mt-4 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs text-zinc-300"
  >
    <svg
      class="h-3.5 w-3.5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
    </svg>
    Föderiertes Video von {domain}
  </span>

  <h1 class="mt-2 text-xl font-bold">{data.video.title}</h1>
  <p class="mt-1 text-sm text-zinc-400">{formatRelativeTime(data.video.publishedAt)}</p>

  <div class="mt-3 flex flex-wrap items-center gap-3">
    <div class="h-10 w-10 overflow-hidden rounded-full">
      {#if data.video.channel.avatarUrl}
        <img
          src={resolveUrl(data.video.channel.avatarUrl)}
          alt={data.video.channel.name}
          class="h-full w-full object-cover"
        />
      {:else}
        <div
          class="flex h-full w-full items-center justify-center bg-gradient-to-br from-teal-600 to-purple-600 font-bold text-white"
        >
          {data.video.channel.name.slice(0, 1).toUpperCase()}
        </div>
      {/if}
    </div>
    <div class="min-w-0">
      <p class="truncate text-sm font-semibold">{data.video.channel.name}</p>
      <p class="truncate text-xs text-zinc-400">{remoteChannelHandle(data.video)}</p>
    </div>
    <a
      href={data.video.watchUrl}
      target="_blank"
      rel="noopener"
      class="border-line hover:bg-surface-3 ml-auto shrink-0 rounded-full border px-4 py-2 text-sm font-semibold transition-colors"
    >
      Auf Original-Instanz ansehen
    </a>
  </div>

  <div class="border-line bg-surface-2 mt-4 rounded-xl border p-4 text-sm">
    {#if data.video.description}
      <p class="whitespace-pre-wrap {descriptionExpanded ? '' : 'line-clamp-3'}">
        {data.video.description}
      </p>
      {#if data.video.description.length > 200}
        <button
          onclick={() => (descriptionExpanded = !descriptionExpanded)}
          class="mt-2 text-xs font-semibold text-zinc-400 hover:text-zinc-100"
        >
          {descriptionExpanded ? 'Weniger anzeigen' : 'Mehr anzeigen'}
        </button>
      {/if}
    {:else}
      <p class="text-zinc-500">Keine Beschreibung.</p>
    {/if}
  </div>
</div>
