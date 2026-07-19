<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { SvelteSet } from 'svelte/reactivity';
  import type { PublicVideo, VideoStatus, VideoVisibility } from '@meshtube/shared';
  import { formatRelativeTime } from '$lib/format';
  import QuotaUsage from '$lib/components/QuotaUsage.svelte';
  import Select from '$lib/components/Select.svelte';
  import SortHeader from '$lib/components/SortHeader.svelte';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  let { data } = $props();

  // Video-Liste mit „Mehr laden"-Paginierung (sonst wird das Studio ewig lang)
  let items = $state<PublicVideo[]>([...data.videos.items]);
  let nextCursor = $state<number | null>(data.videos.nextCursor);
  let loadingMore = $state(false);
  let sort = $state('createdAt');
  let dir = $state<'asc' | 'desc'>('desc');

  async function fetchPage(cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder, kein reaktiver State
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', String(cursor));
    params.set('sort', sort);
    params.set('dir', dir);
    const res = await apiFetch(`/api/v1/videos/mine?${params.toString()}`);
    if (!res.ok) return null;
    return (await res.json()) as { items: PublicVideo[]; nextCursor: number | null };
  }

  // Header-Klick: gleiche Spalte → Richtung umkehren; neue Spalte → sinnvoller
  // Default (Datum absteigend, Text aufsteigend). Danach erste Seite neu laden.
  function onSort(column: string) {
    if (sort === column) dir = dir === 'asc' ? 'desc' : 'asc';
    else {
      sort = column;
      dir = column === 'createdAt' ? 'desc' : 'asc';
    }
    void refresh();
  }

  // Nach Mod-Aktionen (Löschen/Verschieben): erste Seite neu laden
  async function refresh() {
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

  // Polling: nur Status/Fortschritt der bereits geladenen Videos aktualisieren,
  // ohne die Liste (inkl. nachgeladener Seiten) zurückzusetzen.
  async function refreshProgress() {
    const page = await fetchPage(null);
    if (!page) return;
    const byId = new Map(page.items.map((v) => [v.id, v]));
    items = items.map((v) => byId.get(v.id) ?? v);
  }

  // ── Massenauswahl (Checkboxen) ───────────────────────────────────────
  const selected = new SvelteSet<string>();
  let bulkMoveChannel = $state('');
  let bulkBusy = $state(false);

  const allSelected = $derived(items.length > 0 && items.every((v) => selected.has(v.id)));
  // Kanäle, in die verschoben werden darf (mehr als der aktuelle Kanal nötig)
  const moveTargets = $derived(data.channels ?? []);

  function toggle(id: string) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
  }
  function toggleAll() {
    if (allSelected) selected.clear();
    else for (const v of items) selected.add(v.id);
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
      const res = await apiFetch(`/api/v1/videos/${id}`, { method: 'DELETE' });
      if (res.ok) done++;
      else failed++;
    }
    bulkBusy = false;
    selected.clear();
    toast(
      failed ? `${done} gelöscht, ${failed} fehlgeschlagen.` : `${done} Video(s) gelöscht.`,
      failed ? 'error' : 'success',
    );
    await refresh();
  }

  // Massen-Download: sequenzielle Einzel-Downloads (nur herunterladbare Videos).
  // Kein ZIP-Endpunkt/Dependency — der Browser lädt jede Datei einzeln.
  async function bulkDownload() {
    const dl = [...selected]
      .map((id) => items.find((v) => v.id === id))
      .filter((v): v is PublicVideo => Boolean(v?.downloadable));
    if (dl.length === 0) {
      toast('Keines der ausgewählten Videos ist herunterladbar.', 'error');
      return;
    }
    for (const v of dl) {
      const a = document.createElement('a');
      a.href = resolveUrl(`/api/v1/videos/${v.id}/download`);
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      await new Promise((r) => setTimeout(r, 700));
    }
    toast(
      dl.length < selected.size
        ? `${dl.length} Download(s) gestartet (nicht herunterladbare übersprungen).`
        : `${dl.length} Download(s) gestartet.`,
      'success',
    );
  }

  async function bulkMove() {
    const ids = [...selected];
    if (ids.length === 0 || !bulkMoveChannel || bulkBusy) return;
    const target = moveTargets.find((c) => c.id === bulkMoveChannel);
    bulkBusy = true;
    let done = 0;
    let failed = 0;
    for (const id of ids) {
      const res = await apiFetch(`/api/v1/videos/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: bulkMoveChannel }),
      });
      if (res.ok) done++;
      else failed++;
    }
    bulkBusy = false;
    selected.clear();
    bulkMoveChannel = '';
    toast(
      failed
        ? `${done} verschoben, ${failed} fehlgeschlagen.`
        : `${done} Video(s) nach „${target?.name}“ verschoben.`,
      failed ? 'error' : 'success',
    );
    await refresh();
  }

  // Solange Videos verarbeitet werden, Status alle 5 s aktualisieren
  $effect(() => {
    const active = items.some((v) => v.status === 'queued' || v.status === 'processing');
    if (!active) return;
    const timer = setInterval(() => void refreshProgress(), 5000);
    return () => clearInterval(timer);
  });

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

  async function deleteVideo(id: string, title: string) {
    const ok = await confirmDialog({
      title: 'Video löschen?',
      message: `„${title}" wird endgültig gelöscht — inklusive aller Dateien.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/videos/${id}`, { method: 'DELETE' });
    if (res.ok) toast('Video gelöscht.', 'success');
    else toast('Löschen fehlgeschlagen.', 'error');
    await refresh();
  }
</script>

<svelte:head>
  <title>Studio — MeshTube</title>
</svelte:head>

<!-- Titel + Aktionen erst ab lg nebeneinander — mit 5 Pillen wird die Reihe
     im sm-Bereich sonst zu breit und der Upload-Button bricht um -->
<div class="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
  <h1 class="flex items-center gap-2 text-xl font-bold sm:text-2xl">
    <svg
      class="text-accent h-6 w-6 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M4.5 6h8A1.5 1.5 0 0 1 14 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 3 16.5v-9A1.5 1.5 0 0 1 4.5 6z"
      />
      <path stroke-linecap="round" stroke-linejoin="round" d="M14 10.2 21 7v10l-7-3.2" />
    </svg>
    Studio — Meine Videos
  </h1>
  <div class="flex flex-wrap gap-2">
    {#if data.config?.livestreaming}
      <a
        href="/studio/live"
        class="flex items-center gap-1.5 rounded-full border border-red-500/40 px-3 py-1.5 text-sm font-medium whitespace-nowrap text-red-400 hover:bg-red-500/10 sm:px-4"
      >
        <span class="h-1.5 w-1.5 rounded-full bg-red-500"></span>
        Live gehen
      </a>
    {/if}
    <a
      href="/studio/analytics"
      class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap sm:px-4"
    >
      Analytics
    </a>
    <a
      href="/studio/comments"
      class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap sm:px-4"
    >
      Kommentare
    </a>
    <a
      href="/studio/channels"
      class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap sm:px-4"
    >
      Meine Kanäle
    </a>
    <a
      href="/upload"
      class="bg-accent hover:bg-accent-hover ml-auto rounded-full px-3 py-1.5 text-sm font-semibold whitespace-nowrap text-white lg:ml-0 sm:px-4"
    >
      + Upload
    </a>
  </div>
</div>

<!-- Speicherkontingent: im Studio immer sichtbar (auch bei „unbegrenzt") -->
<QuotaUsage always class="mb-5 max-w-md" />

{#if items.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="mb-2 font-medium">Noch keine Videos</p>
    <p class="text-sm">
      Lade dein erstes Video über <a href="/upload" class="text-accent underline">Upload</a> hoch.
    </p>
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
        {#if moveTargets.length > 1}
          <Select
            bind:value={bulkMoveChannel}
            options={moveTargets.map((ch) => ({ value: ch.id, label: ch.name }))}
            placeholder="Verschieben nach …"
            disabled={bulkBusy}
            ariaLabel="Zielkanal"
            wrapperClass="min-w-44"
            class="py-1.5"
          />
          <button
            type="button"
            onclick={bulkMove}
            disabled={!bulkMoveChannel || bulkBusy}
            class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
          >
            Verschieben
          </button>
        {/if}
        <button
          type="button"
          onclick={bulkDownload}
          disabled={bulkBusy}
          class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
        >
          Herunterladen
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
    {#each items as video (video.id)}
      <div
        class="border-line bg-surface-2/40 flex gap-3 rounded-xl border p-3 {selected.has(video.id)
          ? 'bg-accent/10'
          : ''}"
      >
        <input
          type="checkbox"
          checked={selected.has(video.id)}
          onchange={() => toggle(video.id)}
          aria-label="Video auswählen"
          class="accent-accent mt-1 h-4 w-4 shrink-0 cursor-pointer"
        />
        <a href="/watch/{video.id}" class="shrink-0">
          <div class="bg-surface-3 h-14 w-[100px] overflow-hidden rounded">
            {#if video.thumbnailUrl}
              <img src={resolveUrl(video.thumbnailUrl)} alt="" class="h-full w-full object-cover" />
            {/if}
          </div>
        </a>
        <div class="min-w-0 flex-1">
          <a href="/watch/{video.id}" class="line-clamp-2 text-sm font-medium">{video.title}</a>
          <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              class="rounded-full px-2 py-0.5 text-xs font-medium {statusLabels[video.status]
                .class}"
            >
              {statusLabels[video.status].label}{video.status === 'processing' &&
              video.processingProgress !== undefined
                ? ` ${video.processingProgress} %`
                : ''}
            </span>
            <span class="text-xs text-zinc-400">{visibilityLabels[video.visibility]}</span>
          </div>
          {#if video.publishedAt !== null && video.publishedAt > Date.now()}
            <p class="mt-1 text-xs text-amber-400">
              Geplant: {new Date(video.publishedAt).toLocaleString('de-DE', {
                dateStyle: 'short',
                timeStyle: 'short',
              })}
            </p>
          {/if}
          <p class="mt-1 text-xs text-zinc-500">
            @{video.channel.handle} · {formatRelativeTime(video.createdAt)}
          </p>
          <div class="mt-2 flex gap-4">
            <a href="/studio/videos/{video.id}" class="text-accent text-sm font-medium">
              Bearbeiten
            </a>
            <button
              onclick={() => deleteVideo(video.id, video.title)}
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
    <table class="w-full min-w-[680px] text-left text-sm">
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
          <th class="px-4 py-3">Kanal</th>
          <SortHeader label="Status" column="status" {sort} {dir} {onSort} />
          <SortHeader label="Sichtbarkeit" column="visibility" {sort} {dir} {onSort} />
          <SortHeader label="Erstellt" column="createdAt" {sort} {dir} {onSort} />
          <th class="px-4 py-3 text-right">Aktionen</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each items as video (video.id)}
          <tr class="hover:bg-surface-2/50 {selected.has(video.id) ? 'bg-accent/5' : ''}">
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
              <a href="/watch/{video.id}" class="group flex items-center gap-3">
                <div class="bg-surface-3 h-10 w-[71px] shrink-0 overflow-hidden rounded">
                  {#if video.thumbnailUrl}
                    <img
                      src={resolveUrl(video.thumbnailUrl)}
                      alt=""
                      class="h-full w-full object-cover"
                    />
                  {/if}
                </div>
                <span class="line-clamp-2 max-w-64 font-medium group-hover:underline">
                  {video.title}
                </span>
              </a>
            </td>
            <td class="px-4 py-3 text-zinc-400">@{video.channel.handle}</td>
            <td class="px-4 py-3">
              <span
                class="rounded-full px-2.5 py-1 text-xs font-medium {statusLabels[video.status]
                  .class}"
              >
                {statusLabels[video.status].label}{video.status === 'processing' &&
                video.processingProgress !== undefined
                  ? ` ${video.processingProgress} %`
                  : ''}
              </span>
            </td>
            <td class="px-4 py-3 text-zinc-400">
              {visibilityLabels[video.visibility]}
              {#if video.publishedAt !== null && video.publishedAt > Date.now()}
                <span class="mt-0.5 block text-xs text-amber-400">
                  Geplant: {new Date(video.publishedAt).toLocaleString('de-DE', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                </span>
              {/if}
            </td>
            <td class="px-4 py-3 text-zinc-400">{formatRelativeTime(video.createdAt)}</td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
              <a href="/studio/videos/{video.id}" class="text-accent text-sm hover:underline">
                Bearbeiten
              </a>
              <button
                onclick={() => deleteVideo(video.id, video.title)}
                class="ml-3 text-sm text-red-400 hover:underline"
              >
                Löschen
              </button>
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
