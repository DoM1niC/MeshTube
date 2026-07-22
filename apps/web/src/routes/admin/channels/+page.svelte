<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { goto } from '$app/navigation';
  import { formatRelativeTime } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import type { CommentMenuItem } from '$lib/menu';
  import SortHeader from '$lib/components/SortHeader.svelte';
  import TransferChannelDialog from '$lib/components/TransferChannelDialog.svelte';
  import { pressMenu } from '$lib/pressMenu';
  import { confirmDialog, toast, toggleActionMenu } from '$lib/ui.svelte';
  import type { AdminChannel } from './+page';

  let { data } = $props();

  // „Übertragen"-Modal (Inhaberwechsel auf einen anderen Nutzer)
  let transferOpen = $state(false);
  let transferChannel = $state<AdminChannel | null>(null);

  function openTransfer(channel: AdminChannel) {
    transferChannel = channel;
    transferOpen = true;
  }

  // Kontextmenü/Bottom-Sheet je Kanal (Rechtsklick/Langdruck).
  function menuItems(channel: AdminChannel): CommentMenuItem[] {
    const list: CommentMenuItem[] = [
      {
        key: 'view',
        label: t('menu.viewChannel'),
        icon: 'channel',
        onSelect: () => void goto(`/channel/@${channel.handle}`),
      },
      {
        key: 'edit',
        label: t('menu.edit'),
        icon: 'edit',
        onSelect: () => void goto(`/studio/channels/${channel.id}`),
      },
      {
        key: 'ban',
        label: channel.banned ? t('admin.unban') : t('admin.ban'),
        icon: channel.banned ? 'check' : 'ban',
        onSelect: () => void toggleBan(channel),
      },
    ];
    if (!channel.isDefault) {
      list.push(
        {
          key: 'transfer',
          label: t('admin.transfer'),
          icon: 'move',
          onSelect: () => openTransfer(channel),
        },
        {
          key: 'delete',
          label: t('common.delete'),
          icon: 'delete',
          danger: true,
          onSelect: () => void deleteChannel(channel),
        },
      );
    }
    return list;
  }

  let query = $state('');
  let items = $state<AdminChannel[]>([...data.channels.items]);
  let nextCursor = $state<number | null>(data.channels.nextCursor);
  let loadingMore = $state(false);
  let sort = $state('createdAt');
  let dir = $state<'asc' | 'desc'>('desc');

  async function fetchPage(cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder, kein reaktiver State
    const params = new URLSearchParams();
    const q = query.trim();
    if (q) params.set('q', q);
    if (cursor) params.set('cursor', String(cursor));
    params.set('sort', sort);
    params.set('dir', dir);
    const res = await apiFetch(`/api/v1/admin/channels?${params.toString()}`);
    if (!res.ok) return null;
    return (await res.json()) as { items: AdminChannel[]; nextCursor: number | null };
  }

  // Header-Klick: gleiche Spalte → Richtung umkehren; neue Spalte → sinnvoller
  // Default (Datum absteigend/neueste zuerst, Text/Zahl aufsteigend). Danach neu laden.
  function onSort(column: string) {
    if (sort === column) dir = dir === 'asc' ? 'desc' : 'asc';
    else {
      sort = column;
      dir = column === 'createdAt' ? 'desc' : 'asc';
    }
    void reload();
  }

  // Suche + Aktualisieren teilen sich dieselbe Liste: erste Seite mit aktuellem Filter
  async function reload() {
    const page = await fetchPage(null);
    if (page) {
      items = page.items;
      nextCursor = page.nextCursor;
    }
  }

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    const page = await fetchPage(nextCursor);
    if (page) {
      items = [...items, ...page.items];
      nextCursor = page.nextCursor;
    }
    loadingMore = false;
  }

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void reload(), 300);
  }

  async function toggleBan(channel: AdminChannel) {
    const banning = !channel.banned;
    if (banning) {
      const ok = await confirmDialog({
        title: t('admin.banChannelTitle'),
        message: t('admin.banChannelMessage', { name: channel.name, handle: channel.handle }),
        confirmLabel: t('admin.ban'),
        danger: true,
      });
      if (!ok) return;
    }
    const res = await apiFetch(`/api/v1/admin/channels/${channel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ banned: banning }),
    });
    if (res.ok) {
      toast(banning ? t('admin.channelBanned') : t('admin.channelUnbanned'), 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.actionFailed'), 'error');
    }
    await reload();
  }

  async function deleteChannel(channel: AdminChannel) {
    const ok = await confirmDialog({
      title: t('admin.deleteChannelTitle'),
      message: t('admin.deleteChannelMessage', { name: channel.name, handle: channel.handle }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/channels/${channel.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast(t('admin.channelDeleted'), 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.deleteFailed'), 'error');
    }
    await reload();
  }
</script>

<svelte:head>
  <title>{t('admin.pageTitleChannels')}</title>
</svelte:head>

<div class="mb-4">
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder={t('admin.searchChannelsPlaceholder')}
    class="border-line bg-surface-2 focus:border-accent w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none"
  />
</div>

{#if items.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">{t('admin.noChannelsFound')}</p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each items as channel (channel.id)}
      <div
        class="border-line bg-surface-2/40 rounded-xl border p-3"
        data-menu-toggle="context"
        use:pressMenu={{
          onOpen: (e) =>
            toggleActionMenu({
              key: channel.id,
              title: channel.name,
              items: menuItems(channel),
              x: e.x,
              y: e.y,
              variant: e.variant,
            }),
        }}
      >
        <a href="/channel/@{channel.handle}" class="flex items-center gap-3">
          <div class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full">
            {#if channel.avatarUrl}
              <img src={resolveUrl(channel.avatarUrl)} alt="" class="h-full w-full object-cover" />
            {:else}
              <div
                class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
              >
                {channel.name.slice(0, 1).toUpperCase()}
              </div>
            {/if}
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium">{channel.name}</p>
            <p class="truncate text-xs text-zinc-500">@{channel.handle}</p>
          </div>
        </a>
        <div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          {#if channel.isDefault}
            <span class="rounded-full bg-blue-500/15 px-2 py-0.5 text-xs font-medium text-blue-400">
              {t('admin.badgeDefault')}
            </span>
          {/if}
          {#if channel.banned}
            <span class="rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400">
              {t('admin.badgeBanned')}
            </span>
          {/if}
          {#if channel.synced}
            <span
              class="rounded-full bg-green-500/15 px-2 py-0.5 text-xs font-medium text-green-400"
            >
              {t('admin.badgeSynced')}
            </span>
          {/if}
          <span class="text-xs text-zinc-400">
            {channel.videoCount === 1
              ? t('admin.nVideosOne', { n: channel.videoCount })
              : t('admin.nVideos', { n: channel.videoCount })}
          </span>
          <span class="text-xs text-zinc-500">· {formatRelativeTime(channel.createdAt)}</span>
        </div>
        <p class="mt-1 truncate text-xs text-zinc-500">
          {channel.owner.displayName} · {channel.owner.email}
        </p>
        <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          <a href="/studio/channels/{channel.id}" class="text-sm font-medium text-zinc-300">
            {t('menu.edit')}
          </a>
          <button onclick={() => void toggleBan(channel)} class="text-sm font-medium text-zinc-300">
            {channel.banned ? t('admin.unban') : t('admin.ban')}
          </button>
          {#if !channel.isDefault}
            <button onclick={() => openTransfer(channel)} class="text-sm font-medium text-zinc-300">
              {t('admin.transfer')}
            </button>
            <button
              onclick={() => void deleteChannel(channel)}
              class="text-sm font-medium text-red-400"
            >
              {t('common.delete')}
            </button>
          {/if}
        </div>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full min-w-[720px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <SortHeader label={t('admin.channelCol')} column="name" {sort} {dir} {onSort} />
          <SortHeader label={t('admin.ownerCol')} column="owner" {sort} {dir} {onSort} />
          <SortHeader label={t('admin.videos')} column="videoCount" {sort} {dir} {onSort} />
          <SortHeader label={t('admin.createdCol')} column="createdAt" {sort} {dir} {onSort} />
          <th class="px-4 py-3 text-right">{t('admin.actionsCol')}</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each items as channel (channel.id)}
          <tr
            class="hover:bg-surface-2/50"
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) =>
                toggleActionMenu({
                  key: channel.id,
                  title: channel.name,
                  items: menuItems(channel),
                  x: e.x,
                  y: e.y,
                  variant: e.variant,
                }),
            }}
          >
            <td class="px-4 py-3">
              <a href="/channel/@{channel.handle}" class="flex items-center gap-3">
                <div class="bg-surface-3 h-8 w-8 shrink-0 overflow-hidden rounded-full">
                  {#if channel.avatarUrl}
                    <img
                      src={resolveUrl(channel.avatarUrl)}
                      alt=""
                      class="h-full w-full object-cover"
                    />
                  {:else}
                    <!-- generierter Fallback: Gradient + Initiale (wie überall) -->
                    <div
                      class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
                    >
                      {channel.name.slice(0, 1).toUpperCase()}
                    </div>
                  {/if}
                </div>
                <span>
                  <span class="font-medium hover:underline">{channel.name}</span>
                  {#if channel.isDefault}
                    <span
                      class="ml-1.5 rounded-full bg-blue-500/15 px-2 py-0.5 text-xs font-medium text-blue-400"
                    >
                      {t('admin.badgeDefault')}
                    </span>
                  {/if}
                  {#if channel.banned}
                    <span
                      class="ml-1.5 rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400"
                    >
                      {t('admin.badgeBanned')}
                    </span>
                  {/if}
                  {#if channel.synced}
                    <span
                      class="ml-1.5 rounded-full bg-green-500/15 px-2 py-0.5 text-xs font-medium text-green-400"
                    >
                      {t('admin.badgeSynced')}
                    </span>
                  {/if}
                  <span class="block text-xs text-zinc-500">@{channel.handle}</span>
                </span>
              </a>
            </td>
            <td class="px-4 py-3">
              <span class="block">{channel.owner.displayName}</span>
              <span class="block text-xs text-zinc-500">{channel.owner.email}</span>
            </td>
            <td class="px-4 py-3 text-zinc-400">{channel.videoCount}</td>
            <td class="px-4 py-3 text-zinc-400">{formatRelativeTime(channel.createdAt)}</td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
              <a
                href="/studio/channels/{channel.id}"
                class="mr-3 text-sm text-zinc-300 hover:underline"
              >
                {t('menu.edit')}
              </a>
              <button
                onclick={() => void toggleBan(channel)}
                class="mr-3 text-sm text-zinc-300 hover:underline"
              >
                {channel.banned ? t('admin.unban') : t('admin.ban')}
              </button>
              {#if channel.isDefault}
                <span class="text-sm text-zinc-500">—</span>
              {:else}
                <button
                  onclick={() => openTransfer(channel)}
                  class="mr-3 text-sm text-zinc-300 hover:underline"
                >
                  {t('admin.transfer')}
                </button>
                <button
                  onclick={() => void deleteChannel(channel)}
                  class="text-sm text-red-400 hover:underline"
                >
                  {t('common.delete')}
                </button>
              {/if}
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
        {loadingMore ? t('admin.loading') : t('admin.loadMore')}
      </button>
    </div>
  {/if}
{/if}

<TransferChannelDialog channel={transferChannel} bind:open={transferOpen} ontransferred={reload} />
