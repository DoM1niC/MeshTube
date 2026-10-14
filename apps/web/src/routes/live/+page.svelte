<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import type { PublicLiveStream } from '@meshtube/shared';
  import ChipRow from '#lib/components/ChipRow.svelte';
  import LiveCard from '#lib/components/LiveCard.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // Live-Liste in Echtzeit halten (Streams gehen offline/online) — alle 10 s.
  let streams = $derived<PublicLiveStream[]>(data.streams);
  $effect(() => {
    return pollWhileVisible(async () => {
      try {
        const res = await apiFetch('/api/v1/live/feed');
        if (res.ok) streams = ((await res.json()) as { items: PublicLiveStream[] }).items;
      } catch {
        /* kurz nicht erreichbar */
      }
    }, 10000);
  });

  // ── Filter: eine einzige Chip-Reihe „Alle | Abonniert | Kategorien" ──
  // Bewusst EIN Zustand statt zweier Filter nebeneinander — zwei Reihen hatten
  // beide ein „Alle" und die Kombination war nicht ablesbar.
  //
  // Kategorien sind Freitext und teilen sich den Schlüsselraum mit den festen
  // Chips. Das NUL-Zeichen kann in keinem Kategorienamen vorkommen und trennt
  // „Abonniert" damit sicher von einer gleichnamigen Kategorie.
  const FILTER_ALL = '';
  const FILTER_FOLLOWING = '\u0000following';
  let activeFilter = $state(FILTER_ALL);
  const onlyFollowed = $derived(activeFilter === FILTER_FOLLOWING);
  let followedIds = $state<Set<string>>(new Set());
  $effect(() => {
    if (data.user === null) return;
    void (async () => {
      try {
        const res = await apiFetch('/api/v1/subscriptions');
        if (!res.ok) return;
        const rows = (await res.json()) as { channel: { id: string } | null }[];
        followedIds = new Set(
          rows.map((r) => r.channel?.id).filter((id): id is string => Boolean(id)),
        );
      } catch {
        /* kurz nicht erreichbar */
      }
    })();
  });

  // Live-Kategorien sind Freitext → Filter-Chips aus den tatsächlich laufenden
  // Streams, sortiert nach Häufigkeit (meiste Streams zuerst).
  const liveCategories = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- Wegwerf-Zähler innerhalb der Ableitung
    const counts = new Map<string, number>();
    for (const s of streams) {
      const cat = s.category.trim();
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'de'))
      .map(([cat]) => cat);
  });
  const liveChips = $derived([
    { key: FILTER_ALL, label: t('live.categoryAll') },
    ...(data.user ? [{ key: FILTER_FOLLOWING, label: t('live.filterFollowing') }] : []),
    ...liveCategories.map((cat) => ({ key: cat, label: cat })),
  ]);
  const filtered = $derived.by(() => {
    if (activeFilter === FILTER_ALL) return streams;
    if (activeFilter === FILTER_FOLLOWING) {
      return streams.filter((s) => followedIds.has(s.channel.id));
    }
    return streams.filter((s) => s.category.trim() === activeFilter);
  });
  // Gewählte Kategorie verschwindet (Streamer offline) → zurück auf „Alle".
  $effect(() => {
    if (
      activeFilter !== FILTER_ALL &&
      activeFilter !== FILTER_FOLLOWING &&
      !liveCategories.includes(activeFilter)
    ) {
      activeFilter = FILTER_ALL;
    }
  });

  // Link-Vorschau (Open Graph)
  const ogDescription = $derived(t('meta.liveIndexDescription', { instance: instanceName() }));
</script>

<svelte:head>
  <title>{t('nav.live')} — {instanceName()}</title>
  <meta name="description" content={ogDescription} />
  <meta property="og:type" content="website" />
  <meta property="og:title" content={`${t('nav.live')} — ${instanceName()}`} />
  <meta property="og:description" content={ogDescription} />
  <meta property="og:site_name" content={instanceName()} />
  <meta property="og:url" content={`${data.origin}/live`} />
  <meta property="og:image" content={`${data.origin}/og-image.png`} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={`${t('nav.live')} — ${instanceName()}`} />
  <meta name="twitter:description" content={ogDescription} />
  <meta name="twitter:image" content={`${data.origin}/og-image.png`} />
</svelte:head>

<div class="mb-5 flex items-center justify-between gap-3">
  <h1 class="flex items-center gap-3 text-2xl font-bold">
    <span
      class="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-red-500 to-pink-600 shadow-lg shadow-red-500/30"
    >
      <svg
        class="h-5 w-5 text-white"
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
    </span>
    {t('nav.live')}
  </h1>
  {#if data.config?.livestreaming && data.user}
    <a
      href="/studio/live"
      class="flex shrink-0 items-center gap-1.5 rounded-full border border-red-500/40 px-3 py-1.5 text-sm font-medium whitespace-nowrap text-red-400 hover:bg-red-500/10 sm:px-4"
    >
      <span class="h-1.5 w-1.5 rounded-full bg-red-500"></span>
      {t('studio.goLive')}
    </a>
  {/if}
</div>

<!-- Eine Reihe für alles: „Alle | Abonniert | Kategorien" — mit Pfeilen und
     Wischen wie die Kategorie-Chips auf der Startseite (ChipRow). -->
{#if liveChips.length > 1}
  <ChipRow class="mb-6">
    {#each liveChips as chip (chip.key)}
      <button
        type="button"
        onclick={() => (activeFilter = chip.key)}
        aria-pressed={activeFilter === chip.key}
        class="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors {activeFilter ===
        chip.key
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
      >
        {chip.label}
      </button>
    {/each}
  </ChipRow>
{/if}

{#if streams.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="mb-2 font-medium">{t('live.emptyTitle')}</p>
    <p class="text-sm">{t('live.emptyHint')}</p>
  </div>
{:else if filtered.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="text-sm">{onlyFollowed ? t('live.noFollowedLive') : t('live.emptyHint')}</p>
  </div>
{:else}
  <div class="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
    {#each filtered as stream (stream.id)}
      <LiveCard {stream} />
    {/each}
  </div>
{/if}
