<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { descriptionText } from '#lib/emoji.ts';
  import { shareLink } from '#lib/share.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import Select from '#lib/components/Select.svelte';
  import { fade } from 'svelte/transition';
  import { goto } from '$app/navigation';
  import { formatDuration, formatRelativeTime, formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import {
    formatItemCount,
    playlistListIconLines,
    playlistListIconTriangle,
    playlistVisibilityLabel,
    playlistVisibilityMeta,
    type PlaylistEntry,
    type PlaylistVisibility,
    type PublicPlaylist,
  } from '#lib/playlists.ts';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { confirmDialog, openSaveToPlaylist, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { metaDescription, previewImage } from '#lib/meta.ts';
  import { forgetPlayList, playItemHref, type PlayContext } from '#lib/playContext.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let { data } = $props();

  // Anfangswerte fürs Server-Rendering; der Effekt unten setzt sie bei jedem Load neu
  let playlist = $state(untrack(() => data.playlist));
  let items = $state(untrack(() => [...data.items]));

  // Suche innerhalb der Playlist (nach Titel oder Kanalname)
  let itemQuery = $state('');
  const filteredItems = $derived.by(() => {
    const q = itemQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (e) =>
        e.video.title.toLowerCase().includes(q) || e.video.channel.name.toLowerCase().includes(q),
    );
  });

  // Ziel-Link je Eintrag: Videos → /watch bzw. /remote (föderiert), Shorts in
  // den Swipe-Feed — jeweils MIT der Playlist (?list=), damit dort die Playlist
  // der Reihe nach weiterläuft statt Kanal und Empfehlungen (#lib/playContext)
  const listCtx = $derived<PlayContext>({ kind: 'playlist', id: playlist.id });
  function entryHref(entry: PlaylistEntry): string {
    return playItemHref(
      { id: entry.video.id, isShort: entry.video.isShort, remote: entry.kind === 'remote' },
      listCtx,
    );
  }

  // „Alle abspielen": ab dem ersten abspielbaren Eintrag. Videos und Shorts
  // laufen getrennt (Watch-Seite bzw. Swipe-Feed) — eine gemischte Playlist
  // bekommt deshalb je einen Knopf.
  function playableEntry(entry: PlaylistEntry): boolean {
    return entry.kind === 'remote'
      ? !!entry.video.hlsUrl
      : entry.video.status === 'ready' && !!entry.video.hlsUrl;
  }
  const firstVideo = $derived(items.find((e) => playableEntry(e) && !e.video.isShort) ?? null);
  const firstShort = $derived(items.find((e) => playableEntry(e) && e.video.isShort) ?? null);

  // Nach dem Entfernen/Bearbeiten nicht mehr mit dem alten Stand abspielen
  $effect(() => {
    void items.length;
    forgetPlayList(listCtx);
  });

  // Zeitstempel: Remote hat immer publishedAt, lokal fällt auf createdAt zurück
  function entryTimestamp(entry: PlaylistEntry): number {
    if (entry.kind === 'remote') return entry.video.publishedAt;
    return entry.video.publishedAt ?? entry.video.createdAt;
  }

  // Inline-Bearbeitung (nur Owner)
  let editing = $state(false);
  let editTitle = $state('');
  let editDescription = $state('');
  let editVisibility = $state<PlaylistVisibility>('private');
  let saving = $state(false);

  // Bei Navigation zwischen Playlists lokalen Zustand neu aufsetzen
  $effect(() => {
    playlist = data.playlist;
    items = [...data.items];
    editing = false;
    itemQuery = '';
  });

  async function apiMessage(res: Response, fallback: string): Promise<string> {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? fallback;
  }

  async function sharePlaylist() {
    if (playlist.visibility === 'private') {
      toast(t('playlist.privateShareHint'), 'info');
      return;
    }
    await shareLink({ title: playlist.title, path: `/playlist/${playlist.id}` });
  }

  function startEdit() {
    editTitle = playlist.title;
    editDescription = playlist.description;
    editVisibility = playlist.visibility;
    editing = true;
  }

  async function saveEdit(event: SubmitEvent) {
    event.preventDefault();
    const title = editTitle.trim();
    if (title === '' || saving) return;
    saving = true;
    try {
      const res = await apiFetch(`/api/v1/playlists/${playlist.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          description: editDescription.trim(),
          visibility: editVisibility,
        }),
      });
      if (res.ok) {
        playlist = (await res.json()) as PublicPlaylist;
        editing = false;
        toast(t('playlist.saved'), 'success');
      } else {
        toast(await apiMessage(res, t('playlist.saveFailed')), 'error');
      }
    } catch {
      toast(t('playlist.saveFailed'), 'error');
    } finally {
      saving = false;
    }
  }

  async function deletePlaylist() {
    const ok = await confirmDialog({
      title: t('playlist.deleteTitle'),
      message: t('playlist.deleteMessage', { title: playlist.title }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await apiFetch(`/api/v1/playlists/${playlist.id}`, { method: 'DELETE' });
      if (res.ok) {
        toast(t('playlist.deleted'), 'success');
        await goto('/playlists');
      } else {
        toast(await apiMessage(res, t('playlist.deleteFailed')), 'error');
      }
    } catch {
      toast(t('playlist.deleteFailed'), 'error');
    }
  }

  async function removeVideo(videoId: string) {
    try {
      const res = await apiFetch(`/api/v1/playlists/${playlist.id}/videos/${videoId}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        items = items.filter((e) => e.video.id !== videoId);
        playlist.itemCount = Math.max(0, playlist.itemCount - 1);
        playlist.coverUrl = items[0]?.video.thumbnailUrl ?? null;
      } else {
        toast(await apiMessage(res, t('playlist.removeFailed')), 'error');
      }
    } catch {
      toast(t('playlist.removeFailed'), 'error');
    }
  }

  async function watchLater(entry: PlaylistEntry) {
    const res = await apiFetch('/api/v1/playlists/watch-later/videos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: entry.video.id, kind: entry.kind }),
    }).catch(() => null);
    if (res?.ok) toast(t('card.watchLaterAdded'), 'success');
    else if (res?.status === 401) toast(t('card.loginRequired'), 'info');
    else toast(t('card.actionFailed'), 'error');
  }

  // Kontextmenü/Bottom-Sheet je Eintrag: Aktionen für alle, Entfernen nur Owner.
  // Shorts laufen im Swipe-Feed → kein „Später ansehen" (wie bei den Video-Karten).
  function menuItems(entry: PlaylistEntry): CommentMenuItem[] {
    const list: CommentMenuItem[] = [
      {
        key: 'open',
        label: t('menu.open'),
        icon: 'open',
        onSelect: () => void goto(entryHref(entry)),
      },
    ];
    if (!entry.video.isShort) {
      list.push({
        key: 'watch-later',
        label: t('card.watchLater'),
        icon: 'clock',
        onSelect: () => void watchLater(entry),
      });
    }
    list.push({
      key: 'playlist',
      label: t('card.addToPlaylist'),
      icon: 'playlist',
      onSelect: () => openSaveToPlaylist(entry.video.id, entry.kind),
    });
    if (playlist.isOwner) {
      list.push({
        key: 'remove',
        label: t('menu.removeFromPlaylist'),
        icon: 'delete',
        danger: true,
        onSelect: () => void removeVideo(entry.video.id),
      });
    }
    return list;
  }

  // ── Link-Vorschau (Open Graph / Twitter Card) ────────────────────────
  const ogDescription = $derived(
    metaDescription(
      playlist.description,
      t('meta.playlistDescription', {
        owner: playlist.owner.displayName,
        items: formatItemCount(playlist.itemCount),
      }),
    ),
  );
  // Cover ist das Vorschaubild des ersten Videos (16:9) — sonst der Avatar
  const ogImage = $derived(previewImage(data.origin, playlist.coverUrl, playlist.owner.avatarUrl));
