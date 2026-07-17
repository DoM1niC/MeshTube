<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import AnalyticsChart from '$lib/components/AnalyticsChart.svelte';
  import { formatRelativeTime, formatViews } from '$lib/format';

  let { data } = $props();

  interface DayPoint {
    day: number;
    count: number;
  }
  interface LivestreamActivity {
    isLive: boolean;
    lastStartedAt: number | null;
    lastEndedAt: number | null;
    totalMessages: number;
    chatActivity: DayPoint[];
  }
  interface ChannelAnalytics {
    totals: {
      views: number;
      videos: number;
      shorts: number;
      subscribers: number;
      likes: number;
      comments: number;
      watchHours: number;
    };
    activity: DayPoint[];
    topVideos: {
      id: string;
      title: string;
      isShort: boolean;
      views: number;
      thumbnailUrl: string | null;
    }[];
    livestream: LivestreamActivity | null;
  }

  function daysToPoints(days: DayPoint[]): { label: string; value: number }[] {
    return days.map((p) => ({
      label: new Date(p.day).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }),
      value: p.count,
    }));
  }

  let selectedId = $state(data.channels[0]?.id ?? '');
  let analytics = $state<ChannelAnalytics | null>(null);
  let loading = $state(false);

  // Statistiken des gewählten Kanals laden (kein Reaktivitätsloop: liest nur selectedId)
  $effect(() => {
    const id = selectedId;
    if (!id) {
      analytics = null;
      return;
    }
    let cancelled = false;
    loading = true;
    void apiFetch(`/api/v1/channels/${id}/analytics`)
      .then(async (res) => {
        const body = res.ok ? ((await res.json()) as ChannelAnalytics) : null;
        if (!cancelled) {
          analytics = body;
          loading = false;
        }
      })
      .catch(() => {
        if (!cancelled) loading = false;
      });
    return () => {
      cancelled = true;
    };
  });

  const chartPoints = $derived(daysToPoints(analytics?.activity ?? []));
  const chatPoints = $derived(daysToPoints(analytics?.livestream?.chatActivity ?? []));

  const cards = $derived(
    analytics
      ? [
          { label: 'Aufrufe', value: formatViews(analytics.totals.views) },
          { label: 'Wiedergabezeit (Std.)', value: String(analytics.totals.watchHours) },
          { label: 'Abonnenten', value: formatViews(analytics.totals.subscribers) },
          { label: '„Gefällt mir“', value: formatViews(analytics.totals.likes) },
          { label: 'Kommentare', value: formatViews(analytics.totals.comments) },
          {
            label: 'Videos / Shorts',
            value: `${analytics.totals.videos} / ${analytics.totals.shorts}`,
          },
        ]
      : [],
  );
</script>

<svelte:head>
  <title>Analytics — MeshTube</title>
</svelte:head>

