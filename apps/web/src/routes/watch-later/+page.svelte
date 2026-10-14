<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import LoginPrompt from '#lib/components/LoginPrompt.svelte';
  import RemoteVideoCard from '#lib/components/RemoteVideoCard.svelte';
  import VideoCard from '#lib/components/VideoCard.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import type { PlaylistEntry } from '#lib/playlists.ts';
  import {
    forgetPlayList,
    playItemHref,
    WATCH_LATER_LIST,
    type PlayContext,
  } from '#lib/playContext.ts';

  let { data } = $props();

  // Aus der Liste abspielen: Die Watch-Seite spielt dann „Später ansehen" der
  // Reihe nach (#lib/playContext) statt Kanal und Empfehlungen
  const listCtx: PlayContext = { kind: 'playlist', id: WATCH_LATER_LIST };

  // Writable $derived: folgt data.items (Navigation), überschreibbar für
  // optimistische Entfernungen (bis zum nächsten Load).
  let items = $derived<PlaylistEntry[]>(data.items);
  const firstPlayable = $derived(items.find((e) => !!e.video.hlsUrl) ?? null);

  // Nach dem Entfernen nicht mehr mit dem alten Stand abspielen
  $effect(() => {
    void items.length;
    forgetPlayList(listCtx);
  });

  async function remove(id: string) {
    items = items.filter((e) => e.video.id !== id); // optimistisch
    await apiFetch(`/api/v1/playlists/watch-later/videos/${id}`, { method: 'DELETE' }).catch(
      () => {},
    );
  }
</script>

<svelte:head><title>{pageTitle(t('watchLater.pageTitle'))}</title></svelte:head>

<h1 class="mb-5 flex items-center gap-2 text-xl font-bold">
  <svg
    class="text-accent-text h-6 w-6 shrink-0"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
  >
    <circle cx="12" cy="12" r="9" />
    <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 2" />
  </svg>
  {t('watchLater.heading')}
  {#if data.loggedIn && firstPlayable}
    <a
      href={playItemHref(
        {
          id: firstPlayable.video.id,
          isShort: firstPlayable.video.isShort,
          remote: firstPlayable.kind === 'remote',
        },
        listCtx,
      )}
      class="bg-accent hover:bg-accent-hover ml-auto flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold text-white transition-colors"
    >
      <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="currentColor">
        <path d="M8 5.5v13l11-6.5z" />
      </svg>
      {t('playList.playAll')}
    </a>
  {/if}
</h1>

{#if !data.loggedIn}
  <LoginPrompt title={t('watchLater.loginTitle')} message={t('watchLater.loginMessage')} />
{:else if items.length === 0}
  <p class="py-16 text-center text-sm text-zinc-500">{t('watchLater.empty')}</p>
{:else}
  <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
    {#each items as item (item.video.id)}
      <div class="group relative">
        {#if item.kind === 'remote'}
          <RemoteVideoCard video={item.video} context={listCtx} />
        {:else}
          <VideoCard video={item.video} context={listCtx} />
        {/if}
        <button
          type="button"
          onclick={() => remove(item.video.id)}
          aria-label={t('watchLater.remove')}
          title={t('watchLater.remove')}
          class="absolute top-1.5 left-1.5 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition-opacity hover:bg-red-600 group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
        >
          <svg
            class="h-4.5 w-4.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    {/each}
  </div>
{/if}
