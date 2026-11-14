<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { goto } from '$app/navigation';
  import { SvelteSet } from 'svelte/reactivity';
  import type { PublicVideo, VideoStatus, VideoVisibility } from '@meshtube/shared';
  import { formatRelativeTime } from '#lib/format.ts';
  import { getLocale, t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { categoryName } from '#lib/categories.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import QuotaUsage from '#lib/components/QuotaUsage.svelte';
  import Select from '#lib/components/Select.svelte';
  import SortHeader from '#lib/components/SortHeader.svelte';
  import TagInput from '#lib/components/TagInput.svelte';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let { data } = $props();

  /** Art der Videos in der Liste — '' = keine Einschränkung */
  type MyVideoType = '' | 'video' | 'short';

  // Kontextmenü/Bottom-Sheet je Zeile (Rechtsklick/Langdruck).
  function menuItems(video: PublicVideo): CommentMenuItem[] {
    return [
      {
        key: 'open',
        label: t('menu.open'),
        icon: 'open',
        onSelect: () => void goto(openHref(video)),
      },
      {
        key: 'edit',
        label: t('menu.edit'),
        icon: 'edit',
        onSelect: () => void goto(`/studio/videos/${video.id}`),
      },
      {
        key: 'delete',
        label: t('menu.delete'),
        icon: 'delete',
        danger: true,
        onSelect: () => void deleteVideo(video.id, video.title),
      },
    ];
  }

  // Video-Liste mit „Mehr laden"-Paginierung (sonst wird das Studio ewig lang)
  let items = $state<PublicVideo[]>(untrack(() => [...data.videos.items]));
  let nextCursor = $state<number | null>(untrack(() => data.videos.nextCursor));
  let loadingMore = $state(false);
  let sort = $state('createdAt');
  let dir = $state<'asc' | 'desc'>('desc');
  // Titel-Suche (wie im Admin-Bereich): debounced, lädt die erste Seite neu
  let query = $state('');
  let channelFilter = $state(''); // '' = alle eigenen Kanäle
  // Art-Filter: '' = Videos UND Shorts. Wirkt serverseitig (siehe fetchPage) —
  // die Liste paginiert per OFFSET, im Client zu filtern gäbe halbleere Seiten.
  let typeFilter = $state<MyVideoType>('');
  let searchDebounce: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput() {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => void refresh(), 300);
  }

  // Shorts öffnen im vertikalen Shorts-Player, normale Videos auf der Watch-Seite.
  function openHref(video: PublicVideo): string {
    return video.isShort ? `/shorts/${video.id}` : `/watch/${video.id}`;
  }

  async function fetchPage(cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder, kein reaktiver State
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', String(cursor));
    params.set('sort', sort);
    params.set('dir', dir);
    const q = query.trim();
    if (q) params.set('q', q);
    if (channelFilter) params.set('channel', channelFilter);
    if (typeFilter) params.set('type', typeFilter);
    const res = await apiFetch(`/api/v1/videos/mine?${params.toString()}`).catch(() => null);
    if (!res?.ok) return null;
    return (await res.json()) as { items: PublicVideo[]; nextCursor: number | null };
  }

  // Art-Filter (Chips wie auf der Suchseite) — Labels sind schon übersetzt
  const typeFilters: [value: MyVideoType, labelKey: MessageKey][] = [
    ['', 'feed.all'],
    ['video', 'feed.videos'],
    ['short', 'nav.shorts'],
  ];
  function setTypeFilter(value: MyVideoType) {
    if (typeFilter === value) return;
    typeFilter = value;
    // Auswahl leeren wie beim Kanal-Filter: sonst träfe eine Massenaktion
    // Videos, die gar nicht mehr in der Liste stehen.
    selected.clear();
    void refresh();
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
  // Die Kontingent-Anzeige lädt sich selbst nur einmal. Nach jedem Löschen
  // (einzeln oder mehrere) stünde dort sonst der alte Wert, bis jemand die
  // Seite neu lädt — genau in dem Moment will man aber sehen, was das Löschen
  // gebracht hat.
  let quotaUsage: QuotaUsage | undefined = $state();

  // Zähler gegen veraltete Antworten: Tippt man weiter oder wechselt den Filter,
  // während eine Abfrage läuft, darf die ältere (langsamere) Antwort die neuere
  // Liste nicht überschreiben bzw. eine Seite des alten Filters anhängen.
  let listSeq = 0;

  async function refresh() {
    const seq = ++listSeq;
    const page = await fetchPage(null).catch(() => null);
    if (seq !== listSeq) return;
    if (page) {
      items = page.items;
      nextCursor = page.nextCursor;
    }
    void quotaUsage?.refresh();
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
      }
    } catch {
      /* Netzfehler: „Mehr laden" bleibt für einen neuen Versuch stehen */
    } finally {
      loadingMore = false;
    }
  }

  // Polling: nur Status/Fortschritt der bereits geladenen Videos aktualisieren,
  // ohne die Liste (inkl. nachgeladener Seiten) zurückzusetzen.
  // Gefragt wird gezielt nach den Videos in Verarbeitung (`ids=`, Server deckelt
  // bei 100): Die erste Seite der Liste zu holen, ließ alles auf nachgeladenen
  // Seiten für immer auf „wird verarbeitet" stehen.
  async function refreshProgress() {
    const pending = items
      .filter((v) => v.status === 'queued' || v.status === 'processing')
      .slice(0, 100)
      .map((v) => v.id);
    if (pending.length === 0) return;
    const seq = listSeq;
    const page = await apiFetch(`/api/v1/videos/mine?ids=${pending.join(',')}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ items: PublicVideo[] }>) : null))
      .catch(() => null);
    // Liste inzwischen neu geladen (Suche, Filter, Löschen): Antwort gehört zur alten
    if (!page || seq !== listSeq) return;
    const byId = new Map(page.items.map((v) => [v.id, v]));
    // Die endgültige Größe (storage_bytes) steht erst nach dem Transcode fest.
    // Beim Statuswechsel — typisch „wird verarbeitet" → „fertig" — wächst der
    // belegte Speicher also sprunghaft; nur dann nachladen, nicht alle 5 s.
    const statusChanged = items.some((v) => {
      const next = byId.get(v.id);
      return next !== undefined && next.status !== v.status;
    });
    items = items.map((v) => byId.get(v.id) ?? v);
    if (statusChanged) void quotaUsage?.refresh();
  }

  // ── Massenauswahl (Checkboxen) ───────────────────────────────────────
  const selected = new SvelteSet<string>();
  let bulkMoveChannel = $state('');
  let bulkCategory = $state('');
  let bulkTags = $state<string[]>([]);
  let bulkBusy = $state(false);

  const allSelected = $derived(items.length > 0 && items.every((v) => selected.has(v.id)));
  // Kanäle, in die verschoben werden darf (mehr als der aktuelle Kanal nötig)
  const moveTargets = $derived(data.channels ?? []);
  const categoryOptions = $derived(
    (data.categories ?? []).map((c) => ({ value: c.id, label: categoryName(c) })),
  );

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
      title:
        ids.length === 1
          ? t('studio.bulkDeleteTitleOne')
          : t('studio.bulkDeleteTitleMany', { count: ids.length }),
      message:
        ids.length === 1
          ? t('studio.bulkDeleteMessageOne')
          : t('studio.bulkDeleteMessageMany', { count: ids.length }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    bulkBusy = true;
    let done = 0;
    let failed = 0;
    for (const id of ids) {
      // Netzfehler zählt als Fehlschlag — ein Wurf ließe bulkBusy für immer stehen
      const res = await apiFetch(`/api/v1/videos/${id}`, { method: 'DELETE' }).catch(() => null);
      if (res?.ok) done++;
      else failed++;
    }
    bulkBusy = false;
    selected.clear();
    toast(
      failed
        ? t('studio.bulkDeleteResultPartial', { done, failed })
        : t('studio.bulkDeleteResultSuccess', { count: done }),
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
      toast(t('studio.bulkDownloadNone'), 'error');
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
        ? t('studio.bulkDownloadStartedSkipped', { count: dl.length })
        : t('studio.bulkDownloadStarted', { count: dl.length }),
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
      }).catch(() => null);
      if (res?.ok) done++;
      else failed++;
    }
    bulkBusy = false;
    selected.clear();
    bulkMoveChannel = '';
    toast(
      failed
        ? t('studio.bulkMoveResultPartial', { done, failed })
        : t('studio.bulkMoveResultSuccess', { count: done, channel: target?.name ?? '' }),
      failed ? 'error' : 'success',
    );
    await refresh();
  }

  // Massen-Kategorie: setzt die Kategorie aller Ausgewählten (überschreibt).
  async function bulkSetCategory() {
    const ids = [...selected];
    if (ids.length === 0 || !bulkCategory || bulkBusy) return;
    const cat = (data.categories ?? []).find((c) => c.id === bulkCategory);
    bulkBusy = true;
    let done = 0;
    let failed = 0;
    for (const id of ids) {
      const res = await apiFetch(`/api/v1/videos/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryId: bulkCategory }),
      }).catch(() => null);
      if (res?.ok) done++;
      else failed++;
    }
    bulkBusy = false;
    selected.clear();
    bulkCategory = '';
    toast(
      failed
        ? t('studio.bulkCategoryResultPartial', { done, failed })
        : t('studio.bulkCategoryResultSuccess', {
            count: done,
            category: cat ? categoryName(cat) : '',
          }),
      failed ? 'error' : 'success',
    );
    await refresh();
  }

  // Massen-Tags: HÄNGT die Tags an die bestehenden an (dedupliziert, max. 10) —
  // so bleiben die individuellen Tags jedes Videos erhalten.
  async function bulkAddTags() {
    const ids = [...selected];
    const add = bulkTags.map((tag) => tag.toLowerCase().trim()).filter(Boolean);
    if (ids.length === 0 || add.length === 0 || bulkBusy) return;
    bulkBusy = true;
    let done = 0;
    let failed = 0;
    for (const id of ids) {
      const v = items.find((x) => x.id === id);
      if (!v) {
        failed++;
        continue;
      }
      const merged = [...new Set([...v.tags, ...add])].slice(0, 10);
      const res = await apiFetch(`/api/v1/videos/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags: merged }),
      }).catch(() => null);
      if (res?.ok) done++;
      else failed++;
    }
    bulkBusy = false;
    selected.clear();
    bulkTags = [];
    toast(
      failed
        ? t('studio.bulkTagsResultPartial', { done, failed })
        : t('studio.bulkTagsResultSuccess', { count: done }),
      failed ? 'error' : 'success',
    );
    await refresh();
  }

  // Solange Videos verarbeitet werden, Status alle 5 s aktualisieren
  $effect(() => {
    const active = items.some((v) => v.status === 'queued' || v.status === 'processing');
    if (!active) return;
    return pollWhileVisible(() => void refreshProgress(), 5000);
  });

  const statusLabels: Record<VideoStatus, { labelKey: MessageKey; class: string }> = {
    uploading: { labelKey: 'studio.statusUploading', class: 'bg-zinc-500/15 text-zinc-400' },
    queued: { labelKey: 'studio.statusQueued', class: 'bg-amber-500/15 text-amber-400' },
    processing: { labelKey: 'studio.statusProcessing', class: 'bg-blue-500/15 text-blue-400' },
    ready: { labelKey: 'studio.statusReady', class: 'bg-emerald-500/15 text-emerald-400' },
    failed: { labelKey: 'studio.statusFailed', class: 'bg-red-500/15 text-red-400' },
  };
  const visibilityLabels: Record<VideoVisibility, MessageKey> = {
    public: 'studio.visibilityPublic',
    unlisted: 'studio.visibilityUnlisted',
    private: 'studio.visibilityPrivate',
    circle: 'studio.visibilityCircle',
  };

  async function deleteVideo(id: string, title: string) {
    const ok = await confirmDialog({
      title: t('studio.deleteVideoTitle'),
      message: t('studio.deleteVideoMessage', { title }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/videos/${id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) toast(t('studio.videoDeleted'), 'success');
    else toast(t('studio.deleteFailed'), 'error');
    await refresh();
  }
</script>

<svelte:head>
  <title>{pageTitle(t('studio.pageTitle'))}</title>
</svelte:head>

<!-- Titel + Aktionen erst ab lg nebeneinander — mit 5 Pillen wird die Reihe
     im sm-Bereich sonst zu breit und der Upload-Button bricht um -->
<div class="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
  <h1 class="flex items-center gap-2 text-xl font-bold sm:text-2xl">
    <svg
      class="text-accent-text h-6 w-6 shrink-0"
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
    {t('studio.myVideosHeading')}
  </h1>
  <div class="flex flex-wrap gap-2">
    {#if data.config?.livestreaming}
      <a
        href="/studio/live"
        class="flex items-center gap-1.5 rounded-full border border-red-500/40 px-3 py-1.5 text-sm font-medium whitespace-nowrap text-red-400 hover:bg-red-500/10 sm:px-4"
      >
        <span class="h-1.5 w-1.5 rounded-full bg-red-500"></span>
        {t('studio.goLive')}
      </a>
    {/if}
    <a
      href="/studio/analytics"
      class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap sm:px-4"
    >
      {t('studio.analytics')}
    </a>
    <a
      href="/studio/comments"
      class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap sm:px-4"
    >
      {t('studio.comments')}
    </a>
    <a
      href="/studio/subscribers"
      class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap sm:px-4"
    >
      {t('studio.subscribers')}
    </a>
    <a
      href="/studio/channels"
      class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-sm font-medium whitespace-nowrap sm:px-4"
    >
      {t('studio.myChannels')}
    </a>
    <a
      href="/upload"
      class="bg-accent hover:bg-accent-hover ml-auto rounded-full px-3 py-1.5 text-sm font-semibold whitespace-nowrap text-white lg:ml-0 sm:px-4"
    >
      {t('studio.uploadButton')}
    </a>
  </div>
</div>

<!-- Speicherkontingent: im Studio immer sichtbar (auch bei „unbegrenzt") -->
<QuotaUsage bind:this={quotaUsage} always class="mb-5 max-w-md" />

<div class="mb-4 flex flex-wrap items-center gap-2">
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder={t('studio.searchVideosPlaceholder')}
    class="border-line bg-surface-2 focus:border-accent min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none sm:max-w-sm sm:flex-none sm:w-80"
  />
  <!-- w-full unter sm: die Chips brechen auf eine eigene Zeile um, statt dem
       Suchfeld (flex-1) die Breite wegzunehmen -->
  <div class="flex w-full gap-2 sm:w-auto" role="group" aria-label={t('studio.filterByType')}>
    {#each typeFilters as [value, labelKey] (value)}
      {@const active = typeFilter === value}
      <button
        type="button"
        onclick={() => setTypeFilter(value)}
        aria-pressed={active}
        class="rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors {active
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
      >
        {t(labelKey)}
      </button>
    {/each}
  </div>
  {#if moveTargets.length > 1}
    <div class="w-52 shrink-0">
      <Select
        value={channelFilter}
        options={[
          { value: '', label: t('studio.allChannels') },
          ...moveTargets.map((ch) => ({ value: ch.id, label: ch.name })),
        ]}
        ariaLabel={t('studio.filterByChannel')}
        onChange={(v) => {
          channelFilter = v;
          selected.clear();
          void refresh();
        }}
      />
    </div>
  {/if}
</div>

{#if items.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="mb-2 font-medium">{t('studio.noVideosYet')}</p>
    <p class="text-sm">
      {t('studio.noVideosHintBefore')}
      <a href="/upload" class="text-accent-text underline">{t('studio.noVideosHintLink')}</a>
      {t('studio.noVideosHintAfter')}
    </p>
  </div>
{:else}
  {#if selected.size > 0}
    <div class="bg-surface-2 border-line mb-3 rounded-xl border px-4 py-2.5">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span class="text-sm font-medium"
          >{t('studio.selectedCount', { count: selected.size })}</span
        >
        <button type="button" onclick={toggleAll} class="text-accent-text text-sm hover:underline">
          {allSelected ? t('studio.clearSelection') : t('studio.selectAll')}
        </button>
        <div class="ml-auto flex flex-wrap items-center gap-2">
          {#if moveTargets.length > 1}
            <Select
              bind:value={bulkMoveChannel}
              options={moveTargets.map((ch) => ({ value: ch.id, label: ch.name }))}
              placeholder={t('studio.moveToPlaceholder')}
              disabled={bulkBusy}
              ariaLabel={t('studio.targetChannel')}
              wrapperClass="min-w-44"
              class="py-1.5"
            />
            <button
              type="button"
              onclick={bulkMove}
              disabled={!bulkMoveChannel || bulkBusy}
              class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
            >
              {t('studio.move')}
            </button>
          {/if}
          <button
            type="button"
            onclick={bulkDownload}
            disabled={bulkBusy}
            class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
          >
            {t('studio.download')}
          </button>
          <button
            type="button"
            onclick={bulkDelete}
            disabled={bulkBusy}
            class="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50"
          >
            {bulkBusy ? t('studio.busyRunning') : t('common.delete')}
          </button>
        </div>
      </div>
      <!-- Massen-Zuweisung: Kategorie setzen + Tags anhängen -->
      <div class="border-line mt-2.5 flex flex-wrap items-center gap-2 border-t pt-2.5">
        {#if categoryOptions.length > 0}
          <Select
            bind:value={bulkCategory}
            options={categoryOptions}
            placeholder={t('studio.bulkCategoryPlaceholder')}
            disabled={bulkBusy}
            ariaLabel={t('studio.bulkCategoryAssign')}
            wrapperClass="min-w-44"
            class="py-1.5"
          />
          <button
            type="button"
            onclick={bulkSetCategory}
            disabled={!bulkCategory || bulkBusy}
            class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
          >
            {t('studio.assign')}
          </button>
        {/if}
        <div class="min-w-52 flex-1">
          <TagInput bind:tags={bulkTags} />
        </div>
        <button
          type="button"
          onclick={bulkAddTags}
          disabled={bulkTags.length === 0 || bulkBusy}
          class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
        >
          {t('studio.bulkTagsAdd')}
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
          aria-label={t('studio.selectVideo')}
          class="accent-accent mt-1 h-4 w-4 shrink-0 cursor-pointer"
        />
        <a href={openHref(video)} class="shrink-0">
          <div class="bg-surface-3 h-14 w-[100px] overflow-hidden rounded">
            {#if video.thumbnailUrl}
              <img src={thumbUrl(video.thumbnailUrl)} alt="" class="h-full w-full object-cover" />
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
              {t(statusLabels[video.status].labelKey)}{video.status === 'processing' &&
              video.processingProgress !== undefined
                ? ` ${video.processingProgress} %`
                : ''}
            </span>
            <span class="text-xs text-zinc-400">{t(visibilityLabels[video.visibility])}</span>
          </div>
          {#if video.publishedAt !== null && video.publishedAt > Date.now()}
            <p class="mt-1 text-xs text-amber-400">
              {t('studio.scheduledFor', {
                date: new Date(video.publishedAt).toLocaleString(getLocale(), {
                  dateStyle: 'short',
                  timeStyle: 'short',
                }),
              })}
            </p>
          {/if}
          <p class="mt-1 text-xs text-zinc-500">
            @{video.channel.handle} · {formatRelativeTime(video.createdAt)}
          </p>
          <div class="mt-2 flex justify-end">
            <RowMenuButton menuKey={video.id} title={video.title} items={() => menuItems(video)} />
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
              aria-label={t('studio.selectAll')}
              class="accent-accent h-4 w-4 cursor-pointer align-middle"
            />
          </th>
          <SortHeader label={t('studio.video')} column="title" {sort} {dir} {onSort} />
          <th class="px-4 py-3">{t('studio.channel')}</th>
          <SortHeader label={t('studio.statusLabel')} column="status" {sort} {dir} {onSort} />
          <SortHeader
            label={t('studio.visibilityLabel')}
            column="visibility"
            {sort}
            {dir}
            {onSort}
          />
          <SortHeader label={t('studio.createdLabel')} column="createdAt" {sort} {dir} {onSort} />
          <th class="px-4 py-3 text-right">{t('studio.actionsLabel')}</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each items as video (video.id)}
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
                aria-label={t('studio.selectVideo')}
                class="accent-accent h-4 w-4 cursor-pointer align-middle"
              />
            </td>
            <td class="px-4 py-3">
              <a href={openHref(video)} class="group flex items-center gap-3">
                <div class="bg-surface-3 h-10 w-[71px] shrink-0 overflow-hidden rounded">
                  {#if video.thumbnailUrl}
                    <img
                      src={thumbUrl(video.thumbnailUrl)}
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
                {t(statusLabels[video.status].labelKey)}{video.status === 'processing' &&
                video.processingProgress !== undefined
                  ? ` ${video.processingProgress} %`
                  : ''}
              </span>
            </td>
            <td class="px-4 py-3 text-zinc-400">
              {t(visibilityLabels[video.visibility])}
              {#if video.publishedAt !== null && video.publishedAt > Date.now()}
                <span class="mt-0.5 block text-xs text-amber-400">
                  {t('studio.scheduledFor', {
                    date: new Date(video.publishedAt).toLocaleString(getLocale(), {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    }),
                  })}
                </span>
              {/if}
            </td>
            <td class="px-4 py-3 text-zinc-400">{formatRelativeTime(video.createdAt)}</td>
            <td class="px-4 py-3 text-right">
              <div class="flex justify-end">
                <RowMenuButton
                  menuKey={video.id}
                  title={video.title}
                  items={() => menuItems(video)}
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
