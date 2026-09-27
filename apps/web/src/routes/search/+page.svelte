<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { apiFetch } from '$lib/api';
  import { t, type MessageKey } from '$lib/i18n/index.svelte';
  import { categoryName } from '$lib/categories';
  import { pageTitle } from '$lib/instance.svelte';
  import type { VideoCategory } from '@meshtube/shared';
  import LiveAvatar from '$lib/components/LiveAvatar.svelte';
  import SearchBox from '$lib/components/SearchBox.svelte';
  import Select from '$lib/components/Select.svelte';
  import ShortCard from '$lib/components/ShortCard.svelte';
  import SubscribeButton from '$lib/components/SubscribeButton.svelte';
  import VideoCard from '$lib/components/VideoCard.svelte';
  import RemoteVideoCard from '$lib/components/RemoteVideoCard.svelte';
  import { searchPlayContext } from '$lib/playContext';
  import type { SearchType } from './+page';

  let { data } = $props();

  // Aus den Treffern abspielen: Watch-Seite bzw. Swipe-Feed spielen dann die
  // Trefferliste der Reihe nach ($lib/playContext) — dieselbe Suche, dieselben Filter
  const searchCtx = $derived(searchPlayContext(data));

  // Videos (Landscape) und Shorts (Portrait) getrennt darstellen
  const longVideos = $derived(data.items.filter((v) => !v.isShort));
  const shorts = $derived(data.items.filter((v) => v.isShort));

  const filters: [key: SearchType, labelKey: MessageKey][] = [
    ['', 'feed.all'],
    ['video', 'feed.videos'],
    ['short', 'nav.shorts'],
    ['channel', 'search.channels'],
  ];

  // Kategorien für den Filter (einmalig laden)
  let categories = $state<VideoCategory[]>([]);
  onMount(() => {
    void apiFetch('/api/v1/categories')
      .then((res) => (res.ok ? (res.json() as Promise<VideoCategory[]>) : []))
      .then((list) => (categories = list))
      .catch(() => {});
  });

  // URL mit aktuellem Filter-Stand neu bauen — ein geänderter Wert überschreibt
  function applyFilters(
    patch: Partial<Record<'type' | 'duration' | 'date' | 'category' | 'sort', string>>,
  ) {
    const next = {
      type: data.type,
      duration: data.duration,
      date: data.date,
      category: data.category,
      sort: data.sort,
      ...patch,
    };
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder, kein reaktiver State
    const params = new URLSearchParams({ q: data.q });
    for (const [key, value] of Object.entries(next)) if (value) params.set(key, value);
    void goto(`/search?${params}`, { keepFocus: true, noScroll: true });
  }

  function setType(type: SearchType) {
    applyFilters({ type });
  }

  const filterSelectClass =
    'border-line bg-surface-2 focus:border-accent rounded-lg border px-3 py-1.5 text-sm outline-none';
</script>

<svelte:head>
  <title>{pageTitle(t('search.pageTitle', { q: data.q }))}</title>
</svelte:head>

<!-- Mobil hat die Topbar kein Suchfeld — hier eines mit Vorschlägen anbieten -->
<div class="mb-4 sm:hidden">
  <SearchBox initialQuery={data.q} />
</div>

