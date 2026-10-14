<script lang="ts">
  // Modal „In Playlist speichern": eigene Playlists mit Checkboxen (optimistisches
  // Hinzufügen/Entfernen des Videos) + aufklappbares Formular für eine neue Playlist.
  import { apiFetch } from '#lib/api.ts';
  import Select from '#lib/components/Select.svelte';
  import { fade, scale, slide } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import {
    playlistVisibilityMeta,
    type PlaylistVisibility,
    type PublicPlaylist,
  } from '#lib/playlists.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  let {
    videoId,
    kind = 'local',
    open = $bindable(false),
  }: { videoId: string; kind?: 'local' | 'remote'; open?: boolean } = $props();

  $effect(() => {
    if (open) return registerDismiss(() => (open = false));
  });

  type Entry = PublicPlaylist & { containsVideo?: boolean };

  let playlists = $state<Entry[]>([]);
  let loading = $state(true);
  let loadFailed = $state(false);
  let reloadToken = $state(0);
  let toggleBusy = $state<Record<string, boolean>>({});

  // „+ Neue Playlist"
  let createOpen = $state(false);
  let newTitle = $state('');
  let newVisibility = $state<PlaylistVisibility>('private');
  let creating = $state(false);

  // Bei jedem Öffnen (und bei Videowechsel) frisch laden
  $effect(() => {
    if (!open) return;
    void reloadToken;
    const id = videoId;
    loading = true;
    loadFailed = false;
    createOpen = false;
    newTitle = '';
    newVisibility = 'private';
    toggleBusy = {};
    let cancelled = false;
    void apiFetch(`/api/v1/playlists/mine?videoId=${encodeURIComponent(id)}`)
      .then((res) => {
        // Nicht angemeldet (z. B. Karten-Menü als Gast) → freundlicher Hinweis
        // statt generischer „Laden fehlgeschlagen"-Ansicht.
        if (res.status === 401) {
          if (!cancelled) {
            toast(t('card.loginRequired'), 'info');
            open = false;
          }
          return null;
        }
        return res.ok ? (res.json() as Promise<Entry[]>) : null;
      })
      .then((items) => {
        if (cancelled) return;
        if (items) playlists = items;
        else if (open) loadFailed = true;
        loading = false;
      })
      .catch(() => {
        if (cancelled) return;
        loadFailed = true;
        loading = false;
      });
    return () => {
      cancelled = true;
    };
  });

  async function apiMessage(res: Response, fallback: string): Promise<string> {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? fallback;
  }

  // Checkbox: optimistisch umschalten, bei Fehler zurückrollen + Toast
  async function toggle(playlist: Entry) {
    if (toggleBusy[playlist.id]) return;
    toggleBusy[playlist.id] = true;
    const wasContained = playlist.containsVideo === true;
    playlist.containsVideo = !wasContained;
    playlist.itemCount = Math.max(0, playlist.itemCount + (wasContained ? -1 : 1));
    try {
      const res = wasContained
        ? await apiFetch(`/api/v1/playlists/${playlist.id}/videos/${videoId}`, { method: 'DELETE' })
        : await apiFetch(`/api/v1/playlists/${playlist.id}/videos`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ videoId, kind }),
          });
      if (!res.ok) {
        playlist.containsVideo = wasContained;
        playlist.itemCount = Math.max(0, playlist.itemCount + (wasContained ? 1 : -1));
        toast(await apiMessage(res, t('watch.playlistUpdateFailed')), 'error');
      }
    } catch {
      playlist.containsVideo = wasContained;
      playlist.itemCount = Math.max(0, playlist.itemCount + (wasContained ? 1 : -1));
      toast(t('watch.playlistUpdateFailed'), 'error');
    } finally {
      toggleBusy[playlist.id] = false;
    }
  }

  async function createPlaylist(event: SubmitEvent) {
    event.preventDefault();
    const title = newTitle.trim();
    if (title === '' || creating) return;
    creating = true;
    try {
      const res = await apiFetch('/api/v1/playlists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, visibility: newVisibility }),
      });
      if (!res.ok) {
        toast(await apiMessage(res, t('watch.playlistCreateFailed')), 'error');
        return;
      }
      const created = (await res.json()) as PublicPlaylist;
      // Video direkt in die frische Playlist legen
      const addRes = await apiFetch(`/api/v1/playlists/${created.id}/videos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoId, kind }),
      });
      playlists = [
        {
          ...created,
          containsVideo: addRes.ok,
          itemCount: created.itemCount + (addRes.ok ? 1 : 0),
        },
        ...playlists,
      ];
      if (addRes.ok) {
        toast(t('watch.savedToPlaylist', { title: created.title }), 'success');
      } else {
        toast(await apiMessage(addRes, t('watch.playlistAddFailed')), 'error');
      }
      createOpen = false;
      newTitle = '';
      newVisibility = 'private';
    } catch {
      toast(t('watch.playlistCreateFailed'), 'error');
    } finally {
      creating = false;
    }
  }

  function onDocumentKeydown(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape') return;
    // verhindert, dass darunterliegende Escape-Handler (z. B. Shorts-Feed) mitreagieren
    event.stopPropagation();
    open = false;
  }
</script>

<svelte:document onkeydown={onDocumentKeydown} />

{#if open}
  <div
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
  >
    <button
      type="button"
      onclick={() => (open = false)}
      class="absolute inset-0 cursor-default"
      aria-label={t('watch.closeDialog')}
      tabindex="-1"
    ></button>
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('watch.saveToPlaylist')}
      transition:scale={{ duration: 180, start: 0.95, easing: quintOut }}
      class="border-line bg-surface-2 relative w-full max-w-sm rounded-2xl border p-5 shadow-2xl"
    >
      <div class="mb-3 flex items-center justify-between gap-3">
        <h3 class="text-lg font-bold">{t('watch.saveToPlaylist')}</h3>
        <button
          type="button"
          onclick={() => (open = false)}
          class="hover:bg-surface-3 -m-1 rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
          aria-label={t('common.close')}
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>

      {#if loading}
        <div class="space-y-2 py-1">
          {#each Array(3) as _, i (i)}
            <div class="flex items-center gap-3 px-2 py-2">
              <div class="bg-surface-3 shimmer h-4 w-4 shrink-0 rounded"></div>
              <div class="bg-surface-3 shimmer h-3 w-3/5 rounded"></div>
            </div>
          {/each}
        </div>
      {:else if loadFailed}
        <p class="py-2 text-sm text-zinc-500">
          {t('watch.playlistsLoadFailed')}
          <button
            type="button"
            onclick={() => (reloadToken += 1)}
            class="ml-1 font-semibold text-zinc-300 transition-colors hover:text-zinc-100"
          >
            {t('comments.retry')}
          </button>
        </p>
      {:else if playlists.length === 0}
        <p class="py-2 text-sm text-zinc-500">
          {t('watch.noPlaylistsYet')}
        </p>
      {:else}
        <div class="-mx-2 max-h-64 space-y-0.5 overflow-y-auto">
          {#each playlists as playlist (playlist.id)}
            <label
              class="hover:bg-surface-3 flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 transition-colors"
            >
              <input
                type="checkbox"
                checked={playlist.containsVideo === true}
                disabled={toggleBusy[playlist.id] === true}
                onchange={() => toggle(playlist)}
                class="accent-accent h-4 w-4 shrink-0"
              />
              <span class="min-w-0 flex-1 truncate text-sm font-medium">{playlist.title}</span>
              <span
                use:tooltip={playlistVisibilityMeta[playlist.visibility].label}
                class="shrink-0 text-zinc-400"
              >
                <svg
                  class="h-4 w-4"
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
              </span>
            </label>
          {/each}
        </div>
      {/if}

      <!-- Neue Playlist anlegen -->
      {#if createOpen}
        <form
          onsubmit={createPlaylist}
          transition:slide={{ duration: 150 }}
          class="border-line mt-3 space-y-3 border-t pt-4"
        >
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('watch.playlistTitleLabel')}</span>
            <input
              type="text"
              bind:value={newTitle}
              required
              maxlength="120"
              placeholder={t('watch.playlistTitlePlaceholder')}
              class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('watch.playlistVisibility')}</span>
            <Select
              value={newVisibility}
              onChange={(v) => (newVisibility = v as PlaylistVisibility)}
              options={[
                { value: 'private', label: t('watch.visibilityPrivate') },
                { value: 'unlisted', label: t('watch.visibilityUnlisted') },
                { value: 'public', label: t('watch.visibilityPublic') },
              ]}
            />
          </label>
          <div class="flex justify-end gap-2">
            <button
              type="button"
              onclick={() => (createOpen = false)}
              class="hover:bg-surface-3 rounded-full px-4 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:text-zinc-100"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={newTitle.trim() === '' || creating}
              class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('watch.create')}
            </button>
          </div>
        </form>
      {:else}
        <button
          type="button"
          onclick={() => (createOpen = true)}
          class="text-accent-text hover:bg-surface-3 mt-3 flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-sm font-semibold transition-colors"
        >
          <svg
            class="h-4.5 w-4.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M12 5v14M5 12h14" />
          </svg>
          {t('watch.newPlaylist')}
        </button>
      {/if}
    </div>
  </div>
{/if}
