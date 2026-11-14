<script lang="ts">
  import AnalyticsChart from '#lib/components/AnalyticsChart.svelte';
  import {
    daysToPoints,
    viewsToPoints,
    watchMinutesToPoints,
    type ChannelAnalytics,
  } from '#lib/analytics.ts';
  import { bucketLabel as labelForBucket } from '#lib/analytics.ts';
  import { formatRelativeTime, formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let { analytics, loading = false }: { analytics: ChannelAnalytics | null; loading?: boolean } =
    $props();

  const cards = $derived(
    analytics
      ? [
          { label: t('analytics.views'), value: formatViews(analytics.totals.views) },
          { label: t('analytics.watchHours'), value: String(analytics.totals.watchHours) },
          { label: t('studio.subscribers'), value: formatViews(analytics.totals.subscribers) },
          { label: t('analytics.likes'), value: formatViews(analytics.totals.likes) },
          { label: t('studio.comments'), value: formatViews(analytics.totals.comments) },
          {
            label: t('analytics.videosShorts'),
            value: `${analytics.totals.videos} / ${analytics.totals.shorts}`,
          },
        ]
      : [],
  );
  // Achsenbeschriftung folgt der Bucket-Größe des Servers (Tag/Woche/Monat)
  const bucket = $derived(analytics?.range?.bucket ?? 'day');
  const viewPoints = $derived(viewsToPoints(analytics?.activity ?? [], bucket));
  const watchPoints = $derived(watchMinutesToPoints(analytics?.activity ?? [], bucket));
  const hasActivity = $derived(
    (analytics?.activity ?? []).some((p) => p.views > 0 || p.watchSeconds > 0),
  );
  // Chat-Reihe kommt weiterhin tagesweise (Live-Ereignisse)
  const chatPoints = $derived(daysToPoints(analytics?.livestream?.chatActivity ?? []));
  const bucketLabel = $derived(labelForBucket(bucket));
</script>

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

<section class="border-line bg-surface-2 mb-6 rounded-2xl border p-4 sm:p-6">
  <h2 class="mb-1 text-base font-bold">{t('analytics.viewsWatchTime')}</h2>
  <p class="mb-4 text-xs text-zinc-500">
    {bucketLabel}{#if analytics}
      · {t('analytics.rangeSummary', {
        views: formatViews(analytics.range.views),
        hours: analytics.range.watchHours,
      })}{/if}
    {t('analytics.sinceTracking')}
  </p>
  {#if hasActivity}
    <h3 class="mb-1 text-sm font-semibold text-zinc-300">{t('analytics.views')}</h3>
    <AnalyticsChart points={viewPoints} />
    <h3 class="mt-4 mb-1 text-sm font-semibold text-zinc-300">{t('analytics.watchMinutes')}</h3>
    <AnalyticsChart points={watchPoints} unit={t('analytics.unitMin')} />
  {:else}
    <p class="py-8 text-center text-sm text-zinc-500">
      {loading ? t('studio.loading') : t('analytics.noActivity')}
    </p>
  {/if}
</section>

<section class="border-line bg-surface-2 rounded-2xl border p-4 sm:p-6">
  <h2 class="mb-3 text-base font-bold">{t('analytics.topContent')}</h2>
  {#if analytics && analytics.topVideos.length > 0}
    <ul class="divide-line divide-y">
      {#each analytics.topVideos as v (v.id)}
        <li class="flex items-center gap-3 py-2">
          <a href="/watch/{v.id}" class="bg-surface-3 h-9 w-16 shrink-0 overflow-hidden rounded">
            {#if v.thumbnailUrl}
              <img src={thumbUrl(v.thumbnailUrl)} alt="" class="h-full w-full object-cover" />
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
      {loading ? t('studio.loading') : t('analytics.noContent')}
    </p>
  {/if}
</section>

{#if analytics?.livestream}
  {@const ls = analytics.livestream}
  <section class="border-line bg-surface-2 mt-6 rounded-2xl border p-4 sm:p-6">
    <h2 class="flex items-center gap-2 text-base font-bold">
      <svg
        class="text-accent-text h-4 w-4"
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
        <p class="text-xs text-zinc-400">{t('studio.statusLabel')}</p>
        <p class="mt-1 text-sm font-semibold">{ls.isLive ? t('analytics.liveNow') : 'Offline'}</p>
      </div>
      <div class="border-line bg-surface rounded-xl border p-3">
        <p class="text-xs text-zinc-400">{t('analytics.chatMessages')}</p>
        <p class="mt-1 text-lg font-bold tabular-nums">{formatViews(ls.totalMessages)}</p>
      </div>
      <div class="border-line bg-surface rounded-xl border p-3">
        <p class="text-xs text-zinc-400">{t('analytics.lastStream')}</p>
        <p class="mt-1 text-sm font-semibold">
          {ls.lastStartedAt ? formatRelativeTime(ls.lastEndedAt ?? ls.lastStartedAt) : '—'}
        </p>
      </div>
    </div>
    <h3 class="mb-2 text-sm font-semibold text-zinc-300">{t('analytics.chatActivity')}</h3>
    {#if ls.totalMessages > 0}
      <AnalyticsChart points={chatPoints} />
    {:else}
      <p class="py-6 text-center text-sm text-zinc-500">{t('analytics.noChatActivity')}</p>
    {/if}
  </section>
{/if}
