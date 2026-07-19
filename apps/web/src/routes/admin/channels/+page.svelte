<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { formatRelativeTime } from '$lib/format';
  import SortHeader from '$lib/components/SortHeader.svelte';
  import TransferChannelDialog from '$lib/components/TransferChannelDialog.svelte';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import type { AdminChannel } from './+page';

  let { data } = $props();

  // „Übertragen"-Modal (Inhaberwechsel auf einen anderen Nutzer)
  let transferOpen = $state(false);
  let transferChannel = $state<AdminChannel | null>(null);

  function openTransfer(channel: AdminChannel) {
    transferChannel = channel;
    transferOpen = true;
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
        title: 'Kanal sperren?',
        message: `„${channel.name}" (@${channel.handle}) und alle seine Videos werden öffentlich unsichtbar (Feed, Suche, Kanalseite, Föderation). Der Kanal bleibt erhalten und kann jederzeit wieder entsperrt werden.`,
        confirmLabel: 'Sperren',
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
      toast(banning ? 'Kanal gesperrt.' : 'Kanal entsperrt.', 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Aktion fehlgeschlagen.', 'error');
    }
    await reload();
  }

  async function deleteChannel(channel: AdminChannel) {
    const ok = await confirmDialog({
      title: 'Kanal löschen?',
      message: `„${channel.name}" (@${channel.handle}) wird endgültig gelöscht — das löscht alle Videos des Kanals.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/channels/${channel.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast('Kanal gelöscht.', 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Löschen fehlgeschlagen.', 'error');
    }
    await reload();
  }
</script>

<svelte:head>
  <title>Admin: Kanäle — MeshTube</title>
</svelte:head>

<div class="mb-4">
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder="Kanäle suchen (Name oder Handle) …"
    class="border-line bg-surface-2 focus:border-accent w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none"
  />
</div>

{#if items.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">Keine Kanäle gefunden</p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each items as channel (channel.id)}
      <div class="border-line bg-surface-2/40 rounded-xl border p-3">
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
              Standard
            </span>
          {/if}
          {#if channel.banned}
            <span class="rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400">
              Gesperrt
            </span>
          {/if}
          {#if channel.synced}
            <span
              class="rounded-full bg-green-500/15 px-2 py-0.5 text-xs font-medium text-green-400"
            >
              Synchronisiert
            </span>
          {/if}
          <span class="text-xs text-zinc-400">
            {channel.videoCount} Video{channel.videoCount === 1 ? '' : 's'}
          </span>
          <span class="text-xs text-zinc-500">· {formatRelativeTime(channel.createdAt)}</span>
        </div>
        <p class="mt-1 truncate text-xs text-zinc-500">
          {channel.owner.displayName} · {channel.owner.email}
        </p>
        <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          <button onclick={() => void toggleBan(channel)} class="text-sm font-medium text-zinc-300">
            {channel.banned ? 'Entsperren' : 'Sperren'}
          </button>
          {#if !channel.isDefault}
            <button onclick={() => openTransfer(channel)} class="text-sm font-medium text-zinc-300">
              Übertragen
            </button>
            <button
              onclick={() => void deleteChannel(channel)}
              class="text-sm font-medium text-red-400"
            >
              Löschen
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
          <SortHeader label="Kanal" column="name" {sort} {dir} {onSort} />
          <SortHeader label="Besitzer" column="owner" {sort} {dir} {onSort} />
          <SortHeader label="Videos" column="videoCount" {sort} {dir} {onSort} />
          <SortHeader label="Erstellt" column="createdAt" {sort} {dir} {onSort} />
          <th class="px-4 py-3 text-right">Aktionen</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each items as channel (channel.id)}
          <tr class="hover:bg-surface-2/50">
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
                      Standard
                    </span>
                  {/if}
                  {#if channel.banned}
                    <span
                      class="ml-1.5 rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400"
                    >
                      Gesperrt
                    </span>
                  {/if}
                  {#if channel.synced}
                    <span
                      class="ml-1.5 rounded-full bg-green-500/15 px-2 py-0.5 text-xs font-medium text-green-400"
                    >
                      Synchronisiert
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
              <button
                onclick={() => void toggleBan(channel)}
                class="mr-3 text-sm text-zinc-300 hover:underline"
              >
                {channel.banned ? 'Entsperren' : 'Sperren'}
              </button>
              {#if channel.isDefault}
                <span class="text-sm text-zinc-500">—</span>
              {:else}
                <button
                  onclick={() => openTransfer(channel)}
                  class="mr-3 text-sm text-zinc-300 hover:underline"
                >
                  Übertragen
                </button>
                <button
                  onclick={() => void deleteChannel(channel)}
                  class="text-sm text-red-400 hover:underline"
                >
                  Löschen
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
        {loadingMore ? 'Lädt …' : 'Mehr laden'}
      </button>
    </div>
  {/if}
{/if}

<TransferChannelDialog channel={transferChannel} bind:open={transferOpen} ontransferred={reload} />
