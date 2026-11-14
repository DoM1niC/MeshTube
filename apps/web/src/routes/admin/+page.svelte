<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import AnalyticsChart from '#lib/components/AnalyticsChart.svelte';
  import ChannelAnalyticsView from '#lib/components/ChannelAnalyticsView.svelte';
  import {
    ANALYTICS_RANGES,
    bucketLabel as labelForBucket,
    viewsToPoints,
    watchMinutesToPoints,
    type AnalyticsRangeKey,
    type ChannelAnalytics,
    type InstanceAnalytics,
  } from '#lib/analytics.ts';
  import { formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let { data } = $props();

  const isAdmin = $derived(data.user?.role === 'admin');

  // ── Schnellübersicht (Admins + Moderatoren) ──────────────────────────
  const cards = $derived(
    data.stats
      ? [
          { label: t('admin.users'), value: data.stats.users },
          { label: t('admin.videos'), value: data.stats.videos },
          { label: t('admin.channels'), value: data.stats.channels },
          { label: t('admin.pendingJobs'), value: data.stats.pendingJobs },
          {
            label: t('admin.runnersOnline'),
            value: `${data.stats.runnersOnline} / ${data.stats.runners}`,
          },
        ]
      : [],
  );

  // ── Instanzweite Analytics (nur Admins) ──────────────────────────────
  // Zeitraum ist umschaltbar → Daten kommen nach dem ersten Rendern per API
  let instance = $state<InstanceAnalytics | null>(untrack(() => data.instance ?? null));
  let range = $state<AnalyticsRangeKey>('28d');
  let rangeLoading = $state(false);
  const ranges = ANALYTICS_RANGES;

  async function loadRange(key: AnalyticsRangeKey) {
    range = key;
    rangeLoading = true;
    try {
      const res = await apiFetch(`/api/v1/admin/analytics?range=${key}`);
      if (res.ok) instance = (await res.json()) as InstanceAnalytics;
    } catch {
      /* kurz nicht erreichbar — der bisherige Zeitraum bleibt stehen */
    } finally {
      rangeLoading = false;
    }
  }

  const bucket = $derived(instance?.range?.bucket ?? 'day');
  const instanceViews = $derived(viewsToPoints(instance?.activity ?? [], bucket));
  const instanceWatch = $derived(watchMinutesToPoints(instance?.activity ?? [], bucket));
  const bucketLabel = $derived(labelForBucket(bucket));

  const totalsCards = $derived(
    instance
      ? [
          { label: t('admin.views'), value: formatViews(instance.totals.views) },
          { label: t('admin.watchTimeHours'), value: String(instance.totals.watchHours) },
          { label: t('admin.videos'), value: formatViews(instance.totals.videos) },
          { label: t('nav.shorts'), value: formatViews(instance.totals.shorts) },
          { label: t('admin.channels'), value: formatViews(instance.totals.channels) },
          { label: t('admin.users'), value: formatViews(instance.totals.users) },
          { label: t('admin.subscriptions'), value: formatViews(instance.totals.subscribers) },
          { label: t('admin.comments'), value: formatViews(instance.totals.comments) },
        ]
      : [],
  );

  // ── Einzelnen Kanal untersuchen (alle Kanäle der Instanz) ────────────
  interface AdminChannel {
    id: string;
    handle: string;
    name: string;
    avatarUrl: string | null;
    owner: { email: string; displayName: string };
  }
  let query = $state('');
  let results = $state<AdminChannel[]>([]);
  let selected = $state<AdminChannel | null>(null);
  let channelAnalytics = $state<ChannelAnalytics | null>(null);
  let loadingChannel = $state(false);
  let debounce: ReturnType<typeof setTimeout> | undefined;

  function onSearch() {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      const q = query.trim();
      if (!q) {
        results = [];
        return;
      }
      const res = await apiFetch(`/api/v1/admin/channels?q=${encodeURIComponent(q)}`).catch(
        () => null,
      );
      // Inzwischen weitergetippt (oder Kanal gewählt): Antwort gehört nicht mehr zur Eingabe
      if (query.trim() !== q) return;
      // Die Route liefert eine paginierte Liste ({ items, nextCursor }), kein Array —
      // als Array gelesen blieb `results.length` undefined und die Trefferliste immer zu.
      results = res?.ok ? (((await res.json()) as { items?: AdminChannel[] }).items ?? []) : [];
    }, 250);
  }

  async function pick(channel: AdminChannel) {
    selected = channel;
    results = [];
    query = '';
    loadingChannel = true;
    channelAnalytics = null;
    const res = await apiFetch(`/api/v1/channels/${channel.id}/analytics`).catch(() => null);
    channelAnalytics = res?.ok ? ((await res.json()) as ChannelAnalytics) : null;
    loadingChannel = false;
  }
