<script lang="ts">
  import { untrack } from 'svelte';
  // Studio → Kommentare (PeerTube-Stil): alle Kommentare auf den eigenen
  // Videos in einer Tabelle — durchsuchbar, einzeln löschbar, plus
  // „Alle Kommentare dieses Kontos löschen" (kanalübergreifend).
  import { apiFetch } from '#lib/api.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import SortHeader from '#lib/components/SortHeader.svelte';
  import { emojiText } from '#lib/emoji.ts';
  import { formatExactDateTime, formatRelativeTime } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { closeActionMenu, confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import type { StudioComment, StudioCommentList } from './+page';
  import { thumbUrl } from '#lib/thumbs.ts';

  let { data } = $props();

  let query = $state('');
  let items = $state<StudioComment[]>(untrack(() => [...data.comments.items]));
  let nextCursor = $state<number | null>(untrack(() => data.comments.nextCursor));
  let total = $state(untrack(() => data.comments.total));
  let loadingMore = $state(false);
  // Sortierung (server-seitig, über den ganzen Datensatz) — wie Studio → Videos
  let sort = $state<'createdAt' | 'title' | 'author'>('createdAt');
  let dir = $state<'asc' | 'desc'>('desc');

  // Zeilen-Aktionen: global gehostetes Aktionsmenü (Popover bei Klick/Rechtsklick,
  // BottomSheet bei Long-Press) — fixed positioniert, wird also nicht mehr vom
  // Tabellen-Scroll-Container abgeschnitten. Einträge lazy je Zeile.
  function menuItems(comment: StudioComment): CommentMenuItem[] {
    return [
      {
        key: 'delete',
        label: t('studio.deleteComment'),
        icon: 'delete',
        danger: true,
        onSelect: () => void deleteOne(comment),
      },
      {
        key: 'purge',
        label: t('studio.purgeAuthorMenu'),
        icon: 'delete',
        onSelect: () => void purgeAuthor(comment),
      },
    ];
  }

  async function fetchPage(cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder, kein reaktiver State
    const params = new URLSearchParams();
    const q = query.trim();
    if (q) params.set('q', q);
    if (cursor) params.set('cursor', String(cursor));
    params.set('sort', sort);
    params.set('dir', dir);
    const res = await apiFetch(`/api/v1/studio/comments?${params.toString()}`).catch(() => null);
    if (!res?.ok) return null;
    return (await res.json()) as StudioCommentList;
  }

  // Zähler gegen veraltete Antworten (Suche/Sortierung während einer laufenden Abfrage)
  let listSeq = 0;

  async function refresh() {
    const seq = ++listSeq;
    const page = await fetchPage(null).catch(() => null);
    if (seq !== listSeq) return;
    if (page) {
      items = page.items;
      nextCursor = page.nextCursor;
      total = page.total;
    }
  }

  // Header-Klick: gleiche Spalte → Richtung umkehren; neue Spalte → sinnvoller
  // Default (Datum absteigend, Text aufsteigend). Danach erste Seite neu laden.
  function onSort(column: string) {
    const col = column as 'createdAt' | 'title' | 'author';
    if (sort === col) dir = dir === 'asc' ? 'desc' : 'asc';
    else {
      sort = col;
      dir = col === 'createdAt' ? 'desc' : 'asc';
    }
    void refresh();
  }

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    const seq = listSeq;
    try {
      const page = await fetchPage(nextCursor);
      if (page && seq === listSeq) {
        items = [...items, ...page.items];
        nextCursor = page.nextCursor;
        total = page.total;
      }
    } catch {
      /* Netzfehler: „Mehr laden" bleibt für einen neuen Versuch stehen */
    } finally {
      loadingMore = false;
    }
  }

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void refresh(), 300);
  }

  async function deleteOne(comment: StudioComment) {
    closeActionMenu();
    const ok = await confirmDialog({
      title: t('studio.deleteCommentTitle'),
      message: t('studio.deleteCommentMessage', { name: comment.author.displayName }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/comments/${comment.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) {
      toast(t('studio.commentDeleted'), 'success');
      await refresh();
    } else {
      toast(t('studio.commentDeleteFailed'), 'error');
    }
  }

  async function purgeAuthor(comment: StudioComment) {
    closeActionMenu();
    const ok = await confirmDialog({
      title: t('studio.purgeAuthorTitle'),
      message: t('studio.purgeAuthorMessage', { name: comment.author.displayName }),
      confirmLabel: t('notif.deleteAll'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch('/api/v1/studio/comments/purge-author', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorId: comment.author.id }),
    }).catch(() => null);
    if (res?.ok) {
      const body = (await res.json().catch(() => null)) as { deleted?: number } | null;
      toast(
        body?.deleted === 1
          ? t('studio.commentsDeletedOne')
          : t('studio.commentsDeletedMany', { count: body?.deleted ?? 0 }),
        'success',
      );
      await refresh();
    } else {
      toast(t('studio.deleteFailed'), 'error');
    }
  }
</script>

<svelte:head>
  <title>{pageTitle(t('studio.commentsPageTitle'))}</title>
</svelte:head>

<div class="mb-5 flex flex-wrap items-center justify-between gap-3">
  <h1 class="flex items-center gap-2 text-2xl font-bold">
    <svg
      class="text-accent-text h-7 w-7"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M8 10h8m-8 4h5m-9 6V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8z"
      />
    </svg>
    {t('studio.commentsHeading')}
  </h1>
  <a href="/studio" class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm">
    ← Studio
  </a>
</div>

<div class="mb-4 flex flex-wrap items-center gap-3">
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder={t('studio.commentsSearchPlaceholder')}
    class="border-line bg-surface-2 focus:border-accent w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none"
  />
  <span class="text-sm text-zinc-400">
    {total === 1 ? t('studio.commentCountOne') : t('studio.commentCountMany', { count: total })}
  </span>
</div>

{#if items.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">{t('studio.noCommentsFound')}</p>
    <p class="mt-1 text-sm">{t('studio.commentsAppearHere')}</p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each items as comment (comment.id)}
      <div
        class="border-line bg-surface-2/40 rounded-xl border p-3"
        data-menu-toggle="context"
        use:pressMenu={{
          onOpen: (e) =>
            toggleActionMenu({
              key: comment.id,
              title: comment.author.displayName,
              items: menuItems(comment),
              x: e.x,
              y: e.y,
              variant: e.variant,
            }),
        }}
      >
        <a
          href={comment.video.isShort
            ? `/shorts/${comment.video.id}`
            : `/watch/${comment.video.id}`}
          class="flex items-center gap-3"
        >
          <div class="bg-surface-3 h-10 w-[71px] shrink-0 overflow-hidden rounded">
            {#if comment.video.thumbnailUrl}
              <img
                src={thumbUrl(comment.video.thumbnailUrl)}
                alt=""
                loading="lazy"
                decoding="async"
                onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
                class="h-full w-full object-cover"
              />
            {/if}
          </div>
          <span class="line-clamp-2 text-sm font-medium">{comment.video.title}</span>
        </a>
        <div class="mt-2.5 flex items-center gap-2">
          <LiveAvatar
            avatarUrl={comment.author.avatarUrl}
            name={comment.author.displayName}
            pill={false}
            size="h-6 w-6"
            initialClass="text-[10px]"
          />
          <span class="truncate text-xs font-semibold">{comment.author.displayName}</span>
          {#if comment.author.domain}
            <span class="shrink-0 text-xs text-zinc-500">@{comment.author.domain}</span>
          {/if}
          <span
            class="shrink-0 text-xs text-zinc-500"
            use:tooltip={formatExactDateTime(comment.createdAt)}
          >
            {formatRelativeTime(comment.createdAt)}
          </span>
        </div>
        <p class="mt-1.5 text-sm break-words">
          {#if comment.parentId !== null}
            <span
              class="bg-surface-3 mr-1.5 inline-block rounded-full px-2 py-0.5 align-middle text-[10px] font-semibold text-zinc-400 uppercase"
            >
              {t('studio.replyBadge')}
            </span>
          {/if}
          <span class="align-middle" use:emojiText={comment.text}></span>
        </p>
        <div class="mt-2 flex justify-end">
          <RowMenuButton
            menuKey={comment.id}
            title={comment.author.displayName}
            items={() => menuItems(comment)}
            label={t('studio.commentActionsAria', { name: comment.author.displayName })}
          />
        </div>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full min-w-[860px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <SortHeader label={t('studio.commentedVideo')} column="title" {sort} {dir} {onSort} />
          <SortHeader label={t('studio.account')} column="author" {sort} {dir} {onSort} />
          <th class="px-4 py-3">{t('studio.comment')}</th>
          <SortHeader label={t('studio.dateLabel')} column="createdAt" {sort} {dir} {onSort} />
          <th class="px-4 py-3 text-right">{t('studio.actionsLabel')}</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each items as comment (comment.id)}
          <tr
            class="hover:bg-surface-2/50"
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) =>
                toggleActionMenu({
                  key: comment.id,
                  title: comment.author.displayName,
                  items: menuItems(comment),
                  x: e.x,
                  y: e.y,
                  variant: e.variant,
                }),
            }}
          >
            <td class="max-w-64 px-4 py-3">
              <a
                href={comment.video.isShort
                  ? `/shorts/${comment.video.id}`
                  : `/watch/${comment.video.id}`}
                class="flex items-center gap-3"
              >
                <div class="bg-surface-3 h-10 w-[71px] shrink-0 overflow-hidden rounded-md">
                  {#if comment.video.thumbnailUrl}
                    <img
                      src={thumbUrl(comment.video.thumbnailUrl)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
                      class="h-full w-full object-cover"
                    />
                  {/if}
                </div>
                <span class="line-clamp-2 font-medium hover:underline">
                  {comment.video.title}
                </span>
              </a>
            </td>
            <td class="px-4 py-3">
              <div class="flex items-center gap-2.5">
                <LiveAvatar
                  avatarUrl={comment.author.avatarUrl}
                  name={comment.author.displayName}
                  pill={false}
                  size="h-8 w-8"
                  initialClass="text-xs"
                />
                <span class="max-w-32 truncate">{comment.author.displayName}</span>
                {#if comment.author.domain}
                  <span class="shrink-0 text-xs text-zinc-500">@{comment.author.domain}</span>
                {/if}
              </div>
            </td>
            <td class="max-w-md px-4 py-3">
              {#if comment.parentId !== null}
                <span
                  class="bg-surface-3 mr-1.5 inline-block rounded-full px-2 py-0.5 align-middle text-[10px] font-semibold text-zinc-400 uppercase"
                >
                  {t('studio.replyBadge')}
                </span>
              {/if}
              <span
                class="line-clamp-2 align-middle break-words"
                use:emojiText={comment.text}
                title={comment.text}
              ></span>
            </td>
            <td class="px-4 py-3 whitespace-nowrap text-zinc-400">
              <span use:tooltip={formatExactDateTime(comment.createdAt)}>
                {formatRelativeTime(comment.createdAt)}
              </span>
            </td>
            <td class="px-4 py-3 text-right">
              <div class="flex justify-end">
                <RowMenuButton
                  menuKey={comment.id}
                  title={comment.author.displayName}
                  items={() => menuItems(comment)}
                  label={t('studio.commentActionsAria', { name: comment.author.displayName })}
                />
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if nextCursor !== null}
    <div class="mt-4 flex justify-center">
      <button
        onclick={() => void loadMore()}
        disabled={loadingMore}
        class="border-line bg-surface-2 hover:bg-surface-3 rounded-lg border px-5 py-2 text-sm font-medium transition-colors disabled:opacity-60"
      >
        {loadingMore ? t('studio.loading') : t('studio.loadMore')}
      </button>
    </div>
  {/if}
{/if}
