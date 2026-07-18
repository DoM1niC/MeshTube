<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import AnalyticsChart from '$lib/components/AnalyticsChart.svelte';
  import ChannelAnalyticsView from '$lib/components/ChannelAnalyticsView.svelte';
  import { viewsToPoints, watchMinutesToPoints, type ChannelAnalytics } from '$lib/analytics';
  import { formatViews } from '$lib/format';

  let { data } = $props();

  const instance = $derived(data.instance);
  const instanceViews = $derived(viewsToPoints(instance?.activity ?? []));
  const instanceWatch = $derived(watchMinutesToPoints(instance?.activity ?? []));

  const totalsCards = $derived(
    instance
      ? [
          { label: 'Aufrufe', value: formatViews(instance.totals.views) },
          { label: 'Wiedergabezeit (Std.)', value: String(instance.totals.watchHours) },
          { label: 'Videos', value: formatViews(instance.totals.videos) },
          { label: 'Shorts', value: formatViews(instance.totals.shorts) },
          { label: 'Kanäle', value: formatViews(instance.totals.channels) },
          { label: 'Nutzer', value: formatViews(instance.totals.users) },
          { label: 'Abonnements', value: formatViews(instance.totals.subscribers) },
          { label: 'Kommentare', value: formatViews(instance.totals.comments) },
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
      const res = await apiFetch(`/api/v1/admin/channels?q=${encodeURIComponent(q)}`);
      results = res.ok ? ((await res.json()) as AdminChannel[]) : [];
    }, 250);
  }

  async function pick(channel: AdminChannel) {
    selected = channel;
    results = [];
    query = '';
    loadingChannel = true;
    channelAnalytics = null;
    const res = await apiFetch(`/api/v1/channels/${channel.id}/analytics`);
    channelAnalytics = res.ok ? ((await res.json()) as ChannelAnalytics) : null;
    loadingChannel = false;
  }
</script>

<svelte:head>
  <title>Admin: Analytics — MeshTube</title>
</svelte:head>

<h1 class="mb-4 text-xl font-bold">Instanz-Statistiken</h1>

{#if !instance}
  <p class="text-sm text-zinc-500">Statistiken konnten nicht geladen werden.</p>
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
    <h2 class="mb-1 text-base font-bold">Aufrufe &amp; Wiedergabezeit (alle Kanäle)</h2>
    <p class="mb-4 text-xs text-zinc-500">Pro Tag, letzte 28 Tage (seit Einführung der Erfassung).</p>
    <h3 class="mb-1 text-sm font-semibold text-zinc-300">Aufrufe</h3>
    <AnalyticsChart points={instanceViews} />
    <h3 class="mt-4 mb-1 text-sm font-semibold text-zinc-300">Wiedergabezeit (Min.)</h3>
    <AnalyticsChart points={instanceWatch} unit=" Min" />
  </section>

  <div class="mb-6 grid gap-6 lg:grid-cols-2">
    <!-- Top-Videos instanzweit -->
    <section class="border-line bg-surface-2 rounded-2xl border p-4 sm:p-6">
      <h2 class="mb-3 text-base font-bold">Top-Videos (Instanz)</h2>
      {#if instance.topVideos.length > 0}
        <ul class="divide-line divide-y">
          {#each instance.topVideos as v (v.id)}
            <li class="flex items-center gap-3 py-2">
              <a href="/watch/{v.id}" class="bg-surface-3 h-9 w-16 shrink-0 overflow-hidden rounded">
                {#if v.thumbnailUrl}
                  <img src={resolveUrl(v.thumbnailUrl)} alt="" class="h-full w-full object-cover" />
                {/if}
              </a>
              <div class="min-w-0 flex-1">
                <a href="/watch/{v.id}" class="line-clamp-1 text-sm hover:underline">{v.title}</a>
                <p class="truncate text-xs text-zinc-500">{v.channelName}</p>
              </div>
              <span class="shrink-0 text-sm font-semibold tabular-nums">{formatViews(v.views)}</span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="py-6 text-center text-sm text-zinc-500">Noch keine Videos.</p>
      {/if}
    </section>

    <!-- Top-Kanäle -->
    <section class="border-line bg-surface-2 rounded-2xl border p-4 sm:p-6">
      <h2 class="mb-3 text-base font-bold">Top-Kanäle (nach Aufrufen)</h2>
      {#if instance.topChannels.length > 0}
        <ul class="divide-line divide-y">
          {#each instance.topChannels as c (c.id)}
            <li class="flex items-center gap-3 py-2">
              <a
                href="/channel/@{c.handle}"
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
              <span class="shrink-0 text-sm font-semibold tabular-nums">{formatViews(c.views)}</span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="py-6 text-center text-sm text-zinc-500">Noch keine Kanäle.</p>
      {/if}
    </section>
  </div>
{/if}

<!-- Einzelnen Kanal untersuchen -->
<section class="border-line bg-surface-2 mb-6 rounded-2xl border p-4 sm:p-6">
  <h2 class="mb-1 text-base font-bold">Kanal untersuchen</h2>
  <p class="mb-3 text-xs text-zinc-500">
    Statistiken eines beliebigen Kanals der Instanz ansehen.
  </p>
  <div class="relative max-w-md">
    <input
      type="search"
      bind:value={query}
      oninput={onSearch}
      placeholder="Kanal suchen …"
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
      <p class="mb-3 text-sm font-semibold">Statistiken für „{selected.name}" (@{selected.handle})</p>
      <ChannelAnalyticsView analytics={channelAnalytics} loading={loadingChannel} />
    </div>
  {/if}
</section>
