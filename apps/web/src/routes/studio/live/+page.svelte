<script lang="ts">
  import { resolveUrl } from '$lib/api';

  let { data } = $props();

  const livestreamingEnabled = $derived(data.config?.livestreaming ?? false);
</script>

<svelte:head>
  <title>Live gehen — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-2xl">
  <div class="mb-6 flex items-center gap-2">
    <a href="/studio" class="hover:bg-surface-3 rounded-full p-1.5" aria-label="Zurück zum Studio">
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="m15 6-6 6 6 6" />
      </svg>
    </a>
    <h1 class="flex items-center gap-2 text-2xl font-bold">
      <span class="flex items-center gap-1.5 rounded-md bg-red-600 px-2 py-1 text-xs font-bold text-white uppercase">
        <span class="h-1.5 w-1.5 rounded-full bg-white"></span>
        Live
      </span>
      Live gehen
    </h1>
  </div>

  {#if !livestreamingEnabled}
    <div class="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
      Livestreaming ist auf dieser Instanz deaktiviert. Ein Admin muss es in den Einstellungen
      aktivieren.
    </div>
  {:else}
    <p class="mb-4 text-sm text-zinc-400">Auf welchem Kanal möchtest du live gehen?</p>
    <div class="space-y-3">
      {#each data.channels as channel (channel.id)}
        <a
          href="/studio/live/{channel.id}"
          class="border-line bg-surface-2 hover:bg-surface-3 flex items-center gap-4 rounded-xl border p-4 transition-colors"
        >
          <div class="h-12 w-12 shrink-0 overflow-hidden rounded-full">
            {#if channel.avatarUrl}
              <img src={resolveUrl(channel.avatarUrl)} alt={channel.name} class="h-full w-full object-cover" />
            {:else}
              <div
                class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 font-bold text-white"
              >
                {channel.name.slice(0, 1).toUpperCase()}
              </div>
            {/if}
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate font-semibold">{channel.name}</p>
            <p class="truncate text-sm text-zinc-400">@{channel.handle}</p>
          </div>
          <span
            class="flex shrink-0 items-center gap-1.5 rounded-full border border-red-500/40 px-3 py-1 text-sm font-medium text-red-400"
          >
            <span class="h-1.5 w-1.5 rounded-full bg-red-500"></span>
            Live gehen
          </span>
        </a>
      {/each}
    </div>
  {/if}
</div>
