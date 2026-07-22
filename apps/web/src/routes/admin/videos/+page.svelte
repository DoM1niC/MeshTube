<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { goto } from '$app/navigation';
  import { SvelteSet } from 'svelte/reactivity';
  import type { VideoStatus, VideoVisibility } from '@meshtube/shared';
  import { formatRelativeTime } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import type { CommentMenuItem } from '$lib/menu';
  import MoveVideoDialog from '$lib/components/MoveVideoDialog.svelte';
  import Select from '$lib/components/Select.svelte';
  import SortHeader from '$lib/components/SortHeader.svelte';
  import { pressMenu } from '$lib/pressMenu';
  import { confirmDialog, toast, toggleActionMenu } from '$lib/ui.svelte';
  import type { AdminVideo, AdminVideoList } from './+page';

  let { data } = $props();

  // Shorts im Swipe-Feed öffnen, normale Videos in der Watch-Seite.
  const openHref = (video: AdminVideo) =>
    video.isShort ? `/shorts/${video.id}` : `/watch/${video.id}`;

  // Kontextmenü/Bottom-Sheet je Zeile (Rechtsklick/Langdruck) — dieselben Aktionen
  // wie die Inline-Buttons.
  function menuItems(video: AdminVideo): CommentMenuItem[] {
    return [
      { key: 'open', label: t('menu.open'), icon: 'open', onSelect: () => void goto(openHref(video)) },
      {
        key: 'edit',
        label: t('menu.edit'),
        icon: 'edit',
        onSelect: () => void goto(`/studio/videos/${video.id}`),
      },
      { key: 'move', label: t('menu.move'), icon: 'move', onSelect: () => openMove(video) },
      { key: 'log', label: t('menu.log'), icon: 'log', onSelect: () => void openLog(video) },
      {
        key: 'delete',
        label: t('menu.delete'),
        icon: 'delete',
        danger: true,
        onSelect: () => void deleteVideo(video),
      },
    ];
  }

  let statusFilter = $state('');
  let query = $state('');
  let videos = $state<AdminVideo[]>([...data.videos.items]);
  let nextCursor = $state<number | null>(data.videos.nextCursor);
  let loadingMore = $state(false);
  let sort = $state('createdAt');
  let dir = $state<'asc' | 'desc'>('desc');

  async function fetchPage(cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder, kein reaktiver State
    const params = new URLSearchParams();
    if (statusFilter) params.set('status', statusFilter);
    const q = query.trim();
    if (q) params.set('q', q);
    if (cursor) params.set('cursor', String(cursor));
    params.set('sort', sort);
    params.set('dir', dir);
    const res = await apiFetch(`/api/v1/admin/videos?${params.toString()}`);
    if (!res.ok) return null;
    return (await res.json()) as AdminVideoList;
  }

  // Header-Klick: gleiche Spalte → Richtung umkehren; neue Spalte → sinnvoller
  // Default (Datum absteigend, Text aufsteigend). Danach erste Seite neu laden.
  function onSort(column: string) {
    if (sort === column) dir = dir === 'asc' ? 'desc' : 'asc';
    else {
      sort = column;
      dir = column === 'createdAt' ? 'desc' : 'asc';
    }
    void runFilter();
  }

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    const page = await fetchPage(nextCursor);
    if (page) {
      videos = [...videos, ...page.items];
      nextCursor = page.nextCursor;
    }
    loadingMore = false;
  }

  // Transcoding-Log eines Videos (Nachprüfung ohne journalctl)
  let logOpen = $state(false);
  let logBusy = $state(false);
  let logVideoTitle = $state('');
  let logJob = $state<{
    type: string;
    status: string;
    error: string | null;
    log: string | null;
    attempts: number;
  } | null>(null);

  async function openLog(video: AdminVideo) {
    logVideoTitle = video.title;
    logJob = null;
    logOpen = true;
    logBusy = true;
    const res = await apiFetch(`/api/v1/admin/videos/${video.id}/transcode-log`);
    logBusy = false;
    if (res.ok) {
      logJob = await res.json();
    } else if (res.status === 404) {
      logJob = { type: '', status: '', error: null, log: null, attempts: 0 };
    } else {
      toast('Log konnte nicht geladen werden.', 'error');
      logOpen = false;
    }
  }

  // „Verschieben"-Modal (einzeln + Massen-Verschieben)
  let moveOpen = $state(false);
  let moveVideo = $state<{ id: string; title: string; channelId: string } | null>(null);
  let bulkMoveOpen = $state(false);

  function openMove(video: AdminVideo) {
    moveVideo = { id: video.id, title: video.title, channelId: video.channel.id };
    moveOpen = true;
  }

  async function afterMove() {
    await runFilter();
  }

  // ── Massenauswahl (Checkboxen) ───────────────────────────────────────
  const selected = new SvelteSet<string>();
  let bulkBusy = $state(false);
  const allSelected = $derived(videos.length > 0 && videos.every((v) => selected.has(v.id)));

  function toggle(id: string) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
  }
  function toggleAll() {
    if (allSelected) selected.clear();
    else for (const v of videos) selected.add(v.id);
  }

  async function bulkDelete() {
    const ids = [...selected];
    if (ids.length === 0 || bulkBusy) return;
    const ok = await confirmDialog({
      title: `${ids.length} Video${ids.length === 1 ? '' : 's'} löschen?`,
      message: `${ids.length} Video${ids.length === 1 ? '' : 's'} wird endgültig gelöscht — inklusive aller Dateien.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    bulkBusy = true;
    let done = 0;
    let failed = 0;
    for (const id of ids) {
      const res = await apiFetch(`/api/v1/admin/videos/${id}`, { method: 'DELETE' });
      if (res.ok) done++;
      else failed++;
    }
    bulkBusy = false;
    selected.clear();
    toast(
      failed ? `${done} gelöscht, ${failed} fehlgeschlagen.` : `${done} Video(s) gelöscht.`,
      failed ? 'error' : 'success',
    );
    await runFilter();
  }

  async function afterBulkMove() {
    selected.clear();
    await runFilter();
  }

  const statusLabels: Record<VideoStatus, { label: string; class: string }> = {
    uploading: { label: 'Upload läuft', class: 'bg-zinc-500/15 text-zinc-400' },
    queued: { label: 'Warteschlange', class: 'bg-amber-500/15 text-amber-400' },
    processing: { label: 'Verarbeitung', class: 'bg-blue-500/15 text-blue-400' },
    ready: { label: 'Bereit', class: 'bg-emerald-500/15 text-emerald-400' },
    failed: { label: 'Fehlgeschlagen', class: 'bg-red-500/15 text-red-400' },
  };
  const visibilityLabels: Record<VideoVisibility, string> = {
    public: 'Öffentlich',
    unlisted: 'Nicht gelistet',
    private: 'Privat',
  };

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void runFilter(), 300);
  }

  // Filter/Suche + Mod-Aktionen: erste Seite mit aktuellem Filter neu laden
  async function runFilter() {
    const page = await fetchPage(null);
    if (page) {
      videos = page.items;
      nextCursor = page.nextCursor;
    }
  }

  async function deleteVideo(video: AdminVideo) {
    const ok = await confirmDialog({
      title: 'Video löschen?',
      message: `„${video.title}" wird endgültig gelöscht — inklusive aller Dateien.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/videos/${video.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast('Video gelöscht.', 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Löschen fehlgeschlagen.', 'error');
    }
    await runFilter();
  }
</script>

<svelte:head>
  <title>Admin: Videos — MeshTube</title>
</svelte:head>

<div class="mb-4 flex flex-wrap gap-3">
  <Select
    bind:value={statusFilter}
    options={[
      { value: 'queued', label: 'Warteschlange' },
      { value: 'processing', label: 'Verarbeitung' },
      { value: 'ready', label: 'Bereit' },
      { value: 'failed', label: 'Fehlgeschlagen' },
    ]}
    placeholder="Alle Status"
    onChange={() => void runFilter()}
  />
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder="Videos suchen …"
    class="border-line bg-surface-2 focus:border-accent w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none"
  />
</div>

{#if videos.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">Keine Videos gefunden</p>
  </div>
{:else}
  {#if selected.size > 0}
    <div
      class="bg-surface-2 border-line mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-2.5"
    >
      <span class="text-sm font-medium">{selected.size} ausgewählt</span>
      <button type="button" onclick={toggleAll} class="text-accent text-sm hover:underline">
        {allSelected ? 'Auswahl aufheben' : 'Alle auswählen'}
      </button>
      <div class="ml-auto flex flex-wrap items-center gap-2">
        <button
          type="button"
          onclick={() => (bulkMoveOpen = true)}
          disabled={bulkBusy}
          class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
        >
          Verschieben
        </button>
        <button
          type="button"
          onclick={bulkDelete}
          disabled={bulkBusy}
          class="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50"
        >
          {bulkBusy ? 'Läuft …' : 'Löschen'}
        </button>
      </div>
    </div>
  {/if}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each videos as video (video.id)}
      <div
        class="border-line bg-surface-2/40 flex gap-3 rounded-xl border p-3 {selected.has(video.id)
          ? 'bg-accent/10'
          : ''}"
        data-menu-toggle="context"
        use:pressMenu={{
          onOpen: (e) =>
            toggleActionMenu({
              key: video.id,
              title: video.title,
              items: menuItems(video),
              x: e.x,
              y: e.y,
              variant: e.variant,
            }),
        }}
      >
        <input
          type="checkbox"
          checked={selected.has(video.id)}
          onchange={() => toggle(video.id)}
          aria-label="Video auswählen"
          class="accent-accent mt-1 h-4 w-4 shrink-0 cursor-pointer"
        />
        <a href={openHref(video)} class="shrink-0">
          <div class="bg-surface-3 h-14 w-[100px] overflow-hidden rounded">
            {#if video.thumbnailUrl}
              <img src={resolveUrl(video.thumbnailUrl)} alt="" class="h-full w-full object-cover" />
            {/if}
          </div>
        </a>
        <div class="min-w-0 flex-1">
          <a href={openHref(video)} class="line-clamp-2 text-sm font-medium">{video.title}</a>
          <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              class="rounded-full px-2 py-0.5 text-xs font-medium {statusLabels[video.status]
                .class}"
            >
              {statusLabels[video.status].label}
            </span>
            <span class="text-xs text-zinc-400">{visibilityLabels[video.visibility]}</span>
            {#if video.importedFrom}
              <span
                class="rounded-full bg-purple-500/15 px-2 py-0.5 text-xs font-medium text-purple-400"
              >
                Import
              </span>
            {/if}
          </div>
          <p class="mt-1 text-xs text-zinc-500">
            @{video.channel.handle} · {formatRelativeTime(video.createdAt)}
          </p>
          <div class="mt-2 flex gap-4">
            <a href="/studio/videos/{video.id}" class="text-sm font-medium text-zinc-300">
              Bearbeiten
            </a>
            <button onclick={() => openMove(video)} class="text-sm font-medium text-zinc-300">
              Verschieben
            </button>
            <button
              onclick={() => void openLog(video)}
              class="text-sm font-medium text-zinc-300"
            >
              Log
            </button>
            <button
              onclick={() => void deleteVideo(video)}
              class="text-sm font-medium text-red-400"
            >
              Löschen
            </button>
          </div>
        </div>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full min-w-[720px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <th class="w-10 px-4 py-3">
            <input
              type="checkbox"
              checked={allSelected}
              onchange={toggleAll}
              aria-label="Alle auswählen"
              class="accent-accent h-4 w-4 cursor-pointer align-middle"
            />
          </th>
          <SortHeader label="Video" column="title" {sort} {dir} {onSort} />
          <SortHeader label="Kanal" column="channel" {sort} {dir} {onSort} />
          <SortHeader label="Status" column="status" {sort} {dir} {onSort} />
          <SortHeader label="Sichtbarkeit" column="visibility" {sort} {dir} {onSort} />
          <th class="px-4 py-3">Quelle</th>
          <SortHeader label="Erstellt" column="createdAt" {sort} {dir} {onSort} />
          <th class="px-4 py-3 text-right">Aktionen</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each videos as video (video.id)}
          <tr
            class="hover:bg-surface-2/50 {selected.has(video.id) ? 'bg-accent/5' : ''}"
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) =>
                toggleActionMenu({
                  key: video.id,
                  title: video.title,
                  items: menuItems(video),
                  x: e.x,
                  y: e.y,
                  variant: e.variant,
                }),
            }}
          >
            <td class="px-4 py-3">
              <input
                type="checkbox"
                checked={selected.has(video.id)}
                onchange={() => toggle(video.id)}
                aria-label="Video auswählen"
                class="accent-accent h-4 w-4 cursor-pointer align-middle"
              />
            </td>
            <td class="px-4 py-3">
              <div class="flex items-center gap-3">
                <div class="bg-surface-3 h-10 w-[71px] shrink-0 overflow-hidden rounded">
                  {#if video.thumbnailUrl}
                    <img
                      src={resolveUrl(video.thumbnailUrl)}
                      alt=""
                      class="h-full w-full object-cover"
                    />
                  {/if}
                </div>
                <a href={openHref(video)} class="line-clamp-2 max-w-44 font-medium hover:underline">
                  {video.title}
                </a>
              </div>
            </td>
            <td class="px-4 py-3">
              <a href="/channel/@{video.channel.handle}" class="text-zinc-400 hover:underline">
                @{video.channel.handle}
              </a>
            </td>
            <td class="px-4 py-3">
              <span
                class="rounded-full px-2.5 py-1 text-xs font-medium {statusLabels[video.status]
                  .class}"
              >
                {statusLabels[video.status].label}
              </span>
            </td>
            <td class="px-4 py-3 text-zinc-400">{visibilityLabels[video.visibility]}</td>
            <td class="px-4 py-3">
              {#if video.importedFrom}
                <span
                  class="rounded-full bg-purple-500/15 px-2.5 py-1 text-xs font-medium text-purple-400"
                  title={video.importedFrom}
                >
                  Import
                </span>
              {:else}
                <span class="text-zinc-500">—</span>
              {/if}
            </td>
            <td class="px-4 py-3 text-zinc-400">{formatRelativeTime(video.createdAt)}</td>
            <td class="px-4 py-3 text-right">
              <div class="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                <a href="/studio/videos/{video.id}" class="text-sm text-zinc-300 hover:underline">
                  Bearbeiten
                </a>
                <button
                  onclick={() => openMove(video)}
                  class="text-sm text-zinc-300 hover:underline"
                >
                  Verschieben
                </button>
                <button
                  onclick={() => void openLog(video)}
                  class="text-sm text-zinc-300 hover:underline"
                >
                  Log
                </button>
                <button
                  onclick={() => void deleteVideo(video)}
                  class="text-sm text-red-400 hover:underline"
                >
                  Löschen
                </button>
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
        {loadingMore ? 'Lädt …' : 'Mehr laden'}
      </button>
    </div>
  {/if}
{/if}

<MoveVideoDialog video={moveVideo} bind:open={moveOpen} onmoved={afterMove} />
<MoveVideoDialog
  video={null}
  bulkIds={[...selected]}
  bind:open={bulkMoveOpen}
  onmoved={afterBulkMove}
/>

{#if logOpen}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget) logOpen = false;
    }}
  >
    <div
      class="border-line bg-surface-2 flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border shadow-2xl"
      role="dialog"
      aria-modal="true"
      aria-label="Transcoding-Log"
    >
      <div class="border-line flex items-center justify-between gap-3 border-b p-4">
        <div class="min-w-0">
          <h2 class="text-lg font-bold">Transcoding-Log</h2>
          <p class="truncate text-xs text-zinc-500">{logVideoTitle}</p>
        </div>
        <button
          onclick={() => (logOpen = false)}
          class="hover:bg-surface-2 shrink-0 rounded-lg p-2 text-zinc-400"
          aria-label="Schließen"
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-auto p-4">
        {#if logBusy}
          <p class="py-8 text-center text-sm text-zinc-500">Lädt …</p>
        {:else if !logJob || (!logJob.status && !logJob.log && !logJob.error)}
          <p class="py-8 text-center text-sm text-zinc-500">
            Kein Transcoding-Job für dieses Video gefunden.
          </p>
        {:else}
          <div class="mb-3 flex flex-wrap gap-2 text-xs">
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >Typ: {logJob.type || '—'}</span
            >
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >Status: {logJob.status || '—'}</span
            >
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >Versuche: {logJob.attempts}</span
            >
          </div>
          {#if logJob.error}
            <div class="mb-3 rounded-lg bg-red-500/10 p-3 text-sm break-words text-red-300">
              {logJob.error}
            </div>
          {/if}
          {#if logJob.log}
            <pre
              class="bg-surface-2/60 overflow-auto rounded-lg p-3 text-xs leading-relaxed whitespace-pre-wrap text-zinc-300">{logJob.log}</pre>
          {:else}
            <p class="text-sm text-zinc-500">
              Für diesen Job wurde (noch) kein Log erfasst — es erscheint ab dem nächsten
              Transcoding-Lauf mit aktualisiertem Runner.
            </p>
          {/if}
        {/if}
      </div>
    </div>
  </div>
{/if}