</script>

<svelte:head>
  <title>{pageTitle(t('admin.pageTitle'))}</title>
</svelte:head>

<!-- Schnellübersicht -->
<div class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
  {#each cards as card (card.label)}
    <div class="border-line bg-surface-2 rounded-2xl border p-5">
      <p class="text-2xl font-bold">{card.value}</p>
      <p class="mt-1 text-sm text-zinc-400">{card.label}</p>
    </div>
  {/each}
</div>

{#if isAdmin}
  <h2 class="mt-8 mb-4 text-xl font-bold">{t('admin.instanceStats')}</h2>

  {#if !instance}
    <p class="text-sm text-zinc-500">{t('admin.statsLoadFailed')}</p>
  {:else}
    <!-- Instanzweite Kennzahlen -->
    <div class="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
      {#each totalsCards as card (card.label)}
        <div class="border-line bg-surface-2 rounded-xl border p-4">
          <p class="text-xs text-zinc-400">{card.label}</p>
          <p class="mt-1 text-xl font-bold tabular-nums">{card.value}</p>
        </div>
      {/each}
    </div>

    <section class="border-line bg-surface-2 mb-6 rounded-2xl border p-4 sm:p-6">
      <h2 class="mb-1 text-base font-bold">{t('admin.viewsWatchTimeAllChannels')}</h2>
      <p class="mb-3 text-xs text-zinc-500">
        {bucketLabel}{#if instance}
          · {formatViews(instance.range.views)}
          {t('admin.views')}, {t('analytics.hoursShort', { n: instance.range.watchHours })}{/if}
      </p>
      <div class="mb-4 flex flex-wrap gap-2">
        {#each ranges as r (r.key)}
          <button
            type="button"
            onclick={() => void loadRange(r.key)}
            disabled={rangeLoading}
            aria-pressed={range === r.key}
            class="rounded-full border px-3 py-1 text-xs transition-colors disabled:opacity-60 {range ===
            r.key
              ? 'border-accent bg-accent/10 text-zinc-100'
              : 'border-line hover:bg-surface-3 text-zinc-400'}"
          >
            {t(r.label)}
          </button>
        {/each}
      </div>
      <h3 class="mb-1 text-sm font-semibold text-zinc-300">{t('admin.views')}</h3>
      <AnalyticsChart points={instanceViews} />
      <h3 class="mt-4 mb-1 text-sm font-semibold text-zinc-300">{t('admin.watchTimeMinutes')}</h3>
      <AnalyticsChart points={instanceWatch} unit={t('admin.unitMin')} />
    </section>

    <div class="mb-6 grid gap-6 lg:grid-cols-2">
      <!-- Top-Videos instanzweit -->
      <section class="border-line bg-surface-2 rounded-2xl border p-4 sm:p-6">
        <h2 class="mb-3 text-base font-bold">{t('admin.topVideosInstance')}</h2>
        {#if instance.topVideos.length > 0}
          <ul class="divide-line divide-y">
            {#each instance.topVideos as v (v.id)}
              <li class="flex items-center gap-3 py-2">
                <!-- Doppelt zum Titel-Link daneben: für Tastatur und Screenreader
                     unsichtbar, sonst ein zweiter, namenloser Link zum selben Ziel -->
                <a
                  href="/watch/{v.id}"
                  tabindex="-1"
                  aria-hidden="true"
                  class="bg-surface-3 h-9 w-16 shrink-0 overflow-hidden rounded"
                >
                  {#if v.thumbnailUrl}
                    <img src={thumbUrl(v.thumbnailUrl)} alt="" class="h-full w-full object-cover" />
                  {/if}
                </a>
                <div class="min-w-0 flex-1">
                  <a href="/watch/{v.id}" class="line-clamp-1 text-sm hover:underline">{v.title}</a>
                  <p class="truncate text-xs text-zinc-500">{v.channelName}</p>
                </div>
                <span class="shrink-0 text-sm font-semibold tabular-nums">
                  {formatViews(v.views)}
                </span>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="py-6 text-center text-sm text-zinc-500">{t('admin.noVideosYet')}</p>
        {/if}
      </section>

      <!-- Top-Kanäle -->
      <section class="border-line bg-surface-2 rounded-2xl border p-4 sm:p-6">
        <h2 class="mb-3 text-base font-bold">{t('admin.topChannelsByViews')}</h2>
        {#if instance.topChannels.length > 0}
          <ul class="divide-line divide-y">
            {#each instance.topChannels as c (c.id)}
              <li class="flex items-center gap-3 py-2">
                <a
                  href="/channel/@{c.handle}"
                  tabindex="-1"
                  aria-hidden="true"
                  class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full"
                >
                  {#if c.avatarUrl}
                    <img src={resolveUrl(c.avatarUrl)} alt="" class="h-full w-full object-cover" />
                  {:else}
                    <div
                      class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-sm font-bold text-white"
                    >
                      {c.name.slice(0, 1).toUpperCase()}
                    </div>
                  {/if}
                </a>
                <div class="min-w-0 flex-1">
                  <a href="/channel/@{c.handle}" class="line-clamp-1 text-sm hover:underline">
                    {c.name}
                  </a>
                  <p class="truncate text-xs text-zinc-500">@{c.handle}</p>
                </div>
                <span class="shrink-0 text-sm font-semibold tabular-nums">
                  {formatViews(c.views)}
                </span>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="py-6 text-center text-sm text-zinc-500">{t('admin.noChannelsYet')}</p>
        {/if}
      </section>
    </div>
  {/if}

  <!-- Einzelnen Kanal untersuchen -->
  <section class="border-line bg-surface-2 mb-6 rounded-2xl border p-4 sm:p-6">
    <h2 class="mb-1 text-base font-bold">{t('admin.inspectChannel')}</h2>
    <p class="mb-3 text-xs text-zinc-500">
      {t('admin.inspectChannelHint')}
    </p>
    <div class="relative max-w-md">
      <input
        type="search"
        bind:value={query}
        oninput={onSearch}
        placeholder={t('admin.searchChannelPlaceholder')}
        class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />
      {#if results.length > 0}
        <div
          class="border-line bg-surface-2 absolute z-10 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border shadow-xl"
        >
          {#each results as c (c.id)}
            <button
              type="button"
              onclick={() => pick(c)}
              class="hover:bg-surface-3 flex w-full items-center gap-3 px-3 py-2 text-left"
            >
              <div class="bg-surface-3 h-8 w-8 shrink-0 overflow-hidden rounded-full">
                {#if c.avatarUrl}
                  <img src={resolveUrl(c.avatarUrl)} alt="" class="h-full w-full object-cover" />
                {:else}
                  <div
                    class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
                  >
                    {c.name.slice(0, 1).toUpperCase()}
                  </div>
                {/if}
              </div>
              <div class="min-w-0">
                <p class="truncate text-sm font-medium">{c.name}</p>
                <p class="truncate text-xs text-zinc-500">@{c.handle} · {c.owner.email}</p>
              </div>
            </button>
          {/each}
        </div>
      {/if}
    </div>

    {#if selected}
      <div class="mt-5">
        <p class="mb-3 text-sm font-semibold">
          {t('admin.statsFor', { name: selected.name, handle: selected.handle })}
        </p>
        <ChannelAnalyticsView analytics={channelAnalytics} loading={loadingChannel} />
      </div>
    {/if}
  </section>
{/if}
