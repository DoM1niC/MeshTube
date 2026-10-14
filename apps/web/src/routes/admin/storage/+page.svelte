<script lang="ts">
  import { resolveUrl } from '#lib/api.ts';
  import { formatBytes } from '#lib/format.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';

  let { data } = $props();

  const s = $derived(data.storage);

  const statusLabel: Record<string, MessageKey> = {
    uploading: 'admin.stoStatusUpload',
    queued: 'studio.statusQueued',
    processing: 'studio.statusProcessing',
    ready: 'studio.statusReady',
    failed: 'studio.statusFailed',
  };
  // Effektive Sichtbarkeit (Video + Kanal verrechnet, siehe services/admin.ts):
  // 'registered'/'circle' können auch von der Kanal-Sichtbarkeit kommen.
  const visibilityLabel: Record<string, MessageKey> = {
    public: 'studio.visibilityPublic',
    unlisted: 'studio.visibilityUnlisted',
    registered: 'admin.stoVisRegistered',
    circle: 'studio.visibilityCircle',
    private: 'studio.visibilityPrivate',
  };
  const labelOf = (labels: Record<string, MessageKey>, key: string) =>
    labels[key] ? t(labels[key]) : key;

  const avgPerVideo = $derived(
    s && s.totals.videoCount > 0 ? s.totals.totalBytes / s.totals.videoCount : 0,
  );
  const diskUsedPct = $derived(s?.disk && s.disk.total > 0 ? s.disk.used / s.disk.total : 0);
  const mediaSharePct = $derived(
    s?.disk && s.disk.total > 0 ? s.totals.totalBytes / s.disk.total : 0,
  );
  const diskBarClass = $derived(
    diskUsedPct >= 0.9 ? 'bg-red-500' : diskUsedPct >= 0.75 ? 'bg-amber-500' : 'bg-accent',
  );

  const statusMax = $derived(Math.max(1, ...(s?.byStatus.map((r) => r.bytes) ?? [0])));
  const typeMax = $derived(Math.max(1, ...(s?.byType.map((r) => r.bytes) ?? [0])));
  const visibilityMax = $derived(Math.max(1, ...(s?.byVisibility.map((r) => r.bytes) ?? [0])));

  const pct = (n: number) => Math.round(n * 100);
</script>

<svelte:head>
  <title>{pageTitle(t('admin.stoPageTitle'))}</title>
</svelte:head>