<div class="mb-6 flex flex-wrap items-center justify-between gap-3">
  <h1 class="flex items-center gap-2 text-2xl font-bold">
    <svg
      class="text-accent h-6 w-6"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <path stroke-linecap="round" stroke-linejoin="round" d="M4 19V5m0 14h16M8 15v-4m4 4V8m4 7v-6" />
    </svg>
    Kanalanalysen
  </h1>
  <div class="flex items-center gap-2">
    <a
      href="/studio"
      class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm font-medium"
    >
      Zurück zum Studio
    </a>
    {#if data.channels.length > 1}
      <select
        bind:value={selectedId}
        aria-label="Kanal"
        class="border-line bg-surface-2 focus:border-accent rounded-lg border px-3 py-2 text-sm outline-none"
      >
        {#each data.channels as ch (ch.id)}
          <option value={ch.id}>{ch.name}</option>
        {/each}
      </select>
    {/if}
  </div>
</div>

{#if data.channels.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">Kein Kanal vorhanden.</p>
  </div>
{:else}
  <!-- Kennzahlen -->
  <div class="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
    {#each cards as card (card.label)}
      <div class="border-line bg-surface-2 rounded-xl border p-4">
        <p class="text-xs text-zinc-400">{card.label}</p>
        <p class="mt-1 text-2xl font-bold tabular-nums">{card.value}</p>
      </div>
    {/each}
    {#if !analytics}
      {#each Array(6) as _, i (i)}
        <div class="border-line bg-surface-2 rounded-xl border p-4">
          <div class="bg-surface-3 shimmer h-3 w-1/2 rounded"></div>
          <div class="bg-surface-3 shimmer mt-2 h-6 w-2/3 rounded"></div>
        </div>
      {/each}
    {/if}
  </div>

  <!-- Aktivitätsverlauf -->
  <section class="border-line bg-surface-2 mb-6 rounded-2xl border p-4 sm:p-6">
    <h2 class="mb-1 text-base font-bold">Zuschauer-Aktivität</h2>
    <p class="mb-4 text-xs text-zinc-500">
      Verlaufseinträge pro Tag (letzte 28 Tage). Präzise Aufruf-/Wiedergabezeit-Zeitreihen folgen mit
      der laufenden Erfassung.
    </p>
    {#if chartPoints.length > 0}
      <AnalyticsChart points={chartPoints} />
    {:else}
      <p class="py-8 text-center text-sm text-zinc-500">
        {loading ? 'Lädt …' : 'Noch keine Aktivität.'}
      </p>
    {/if}
  </section>

  <!-- Top-Videos -->
  <section class="border-line bg-surface-2 rounded-2xl border p-4 sm:p-6">
    <h2 class="mb-3 text-base font-bold">Top-Inhalte (nach Aufrufen)</h2>
    {#if analytics && analytics.topVideos.length > 0}
      <ul class="divide-line divide-y">
        {#each analytics.topVideos as v (v.id)}
          <li class="flex items-center gap-3 py-2">
            <a href="/watch/{v.id}" class="bg-surface-3 h-9 w-16 shrink-0 overflow-hidden rounded">
              {#if v.thumbnailUrl}
                <img src={resolveUrl(v.thumbnailUrl)} alt="" class="h-full w-full object-cover" />
              {/if}
            </a>
            <a href="/watch/{v.id}" class="line-clamp-1 min-w-0 flex-1 text-sm hover:underline">
              {v.title}
            </a>
            {#if v.isShort}
              <span class="bg-surface-3 shrink-0 rounded-full px-2 py-0.5 text-[10px] text-zinc-400">
                Short
              </span>
            {/if}
            <span class="shrink-0 text-sm font-semibold tabular-nums">{formatViews(v.views)}</span>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="py-6 text-center text-sm text-zinc-500">
        {loading ? 'Lädt …' : 'Noch keine Inhalte.'}
      </p>
    {/if}
  </section>

  <!-- Livestream-Aktivität (nur wenn für den Kanal eingerichtet) -->
  {#if analytics?.livestream}
    {@const ls = analytics.livestream}
    <section class="border-line bg-surface-2 mt-6 rounded-2xl border p-4 sm:p-6">
      <h2 class="flex items-center gap-2 text-base font-bold">
        <svg
          class="text-accent h-4 w-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <path
            stroke-linecap="round"
            d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"
          />
        </svg>
        Livestream
        {#if ls.isLive}
          <span
            class="flex items-center gap-1 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white uppercase"
          >
            <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-white"></span> Live
          </span>
        {/if}
      </h2>
      <div class="mt-3 mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div class="border-line bg-surface rounded-xl border p-3">
          <p class="text-xs text-zinc-400">Status</p>
          <p class="mt-1 text-sm font-semibold">{ls.isLive ? 'Jetzt live' : 'Offline'}</p>
        </div>
        <div class="border-line bg-surface rounded-xl border p-3">
          <p class="text-xs text-zinc-400">Chat-Nachrichten</p>
          <p class="mt-1 text-lg font-bold tabular-nums">{formatViews(ls.totalMessages)}</p>
        </div>
        <div class="border-line bg-surface rounded-xl border p-3">
          <p class="text-xs text-zinc-400">Letzter Stream</p>
          <p class="mt-1 text-sm font-semibold">
            {ls.lastStartedAt ? formatRelativeTime(ls.lastEndedAt ?? ls.lastStartedAt) : '—'}
          </p>
        </div>
      </div>
      <h3 class="mb-2 text-sm font-semibold text-zinc-300">Chat-Aktivität (28 Tage)</h3>
      {#if ls.totalMessages > 0}
        <AnalyticsChart points={chatPoints} />
      {:else}
        <p class="py-6 text-center text-sm text-zinc-500">Noch keine Chat-Aktivität.</p>
      {/if}
    </section>
  {/if}
{/if}
