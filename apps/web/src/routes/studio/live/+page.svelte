<script lang="ts">
  import { resolveUrl } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';

  let { data } = $props();

  const livestreamingEnabled = $derived(data.config?.livestreaming ?? false);

  // Sync-Kanäle (Mirror einer fremden Quelle) sind keine Sende-Kanäle: dort
  // veröffentlicht der Sync-Lauf, nicht der Nutzer — im Live-Picker wären sie
  // nur Verwechslungsgefahr.
  const liveChannels = $derived(data.channels.filter((c) => !c.synced));
</script>

<svelte:head>
  <title>{pageTitle(t('studio.goLivePageTitle'))}</title>
</svelte:head>

<div class="mx-auto max-w-2xl">
  <div class="mb-6 flex items-center gap-2">
    <a
      href="/studio"
      class="hover:bg-surface-3 rounded-full p-1.5"
      aria-label={t('studio.backToStudio')}
    >
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="m15 6-6 6 6 6" />
      </svg>
    </a>
    <h1 class="flex items-center gap-2 text-2xl font-bold">
      <span
        class="flex items-center gap-1.5 rounded-md bg-red-600 px-2 py-1 text-xs font-bold text-white uppercase"
      >
        <span class="h-1.5 w-1.5 rounded-full bg-white"></span>
        Live
      </span>
      {t('studio.goLive')}
    </h1>
  </div>

  {#if !livestreamingEnabled}
    <div class="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
      {t('studio.livestreamingDisabled')}
    </div>
  {:else}
    <p class="mb-4 text-sm text-zinc-400">{t('studio.goLiveChannelQuestion')}</p>
    <div class="space-y-3">
      {#each liveChannels as channel (channel.id)}
        <a
          href="/studio/live/{channel.id}"
          class="border-line bg-surface-2 hover:bg-surface-3 flex items-center gap-4 rounded-xl border p-4 transition-colors"
        >
          <div class="h-12 w-12 shrink-0 overflow-hidden rounded-full">
            {#if channel.avatarUrl}
              <img
                src={resolveUrl(channel.avatarUrl)}
                alt={channel.name}
                class="h-full w-full object-cover"
              />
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
            {t('studio.goLive')}
          </span>
        </a>
      {/each}
      {#if liveChannels.length === 0}
        <div
          class="border-line rounded-xl border border-dashed p-8 text-center text-sm text-zinc-400"
        >
          {data.channels.length > 0
            ? t('studio.goLiveOnlySyncChannels')
            : t('studio.goLiveNoChannels')}
        </div>
      {/if}
    </div>
  {/if}
</div>