</script>

<svelte:head>
  <title>{playlist.title} — {instanceName()}</title>
  <meta name="description" content={ogDescription} />
  <meta property="og:type" content="website" />
  <meta property="og:title" content={playlist.title} />
  <meta property="og:description" content={ogDescription} />
  <meta property="og:site_name" content={instanceName()} />
  <meta property="og:url" content={`${data.origin}/playlist/${playlist.id}`} />
  <meta property="og:image" content={ogImage.url} />
  <meta name="twitter:card" content={ogImage.card} />
  <meta name="twitter:title" content={playlist.title} />
  <meta name="twitter:description" content={ogDescription} />
  <meta name="twitter:image" content={ogImage.url} />
</svelte:head>

<div class="mx-auto flex max-w-6xl flex-col gap-6 lg:flex-row lg:gap-8">
  <!-- Info-Spalte links -->
  <aside class="w-full shrink-0 lg:w-80">
    <div class="border-line bg-surface-2 rounded-2xl border p-5 lg:sticky lg:top-20">
      <div class="bg-surface-3 relative aspect-video overflow-hidden rounded-xl">
        {#if playlist.coverUrl}
          <img
            src={resolveUrl(playlist.coverUrl)}
            alt={playlist.title}
            decoding="async"
            onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
            class="h-full w-full object-cover"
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
      </div>

      {#if editing}
        <form onsubmit={saveEdit} class="mt-4 space-y-3">
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('playlist.titleLabel')}</span>
            <input
              type="text"
              bind:value={editTitle}
              required
              maxlength="120"
              class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('playlist.descriptionLabel')}</span>
            <textarea
              bind:value={editDescription}
              rows="3"
              maxlength="1000"
              class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
            ></textarea>
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('playlist.visibilityLabel')}</span>
            <Select
              value={editVisibility}
              onChange={(v) => (editVisibility = v as PlaylistVisibility)}
              options={[
                { value: 'private', label: playlistVisibilityLabel('private') },
                { value: 'unlisted', label: playlistVisibilityLabel('unlisted') },
                { value: 'public', label: playlistVisibilityLabel('public') },
              ]}
            />
          </label>
          <div class="flex justify-end gap-2">
            <button
              type="button"
              onclick={() => (editing = false)}
              class="hover:bg-surface-3 rounded-full px-4 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:text-zinc-100"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={editTitle.trim() === '' || saving}
              class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white transition-colors disabled:opacity-50"
            >
              {t('common.save')}
            </button>
          </div>
        </form>
      {:else}
        <h1 class="mt-4 text-xl font-bold break-words">{playlist.title}</h1>

        <div class="mt-3 flex items-center gap-2">
          <LiveAvatar
            avatarUrl={playlist.owner.avatarUrl}
            name={playlist.owner.displayName}
            pill={false}
            size="h-8 w-8"
          />
          <span class="truncate text-sm font-semibold">{playlist.owner.displayName}</span>
        </div>

        <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-zinc-400">
          <span class="bg-surface-3 flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium">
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
          </span>
          <span>{formatItemCount(playlist.itemCount)}</span>
        </div>

        {#if playlist.description}
          <p
            class="mt-3 text-sm break-words text-zinc-300"
            use:descriptionText={{ text: playlist.description }}
          ></p>
        {/if}

        {#if firstVideo || firstShort}
          <div class="mt-4 flex flex-wrap gap-2">
            {#if firstVideo}
              <a
                href={entryHref(firstVideo)}
                class="bg-accent hover:bg-accent-hover flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold text-white transition-colors"
              >
                <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5.5v13l11-6.5z" />
                </svg>
                {firstShort ? t('playList.playVideos') : t('playList.playAll')}
              </a>
            {/if}
            {#if firstShort}
              {@const href = entryHref(firstShort)}
              <a
                {href}
                {...swipeFeedLink(href)}
                class="{firstVideo
                  ? 'bg-surface-3 hover:bg-line'
                  : 'bg-accent hover:bg-accent-hover text-white'} flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold transition-colors"
              >
                <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z" />
                </svg>
                {firstVideo ? t('playList.playShorts') : t('playList.playAll')}
              </a>
            {/if}
          </div>
        {/if}

        <div class="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onclick={sharePlaylist}
            class="bg-surface-3 hover:bg-line flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-semibold transition-colors"
          >
            <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="currentColor">
              <path
                d="M13.5 9.2V5.4a.7.7 0 0 1 1.2-.5l6.6 6.3a.7.7 0 0 1 0 1l-6.6 6.4a.7.7 0 0 1-1.2-.5v-3.9c-4.5 0-7.6 1.4-10 4.5.8-4.8 3.9-9.1 10-9.5z"
              />
            </svg>
            {t('playlist.share')}
          </button>
          {#if playlist.isOwner}
            <button
              type="button"
              onclick={startEdit}
              class="bg-surface-3 hover:bg-line flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-semibold transition-colors"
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
                  d="m16.5 4.5 3 3L8 19H5v-3zM14.5 6.5l3 3"
                />
              </svg>
              {t('playlist.edit')}
            </button>
            <button
              type="button"
              onclick={deletePlaylist}
              class="bg-surface-3 flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-semibold text-red-400 transition-colors hover:bg-red-500/15"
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
                  d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-9.5 0 1 13h9l1-13M10 11v6m4-6v6"
                />
              </svg>
              {t('common.delete')}
            </button>
          {/if}
        </div>
      {/if}
    </div>
  </aside>

  <!-- Videoliste rechts -->
  <div class="min-w-0 flex-1">
    {#if items.length > 0}
      <div class="relative mb-4 max-w-md">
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
          bind:value={itemQuery}
          placeholder={t('playlist.searchInPlaylist')}
          class="border-line bg-surface-2 focus:border-accent w-full rounded-full border py-2 pr-4 pl-9 text-sm outline-none"
        />
      </div>
    {/if}

    {#if items.length === 0}
      <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
        <p class="mb-2 font-medium">{t('playlist.emptyTitle')}</p>
        <p class="text-sm">{t('playlist.emptyHint')}</p>
      </div>
    {:else if filteredItems.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">
        {t('playlist.noItemMatch', { query: itemQuery })}
      </p>
    {:else}
      <div class="space-y-3">
        {#each filteredItems as entry (entry.video.id)}
          {@const video = entry.video}
          <div
            class="group flex items-center gap-2 sm:gap-3"
            out:fade={{ duration: 150 }}
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) =>
                toggleActionMenu({
                  key: entry.video.id,
                  title: entry.video.title,
                  items: menuItems(entry),
                  x: e.x,
                  y: e.y,
                  variant: e.variant,
                }),
            }}
          >
            <span class="w-6 shrink-0 text-center text-sm text-zinc-500 tabular-nums">
              {items.indexOf(entry) + 1}
            </span>
            <a
              href={entryHref(entry)}
              {...swipeFeedLink(entryHref(entry))}
              class="flex min-w-0 flex-1 gap-3"
            >
              <div
                class="bg-surface-3 relative aspect-video w-40 shrink-0 overflow-hidden rounded-lg"
              >
                {#if video.thumbnailUrl}
                  <img
                    src={thumbUrl(video.thumbnailUrl)}
                    alt={video.title}
                    loading="lazy"
                    decoding="async"
                    onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
                    class="h-full w-full object-cover transition-transform group-hover:scale-105"
                  />
                {:else}
                  <div
                    class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
                  >
                    <svg class="h-6 w-6 text-zinc-600" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M8 5.5v13l11-6.5z" />
                    </svg>
                  </div>
                {/if}
                {#if video.durationSeconds !== null}
                  <span
                    class="absolute right-1 bottom-1 rounded bg-black/80 px-1 py-0.5 text-[10px] font-medium text-white"
                  >
                    {formatDuration(video.durationSeconds)}
                  </span>
                {/if}
              </div>
              <div class="min-w-0 pt-0.5">
                <h3 class="line-clamp-2 text-sm leading-snug font-semibold">{video.title}</h3>
                <p class="mt-0.5 text-xs text-zinc-400">{video.channel.name}</p>
                <p class="text-xs text-zinc-500">
                  {video.views === 0
                    ? t('playlist.viewsNone')
                    : t('playlist.viewsCount', { count: formatViews(video.views) })}
                  · {formatRelativeTime(entryTimestamp(entry))}
                </p>
              </div>
            </a>
            <RowMenuButton
              menuKey={video.id}
              title={video.title}
              items={() => menuItems(entry)}
              class="opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
            />
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>