{#snippet avatar(url: string | null, label: string)}
  <span class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full">
    {#if url}
      <img src={resolveUrl(url)} alt="" class="h-full w-full object-cover" />
    {:else}
      <span
        class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-sm font-bold text-white"
      >
        {label.slice(0, 1).toUpperCase()}
      </span>
    {/if}
  </span>
{/snippet}

{#snippet bar(label: string, count: number, bytes: number, max: number)}
  <div>
    <div class="mb-1 flex items-baseline justify-between gap-3 text-sm">
      <span class="font-medium">{label}</span>
      <span class="text-zinc-400 tabular-nums">{formatBytes(bytes)} · {count}</span>
    </div>
    <div class="bg-surface-3 h-2 overflow-hidden rounded-full">
      <div
        class="bg-accent h-full rounded-full"
        style="width: {max > 0 ? (bytes / max) * 100 : 0}%"
      ></div>
    </div>
  </div>
{/snippet}

{#if !s}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">{t('admin.stoLoadFailed')}</p>
  </div>
{:else}
  <!-- KPI-Kacheln -->
  <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
    <div class="border-line bg-surface-2 rounded-2xl border p-5">
      <p class="text-2xl font-bold tabular-nums">{formatBytes(s.totals.totalBytes)}</p>
      <p class="mt-1 text-sm text-zinc-400">{t('admin.stoTotal')}</p>
    </div>
    <div class="border-line bg-surface-2 rounded-2xl border p-5">
      <p class="text-2xl font-bold tabular-nums">{formatBytes(s.totals.originalBytes)}</p>
      <p class="mt-1 text-sm text-zinc-400">{t('admin.stoOriginals')}</p>
    </div>
    <div class="border-line bg-surface-2 rounded-2xl border p-5">
      <p class="text-2xl font-bold tabular-nums">{s.totals.videoCount}</p>
      <p class="mt-1 text-sm text-zinc-400">
        {t('admin.videos')}
        {#if s.totals.videoCount > s.totals.sizedCount}
          <span class="text-zinc-500">
            · {t('admin.stoWithoutSize', { n: s.totals.videoCount - s.totals.sizedCount })}
          </span>
        {/if}
      </p>
    </div>
    <div class="border-line bg-surface-2 rounded-2xl border p-5">
      <p class="text-2xl font-bold tabular-nums">{formatBytes(avgPerVideo)}</p>
      <p class="mt-1 text-sm text-zinc-400">{t('admin.stoAvgPerVideo')}</p>
    </div>
  </div>

  <!-- Datenträger-Auslastung -->
  <div class="border-line bg-surface-2 mt-4 rounded-2xl border p-5">
    <h2 class="mb-3 font-semibold">{t('admin.stoDisk')}</h2>
    {#if s.disk}
      <div class="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
        <span class="tabular-nums">
          {t('admin.stoDiskUsed', {
            used: formatBytes(s.disk.used),
            total: formatBytes(s.disk.total),
          })}
        </span>
        <span class="font-semibold tabular-nums">{pct(diskUsedPct)} %</span>
      </div>
      <div class="bg-surface-3 h-3 overflow-hidden rounded-full">
        <div
          class="h-full rounded-full {diskBarClass}"
          style="width: {Math.min(100, diskUsedPct * 100)}%"
        ></div>
      </div>
      <div class="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-zinc-400">
        <span
          >{t('admin.stoFree')}
          <span class="text-zinc-200 tabular-nums">{formatBytes(s.disk.available)}</span></span
        >
        <span>
          {t('admin.stoMedia')}
          <span class="text-zinc-200 tabular-nums">{formatBytes(s.totals.totalBytes)}</span>
          <span class="text-zinc-500">{t('admin.stoMediaShare', { pct: pct(mediaSharePct) })}</span>
        </span>
      </div>
    {:else}
      <p class="text-sm text-zinc-500">{t('admin.stoDiskUnavailable')}</p>
    {/if}
  </div>

  <!-- Aufschlüsselungen -->
  <div class="mt-4 grid gap-4 md:grid-cols-3">
    <div class="border-line bg-surface-2 space-y-3 rounded-2xl border p-5">
      <h2 class="font-semibold">{t('admin.stoByStatus')}</h2>
      {#each s.byStatus as row (row.key)}
        {@render bar(labelOf(statusLabel, row.key), row.count, row.bytes, statusMax)}
      {/each}
    </div>
    <div class="border-line bg-surface-2 space-y-3 rounded-2xl border p-5">
      <h2 class="font-semibold">{t('admin.stoByType')}</h2>
      {#each s.byType as row (row.key)}
        {@render bar(
          row.key === 'short' ? 'Shorts' : t('admin.videos'),
          row.count,
          row.bytes,
          typeMax,
        )}
      {/each}
    </div>
    <div class="border-line bg-surface-2 space-y-3 rounded-2xl border p-5">
      <h2 class="font-semibold">{t('admin.stoByVisibility')}</h2>
      {#each s.byVisibility as row (row.key)}
        {@render bar(labelOf(visibilityLabel, row.key), row.count, row.bytes, visibilityMax)}
      {/each}
    </div>
  </div>

  <!-- Top-Kanäle -->
  <h2 class="mt-8 mb-3 text-lg font-semibold">{t('admin.stoTopChannels')}</h2>
  {#if s.topChannels.length === 0}
    <p class="text-sm text-zinc-500">{t('admin.stoNoData')}</p>
  {:else}
    <div class="space-y-2 md:hidden">
      {#each s.topChannels as ch (ch.id)}
        <a
          href="/channel/@{ch.handle}"
          class="border-line bg-surface-2/40 flex items-center justify-between gap-3 rounded-xl border p-3"
        >
          {@render avatar(ch.avatarUrl, ch.name)}
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium">{ch.name}</p>
            <p class="truncate text-xs text-zinc-500">
              @{ch.handle} · {t('admin.stoVideosCount', { n: ch.count })}
            </p>
          </div>
          <span class="shrink-0 text-sm font-semibold tabular-nums">{formatBytes(ch.bytes)}</span>
        </a>
      {/each}
    </div>
    <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
      <table class="w-full min-w-[520px] text-left text-sm">
        <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
          <tr>
            <th class="px-4 py-3">{t('admin.channelCol')}</th>
            <th class="px-4 py-3 text-right">{t('admin.videos')}</th>
            <th class="px-4 py-3 text-right">{t('admin.stoStorageCol')}</th>
          </tr>
        </thead>
        <tbody class="divide-line divide-y">
          {#each s.topChannels as ch (ch.id)}
            <tr class="hover:bg-surface-2/50">
              <td class="px-4 py-3">
                <a href="/channel/@{ch.handle}" class="flex items-center gap-3 hover:underline">
                  {@render avatar(ch.avatarUrl, ch.name)}
                  <span class="min-w-0">
                    <span class="block truncate font-medium">{ch.name}</span>
                    <span class="block truncate text-xs text-zinc-500">@{ch.handle}</span>
                  </span>
                </a>
              </td>
              <td class="px-4 py-3 text-right text-zinc-400 tabular-nums">{ch.count}</td>
              <td class="px-4 py-3 text-right font-medium tabular-nums">{formatBytes(ch.bytes)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  <!-- Top-Nutzer -->
  <h2 class="mt-8 mb-3 text-lg font-semibold">{t('admin.stoTopUsers')}</h2>
  {#if s.topUsers.length === 0}
    <p class="text-sm text-zinc-500">{t('admin.stoNoData')}</p>
  {:else}
    <div class="space-y-2 md:hidden">
      {#each s.topUsers as u (u.id)}
        <div class="border-line bg-surface-2/40 flex items-center gap-3 rounded-xl border p-3">
          {@render avatar(u.avatarUrl, u.displayName)}
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between gap-3">
              <p class="truncate text-sm font-medium">{u.displayName}</p>
              <span class="shrink-0 text-sm font-semibold tabular-nums">{formatBytes(u.bytes)}</span
              >
            </div>
            <p class="mt-0.5 truncate text-xs text-zinc-500">
              {u.email}
              {#if u.quotaBytes >= 0}
                · {t('admin.stoPctOf', {
                  pct: pct(u.bytes / Math.max(1, u.quotaBytes)),
                  total: formatBytes(u.quotaBytes),
                })}
              {:else}
                · {t('upload.unlimited')}
              {/if}
            </p>
          </div>
        </div>
      {/each}
    </div>
    <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
      <table class="w-full min-w-[640px] text-left text-sm">
        <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
          <tr>
            <th class="px-4 py-3">{t('admin.users')}</th>
            <th class="px-4 py-3 text-right">{t('admin.stoUsedCol')}</th>
            <th class="px-4 py-3 text-right">{t('admin.quota')}</th>
            <th class="px-4 py-3 text-right">{t('admin.stoUsageCol')}</th>
          </tr>
        </thead>
        <tbody class="divide-line divide-y">
          {#each s.topUsers as u (u.id)}
            <tr class="hover:bg-surface-2/50">
              <td class="px-4 py-3">
                <div class="flex items-center gap-3">
                  {@render avatar(u.avatarUrl, u.displayName)}
                  <span class="min-w-0">
                    <span class="block truncate font-medium">{u.displayName}</span>
                    <span class="block truncate text-xs text-zinc-500">{u.email}</span>
                  </span>
                </div>
              </td>
              <td class="px-4 py-3 text-right font-medium tabular-nums">{formatBytes(u.bytes)}</td>
              <td class="px-4 py-3 text-right text-zinc-400 tabular-nums">
                {u.quotaBytes >= 0 ? formatBytes(u.quotaBytes) : '∞'}
              </td>
              <td
                class="px-4 py-3 text-right tabular-nums {u.quotaBytes >= 0 &&
                u.bytes > u.quotaBytes
                  ? 'font-medium text-red-400'
                  : 'text-zinc-400'}"
              >
                {u.quotaBytes >= 0 ? `${pct(u.bytes / Math.max(1, u.quotaBytes))} %` : '—'}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
{/if}
