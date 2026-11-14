<script lang="ts">
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { fade, slide } from 'svelte/transition';
  import { goto, refreshAll } from '$app/navigation';
  import LoginPrompt from '#lib/components/LoginPrompt.svelte';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import Select from '#lib/components/Select.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import {
    formatItemCount,
    playlistListIconLines,
    playlistListIconTriangle,
    playlistVisibilityLabel,
    playlistVisibilityMeta,
    type PlaylistVisibility,
  } from '#lib/playlists.ts';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { shareLink } from '#lib/share.ts';
  import { confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  type PlaylistRow = (typeof data.playlists)[number];

  async function sharePlaylist(playlist: PlaylistRow) {
    if (playlist.visibility === 'private') {
      toast(t('playlist.privateShareHint'), 'info');
      return;
    }
    await shareLink({ title: playlist.title, path: `/playlist/${playlist.id}` });
  }

  async function deletePlaylist(playlist: PlaylistRow) {
    const ok = await confirmDialog({
      title: t('playlist.deleteTitle'),
      message: t('playlist.deleteMessage', { title: playlist.title }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/playlists/${playlist.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) {
      toast(t('playlist.deleted'), 'success');
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('playlist.deleteFailed'), 'error');
    }
  }

  function menuItems(playlist: PlaylistRow): CommentMenuItem[] {
    const list: CommentMenuItem[] = [
      {
        key: 'open',
        label: t('menu.open'),
        icon: 'open',
        onSelect: () => void goto(`/playlist/${playlist.id}`),
      },
    ];
    if (playlist.visibility !== 'private') {
      list.push({
        key: 'share',
        label: t('menu.share'),
        icon: 'share',
        onSelect: () => void sharePlaylist(playlist),
      });
    }
    list.push({
      key: 'delete',
      label: t('menu.delete'),
      icon: 'delete',
      danger: true,
      onSelect: () => void deletePlaylist(playlist),
    });
    return list;
  }

  // Inline-Formular „+ Neue Playlist" (Muster wie /studio/channels)
  let showForm = $state(false);
  let title = $state('');
  let visibility = $state<PlaylistVisibility>('private');
  let busy = $state(false);

  // Client-seitige Suche über die eigenen Playlists (nach Titel)
  let query = $state('');
  const filteredPlaylists = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return data.playlists;
    return data.playlists.filter((p) => p.title.toLowerCase().includes(q));
  });

  async function createPlaylist(event: SubmitEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (trimmed === '' || busy) return;
    busy = true;
    try {
      const res = await apiFetch('/api/v1/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: trimmed, visibility }),
      });
      if (res.ok) {
        title = '';
        visibility = 'private';
        showForm = false;
        toast(t('playlist.created'), 'success');
        await refreshAll();
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('playlist.createFailed'), 'error');
      }
    } catch {
      toast(t('playlist.createFailed'), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{t('nav.playlists')} — {instanceName()}</title>
</svelte:head>

{#if !data.loggedIn}
  <LoginPrompt title={t('playlist.loginTitle')} message={t('playlist.loginMessage')} />
{:else}
  <div class="mx-auto max-w-6xl">
    <div class="mb-6 flex items-center justify-between gap-4">
      <h1 class="flex items-center gap-2 text-2xl font-bold">
        <svg
          class="text-accent-text h-6 w-6"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <path stroke-linecap="round" d={playlistListIconLines} />
          <path d={playlistListIconTriangle} fill="currentColor" stroke="none" />
        </svg>
        {t('nav.playlists')}
      </h1>
      <button
        onclick={() => (showForm = !showForm)}
        class="bg-accent hover:bg-accent-hover shrink-0 rounded-full px-4 py-1.5 text-sm font-semibold text-white"
      >
        {t('playlist.new')}
      </button>
    </div>

    {#if showForm}
      <form
        onsubmit={createPlaylist}
        transition:slide={{ duration: 150 }}
        class="border-line bg-surface-2 mb-6 space-y-3 rounded-2xl border p-5"
      >
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">{t('playlist.titleLabel')}</span>
          <input
            type="text"
            bind:value={title}
            required
            maxlength="120"
            class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">{t('playlist.visibilityLabel')}</span>
          <Select
            value={visibility}
            options={[
              { value: 'private', label: playlistVisibilityLabel('private') },
              { value: 'unlisted', label: playlistVisibilityLabel('unlisted') },
              { value: 'public', label: playlistVisibilityLabel('public') },
            ]}
            onChange={(v) => (visibility = v as PlaylistVisibility)}
            wrapperClass="w-full"
          />
        </label>
        <button
          type="submit"
          disabled={busy || title.trim() === ''}
          class="bg-accent hover:bg-accent-hover rounded-lg px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {t('playlist.createSubmit')}
        </button>
      </form>
    {/if}

    {#if data.playlists.length > 0}
      <div class="relative mb-5 max-w-md">
        <svg
          class="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-500"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <circle cx="11" cy="11" r="7" />
          <path stroke-linecap="round" d="m21 21-4.3-4.3" />
        </svg>
        <input
          type="search"
          bind:value={query}
          placeholder={t('playlist.searchPlaceholder')}
          class="border-line bg-surface-2 focus:border-accent w-full rounded-full border py-2 pr-4 pl-9 text-sm outline-none"
        />
      </div>
    {/if}

    {#if data.playlists.length === 0}
      <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
        <p class="mb-2 font-medium">{t('playlist.noneTitle')}</p>
        <p class="text-sm">{t('playlist.noneHint')}</p>
      </div>
    {:else if filteredPlaylists.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">
        {t('playlist.noMatch', { query })}
      </p>
    {:else}
      <div
        in:fade={{ duration: 150 }}
        class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      >
        {#each filteredPlaylists as playlist (playlist.id)}
          <a
            href="/playlist/{playlist.id}"
            class="group block"
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) =>
                toggleActionMenu({
                  key: playlist.id,
                  title: playlist.title,
                  items: menuItems(playlist),
                  x: e.x,
                  y: e.y,
                  variant: e.variant,
                }),
            }}
          >
            <div class="bg-surface-3 relative aspect-video overflow-hidden rounded-xl">
              <RowMenuButton
                menuKey={playlist.id}
                title={playlist.title}
                items={() => menuItems(playlist)}
                tone="overlay"
                class="absolute top-1.5 right-1.5 z-10 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
              />
              {#if playlist.coverUrl}
                <img
                  src={resolveUrl(playlist.coverUrl)}
                  alt={playlist.title}
                  loading="lazy"
                  decoding="async"
                  onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
                  class="h-full w-full object-cover transition-transform group-hover:scale-105"
                />
              {:else}
                <div
                  class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
                >
                  <svg
                    class="h-8 w-8 text-zinc-600"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                  >
                    <path stroke-linecap="round" d={playlistListIconLines} />
                    <path d={playlistListIconTriangle} fill="currentColor" stroke="none" />
                  </svg>
                </div>
              {/if}
              <div
                class="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-black/70 px-2.5 py-1.5 text-xs font-medium text-white"
              >
                <svg
                  class="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                >
                  <path stroke-linecap="round" d={playlistListIconLines} />
                  <path d={playlistListIconTriangle} fill="currentColor" stroke="none" />
                </svg>
                {formatItemCount(playlist.itemCount)}
              </div>
            </div>
            <h2
              class="mt-2 line-clamp-2 text-sm leading-snug font-semibold transition-colors group-hover:text-zinc-50"
            >
              {playlist.title}
            </h2>
            <p class="mt-1 flex items-center gap-1.5 text-xs text-zinc-400">
              <svg
                class="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d={playlistVisibilityMeta[playlist.visibility].icon}
                />
              </svg>
              {playlistVisibilityLabel(playlist.visibility)}
            </p>
          </a>
        {/each}
      </div>
    {/if}
  </div>
{/if}