<h1 class="mb-4 flex items-center gap-2 text-xl font-bold">
  <svg
    class="text-accent-text h-6 w-6 shrink-0"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
  >
    <circle cx="11" cy="11" r="7" />
    <path stroke-linecap="round" d="m20 20-3.5-3.5" />
  </svg>
  <span class="min-w-0">
    {#if data.q}
      {t('search.headingWithQuery', { q: data.q })}
    {:else}
      {t('search.heading')}
    {/if}
  </span>
</h1>

<div class="mb-3 flex gap-2">
  {#each filters as [key, labelKey] (key)}
    <button
      onclick={() => setType(key)}
      class="rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors {data.type === key
        ? 'bg-accent text-white'
        : 'bg-surface-3 hover:bg-line text-zinc-300'}"
    >
      {t(labelKey)}
    </button>
  {/each}
</div>

{#if data.type !== 'channel'}
  <!-- Verfeinern: Sortierung / Dauer / Uploaddatum / Kategorie (wirken serverseitig) -->
  <div class="mb-6 flex flex-wrap items-center gap-2">
    <Select
      value={data.sort}
      ariaLabel={t('search.filterSort')}
      options={[
        { value: '', label: t('search.sortRelevance') },
        { value: 'newest', label: t('search.sortNewest') },
        { value: 'popular', label: t('search.sortPopular') },
      ]}
      class={filterSelectClass}
      onChange={(value) => applyFilters({ sort: value })}
    />
    <Select
      value={data.duration}
      ariaLabel={t('search.filterDuration')}
      options={[
        { value: '', label: `${t('search.filterDuration')}: ${t('search.filterAny')}` },
        { value: 'kurz', label: t('search.durationShort') },
        { value: 'mittel', label: t('search.durationMedium') },
        { value: 'lang', label: t('search.durationLong') },
      ]}
      class={filterSelectClass}
      onChange={(value) => applyFilters({ duration: value })}
    />
    <Select
      value={data.date}
      ariaLabel={t('search.filterDate')}
      options={[
        { value: '', label: `${t('search.filterDate')}: ${t('search.filterAny')}` },
        { value: 'heute', label: t('search.dateToday') },
        { value: 'woche', label: t('search.dateWeek') },
        { value: 'monat', label: t('search.dateMonth') },
        { value: 'jahr', label: t('search.dateYear') },
      ]}
      class={filterSelectClass}
      onChange={(value) => applyFilters({ date: value })}
    />
    {#if categories.length > 0}
      <Select
        value={data.category}
        ariaLabel={t('search.filterCategory')}
        options={[
          { value: '', label: `${t('search.filterCategory')}: ${t('search.filterAny')}` },
          ...categories.map((c) => ({ value: c.slug, label: categoryName(c) })),
        ]}
        class={filterSelectClass}
        onChange={(value) => applyFilters({ category: value })}
      />
    {/if}
  </div>
{/if}

{#if !data.q}
  <p class="py-16 text-center text-sm text-zinc-500">{t('search.enterQuery')}</p>
{:else if data.items.length === 0 && data.channels.length === 0 && data.remoteItems.length === 0}
  <p class="py-16 text-center text-sm text-zinc-500">{t('search.noResults', { q: data.q })}</p>
{:else}
  {#if data.channels.length > 0}
    <!-- Kanal-Treffer (YT-Stil: Avatar, Infos, Abonnieren) -->
    <section class="mb-8">
      {#if data.items.length > 0}
        <h2 class="mb-1 flex items-center gap-1.5 text-base font-bold">
          <svg
            class="text-accent-text h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <circle cx="12" cy="8" r="4" />
            <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
          </svg>
          {t('search.channels')}
        </h2>
      {/if}
      <div class="divide-line divide-y">
        {#each data.channels as channel (channel.id)}
          <div class="flex items-center gap-4 py-4 sm:gap-6">
            <a href="/channel/@{channel.handle}" class="shrink-0">
              <LiveAvatar
                avatarUrl={channel.avatarUrl}
                name={channel.name}
                live={channel.live}
                size="h-20 w-20 sm:h-28 sm:w-28"
                initialClass="text-2xl"
              />
            </a>
            <a href="/channel/@{channel.handle}" class="min-w-0 flex-1">
              <h3 class="truncate text-base font-semibold">{channel.name}</h3>
              <p class="mt-0.5 text-xs text-zinc-400">
                @{channel.handle}{channel.videoCount !== undefined
                  ? ` · ${t(channel.videoCount === 1 ? 'search.videosOne' : 'search.videosMany', {
                      n: channel.videoCount,
                    })}`
                  : ''}
              </p>
              {#if channel.description}
                <p class="mt-1 line-clamp-2 text-sm text-zinc-400">{channel.description}</p>
              {/if}
            </a>
            <SubscribeButton channelId={channel.id} loggedIn={data.user !== null} small />
          </div>
        {/each}
      </div>
    </section>
  {/if}

  {#if shorts.length > 0}
    <section class="mb-8">
      {#if longVideos.length > 0 || data.channels.length > 0}
        <h2 class="mb-3 flex items-center gap-1.5 text-base font-bold">
          <svg class="text-accent-text h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
            <path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z" />
          </svg>
          {t('nav.shorts')}
        </h2>
      {/if}
      <div
        class="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
      >
        {#each shorts as video (video.id)}
          <ShortCard {video} fluid context={searchCtx} />
        {/each}
      </div>
    </section>
  {/if}

  {#if longVideos.length > 0}
    {#if shorts.length > 0 || data.channels.length > 0}
      <h2 class="mb-3 text-base font-bold">{t('feed.videos')}</h2>
    {/if}
    <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {#each longVideos as video (video.id)}
        <VideoCard {video} context={searchCtx} />
      {/each}
    </div>
  {/if}

  {#if data.remoteItems.length > 0}
    <section class="mt-8">
      <h2 class="mb-3 flex items-center gap-1.5 text-base font-bold">
        <svg
          class="text-accent-text h-4 w-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <circle cx="12" cy="12" r="9" />
          <path
            stroke-linecap="round"
            d="M3 12h18M12 3c2.5 2.5 3.8 5.7 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.7-3.8-9S9.5 5.5 12 3z"
          />
        </svg>
        {t('feed.fromFediverse')}
      </h2>
      <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {#each data.remoteItems as video (video.id)}
          <RemoteVideoCard {video} context={searchCtx} />
        {/each}
      </div>
    </section>
  {/if}
{/if}
