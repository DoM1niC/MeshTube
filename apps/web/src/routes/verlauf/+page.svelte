<script lang="ts">
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { fade } from 'svelte/transition';
  import { goto, refreshAll } from '$app/navigation';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import HorizontalScroller from '#lib/components/HorizontalScroller.svelte';
  import LoginPrompt from '#lib/components/LoginPrompt.svelte';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import ShortCard from '#lib/components/ShortCard.svelte';
  import { formatDate, formatDuration, formatViews } from '#lib/format.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { confirmDialog, openSaveToPlaylist, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import type { HistoryEntry } from './+page';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { thumbSrcset } from '#lib/thumbs.ts';

  let { data } = $props();

  // Client-seitige Filter: Typ-Chips + Suche über Titel und Kanalname
  let search = $state('');
  let typeFilter = $state<'all' | 'video' | 'short'>('all');

  const filters: [key: 'all' | 'video' | 'short', labelKey: MessageKey][] = [
    ['all', 'feed.all'],
    ['video', 'feed.videos'],
    ['short', 'nav.shorts'],
  ];

  const filtered = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return data.history.filter((entry) => {
      if (typeFilter === 'video' && entry.video.isShort) return false;
      if (typeFilter === 'short' && !entry.video.isShort) return false;
      if (q === '') return true;
      return (
        entry.video.title.toLowerCase().includes(q) ||
        entry.video.channel.name.toLowerCase().includes(q)
      );
    });
  });

  // Nach Kalendertag gruppieren — neueste zuerst, Shorts je Tag als eigene Sektion
  interface DayGroup {
    key: string;
    label: string;
    videos: HistoryEntry[];
    shorts: HistoryEntry[];
  }

  function dayLabel(ts: number): string {
    const startOfDay = (t: number) => {
      const d = new Date(t);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    };
    const diffDays = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86_400_000);
    if (diffDays === 0) return t('history.today');
    if (diffDays === 1) return t('history.yesterday');
    return formatDate(ts);
  }

  const groups = $derived.by(() => {
    const sorted = [...filtered].sort((a, b) => b.watchedAt - a.watchedAt);
    const out: DayGroup[] = [];
    for (const entry of sorted) {
      const d = new Date(entry.watchedAt);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      let group = out[out.length - 1];
      if (!group || group.key !== key) {
        group = { key, label: dayLabel(entry.watchedAt), videos: [], shorts: [] };
        out.push(group);
      }
      if (entry.video.isShort) group.shorts.push(entry);
      else group.videos.push(entry);
    }
    return out;
  });

  async function removeEntry(videoId: string) {
    const res = await apiFetch(`/api/v1/history/${videoId}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) {
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      toast(body?.error?.message ?? t('history.removeFailed'), 'error');
    }
  }

  async function watchLater(videoId: string) {
    const res = await apiFetch('/api/v1/playlists/watch-later/videos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId, kind: 'local' }),
    }).catch(() => null);
    if (res?.ok) toast(t('card.watchLaterAdded'), 'success');
    else if (res?.status === 401) toast(t('card.loginRequired'), 'info');
    else toast(t('card.actionFailed'), 'error');
  }

  // Kontextmenü/Bottom-Sheet je Verlaufseintrag. Shorts laufen im Swipe-Feed →
  // kein „Später ansehen" (wie bei den Video-Karten).
  function menuItems(entry: HistoryEntry): CommentMenuItem[] {
    const v = entry.video;
    const list: CommentMenuItem[] = [
      {
        key: 'open',
        label: t('menu.open'),
        icon: 'open',
        onSelect: () => void goto(v.isShort ? `/shorts/${v.id}` : `/watch/${v.id}`),
      },
    ];
    if (!v.isShort) {
      list.push({
        key: 'watch-later',
        label: t('card.watchLater'),
        icon: 'clock',
        onSelect: () => void watchLater(v.id),
      });
    }
    list.push(
      {
        key: 'playlist',
        label: t('card.addToPlaylist'),
        icon: 'playlist',
        onSelect: () => openSaveToPlaylist(v.id, 'local'),
      },
      {
        key: 'remove',
        label: t('menu.removeFromHistory'),
        icon: 'delete',
        danger: true,
        onSelect: () => void removeEntry(v.id),
      },
    );
    return list;
  }

  async function clearAll() {
    const ok = await confirmDialog({
      title: t('history.clearTitle'),
      message: t('history.clearMessage'),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch('/api/v1/history', { method: 'DELETE' }).catch(() => null);
    if (res?.ok) {
      toast(t('history.cleared'), 'success');
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      toast(body?.error?.message ?? t('history.clearFailed'), 'error');
    }
  }
</script>

<svelte:head>
  <title>{t('nav.history')} — {instanceName()}</title>
</svelte:head>

{#if !data.loggedIn}
  <LoginPrompt title={t('history.loginTitle')} message={t('history.loginMessage')} />
{:else}
  <div class="mx-auto max-w-6xl">
    <h1 class="flex items-center gap-2 text-2xl font-bold">
      <svg
        class="text-accent-text h-6 w-6"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0z"
        />
      </svg>
      {t('history.heading')}
    </h1>

    <div class="mt-6 flex flex-col gap-6 lg:flex-row lg:gap-12">
      <!-- Liste (links) -->
      <div class="min-w-0 flex-1">
        <div class="flex gap-2">
          {#each filters as [key, labelKey] (key)}
            <button
              type="button"
              onclick={() => (typeFilter = key)}
              aria-pressed={typeFilter === key}
              class="rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors {typeFilter ===
              key
                ? 'bg-accent text-white'
                : 'bg-surface-3 hover:bg-line text-zinc-300'}"
            >
              {t(labelKey)}
            </button>
          {/each}
        </div>

        {#if data.history.length === 0}
          <div class="py-16 text-center">
            <p class="font-medium">{t('history.emptyTitle')}</p>
            <p class="mt-1 text-sm text-zinc-500">{t('history.emptyHint')}</p>
          </div>
        {:else if filtered.length === 0}
          <div class="py-16 text-center">
            <p class="font-medium">{t('history.noMatches')}</p>
            <p class="mt-1 text-sm text-zinc-500">
              {t('history.noMatchesHint')}
            </p>
          </div>
        {:else}
          <div class="mt-6 space-y-8">
            {#each groups as group (group.key)}
              <section>
                <h2 class="mb-4 text-lg font-bold">{group.label}</h2>

                {#if group.shorts.length > 0}
                  <div class={group.videos.length > 0 ? 'mb-6' : ''}>
                    <h3 class="mb-3 flex items-center gap-1.5 text-sm font-semibold">
                      <svg class="text-accent-text h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M13 2 4.5 13.5h5L8 22l10.5-11.5h-5z" />
                      </svg>
                      {t('nav.shorts')}
                    </h3>
                    <HorizontalScroller fit>
                      {#each group.shorts as entry (entry.video.id)}
                        <div
                          class="group/short relative"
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
                          <ShortCard video={entry.video} fluid menu={false} />
                          <RowMenuButton
                            menuKey={entry.video.id}
                            title={entry.video.title}
                            items={() => menuItems(entry)}
                            tone="overlay"
                            class="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-hover/short:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
                          />
                        </div>
                      {/each}
                    </HorizontalScroller>
                  </div>
                {/if}

                {#if group.videos.length > 0}
                  <div class="space-y-4">
                    {#each group.videos as entry (entry.video.id)}
                      <div
                        class="group flex items-start gap-2"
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
                        <a
                          href="/watch/{entry.video.id}"
                          class="flex min-w-0 flex-1 gap-3 sm:gap-4"
                        >
                          <div
                            class="bg-surface-3 relative aspect-video w-40 shrink-0 overflow-hidden rounded-lg sm:w-64"
                          >
                            {#if entry.video.thumbnailUrl}
                              <img
                                src={resolveUrl(entry.video.thumbnailUrl)}
                                srcset={thumbSrcset(entry.video.thumbnailUrl)}
                                sizes="(min-width: 640px) 256px, 160px"
                                alt={entry.video.title}
                                loading="lazy"
                                decoding="async"
                                onerror={(e) =>
                                  ((e.currentTarget as HTMLImageElement).hidden = true)}
                                class="h-full w-full object-cover transition-transform group-hover:scale-105"
                              />
                            {:else}
                              <div
                                class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
                              >
                                <svg
                                  class="h-6 w-6 text-zinc-600"
                                  viewBox="0 0 24 24"
                                  fill="currentColor"
                                >
                                  <path d="M8 5.5v13l11-6.5z" />
                                </svg>
                              </div>
                            {/if}
                            {#if entry.video.durationSeconds !== null}
                              <span
                                class="absolute right-1 bottom-1 rounded bg-black/80 px-1 py-0.5 text-[10px] font-medium text-white"
                              >
                                {formatDuration(entry.video.durationSeconds)}
                              </span>
                            {/if}
                          </div>
                          <div class="min-w-0 pt-0.5">
                            <h4
                              class="line-clamp-2 text-sm leading-snug font-semibold sm:text-base"
                            >
                              {entry.video.title}
                            </h4>
                            <p class="mt-1 text-xs text-zinc-400">
                              {entry.video.channel.name}
                              ·
                              {entry.video.views === 0
                                ? t('card.noViews')
                                : t('card.viewsCount', {
                                    views: formatViews(entry.video.views),
                                  })}
                            </p>
                          </div>
                        </a>
                        <RowMenuButton
                          menuKey={entry.video.id}
                          title={entry.video.title}
                          items={() => menuItems(entry)}
                          class="mt-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100"
                        />
                      </div>
                    {/each}
                  </div>
                {/if}
              </section>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Suche + Aktionen: auf lg rechte (sticky) Spalte, mobil über der Liste -->
      <aside class="-order-1 w-full shrink-0 lg:order-none lg:w-72">
        <div class="space-y-3 lg:sticky lg:top-20">
          <label
            class="border-line focus-within:border-zinc-400 flex items-center gap-2 border-b pb-1.5 transition-colors"
          >
            <svg
              class="h-5 w-5 shrink-0 text-zinc-500"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <circle cx="11" cy="11" r="7" />
              <path stroke-linecap="round" d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              bind:value={search}
              placeholder={t('history.searchPlaceholder')}
              aria-label={t('history.searchPlaceholder')}
              class="w-full bg-transparent py-1 text-sm outline-none placeholder:text-zinc-500"
            />
          </label>
          {#if data.history.length > 0}
            <button
              type="button"
              onclick={clearAll}
              class="hover:bg-surface-3 flex items-center gap-2.5 rounded-full px-3 py-2 text-sm font-medium text-zinc-300 transition-colors hover:text-zinc-100"
            >
              <svg
                class="h-4 w-4 shrink-0"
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
              {t('history.clearAll')}
            </button>
          {/if}
        </div>
      </aside>
    </div>
  </div>
{/if}
