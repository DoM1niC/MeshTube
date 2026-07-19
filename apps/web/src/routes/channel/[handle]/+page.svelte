<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { PublicLiveStream } from '@meshtube/shared';
  import ChannelLinks from '$lib/components/ChannelLinks.svelte';
  import LivePlayer from '$lib/components/LivePlayer.svelte';
  import ShortCard from '$lib/components/ShortCard.svelte';
  import SubscribeButton from '$lib/components/SubscribeButton.svelte';
  import VideoCard from '$lib/components/VideoCard.svelte';
  import { formatDate, formatViews } from '$lib/format';
  import { shareLink } from '$lib/share';
  import { openLightbox } from '$lib/ui.svelte';
  import type { ChannelSort } from './+page';

  let { data } = $props();

  let tab = $state<'videos' | 'shorts' | 'about'>('videos');

  // Banner/Avatar sind die größten Bildflächen der App — bei Ladefehler auf
  // Gradient bzw. Initiale zurückfallen statt Broken-Image (iOS-Safari!).
  let bannerFailed = $state(false);
  let avatarFailed = $state(false);
  $effect(() => {
    void data.channel.id;
    bannerFailed = false;
    avatarFailed = false;
  });

  async function shareChannel() {
    await shareLink({
      title: data.channel.name,
      path: `/channel/@${data.channel.handle}`,
    });
  }

  // Live-Status reaktiv halten (Streamer geht offline/online) — alle 10 s aktualisieren.
  // Writable $derived: folgt data.liveStream (Navigation), wird vom Poll überschrieben.
  let liveStream = $derived<PublicLiveStream | null>(data.liveStream);
  const isLive = $derived(liveStream !== null);
  $effect(() => {
    const handle = data.channel.handle;
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch(`/api/v1/live/${handle}`);
        if (!res.ok) {
          liveStream = null;
          return;
        }
        const s = (await res.json()) as PublicLiveStream;
        liveStream = s.status === 'live' ? s : null;
      } catch {
        /* kurz nicht erreichbar */
      }
    }, 10000);
    return () => clearInterval(timer);
  });

  // Abonnenten-Zähler: aus dem Load, Abo/Deabo passt live an (writable derived)
  let subscriberCount = $derived(data.channel.subscriberCount ?? 0);

  function subscriberLabel(count: number): string {
    if (count === 1) return '1 Abonnent';
    return `${formatViews(count)} Abonnenten`;
  }

  const longVideos = $derived(data.videos.filter((v) => !v.isShort));
  const shorts = $derived(data.videos.filter((v) => v.isShort));

  // Sortier-Chips (YT-Stil): Neueste / Beliebt / Älteste — serverseitig sortiert
  const sortOptions: [ChannelSort, string][] = [
    ['newest', 'Neueste'],
    ['popular', 'Beliebt'],
    ['oldest', 'Älteste'],
  ];

  function setSort(sort: ChannelSort) {
    const target = sort === 'newest' ? page.url.pathname : `${page.url.pathname}?sort=${sort}`;
    void goto(target, { noScroll: true, keepFocus: true });
  }
</script>

<svelte:head>
  <title>{data.channel.name} — MeshTube</title>
</svelte:head>

<!-- Banner -->
<div class="bg-surface-3 -mx-4 -mt-4 sm:mx-0 sm:mt-0 sm:rounded-2xl h-32 overflow-hidden sm:h-48">
  {#if data.channel.bannerUrl && !bannerFailed}
    <button
      type="button"
      onclick={() => openLightbox(data.channel.bannerUrl!, `Banner von ${data.channel.name}`)}
      class="h-full w-full cursor-zoom-in"
    >
      <img
        src={resolveUrl(data.channel.bannerUrl)}
        alt=""
        decoding="async"
        onerror={() => (bannerFailed = true)}
        class="h-full w-full object-cover"
      />
    </button>
  {:else}
    <div
      class="from-accent/30 to-surface-2 h-full w-full bg-gradient-to-br via-purple-900/30"
    ></div>
  {/if}
</div>

<div class="mt-4 flex items-center gap-4 sm:mt-6">
  <div class="relative shrink-0">
    <div
      class="h-20 w-20 overflow-hidden rounded-full border-4 sm:h-28 sm:w-28 {isLive
        ? 'border-red-500'
        : 'border-surface'}"
    >
      {#if data.channel.avatarUrl && !avatarFailed}
        <button
          type="button"
          onclick={() => openLightbox(data.channel.avatarUrl!, data.channel.name, true)}
          class="h-full w-full cursor-zoom-in"
        >
          <img
            src={resolveUrl(data.channel.avatarUrl)}
            alt={data.channel.name}
            decoding="async"
            onerror={() => (avatarFailed = true)}
            class="h-full w-full object-cover"
          />
        </button>
      {:else}
        <div
          class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-3xl font-bold text-white"
        >
          {data.channel.name.slice(0, 1).toUpperCase()}
        </div>
      {/if}
    </div>
    {#if isLive}
      <a
        href="/live/@{data.channel.handle}"
        class="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded bg-red-600 px-2 py-0.5 text-[10px] font-bold tracking-wide text-white uppercase hover:bg-red-500"
      >
        Live
      </a>
    {/if}
  </div>
  <div class="min-w-0">
    <h1 class="truncate text-xl font-bold sm:text-2xl">{data.channel.name}</h1>
    <p class="text-sm text-zinc-400">
      @{data.channel.handle}
      · {subscriberLabel(subscriberCount)}
      {#if data.channel.videoCount !== undefined}
        · {data.channel.videoCount}
        {data.channel.videoCount === 1 ? 'Video' : 'Videos'}
      {/if}
    </p>
  </div>
  <div class="ml-auto flex shrink-0 items-center gap-2">
    {#key data.channel.id}
      <SubscribeButton
        channelId={data.channel.id}
        loggedIn={data.user !== null}
        compact
        onSubscribedChange={(subscribed) => (subscriberCount += subscribed ? 1 : -1)}
      />
    {/key}
    <button
      type="button"
      onclick={shareChannel}
      class="border-line hover:bg-surface-3 flex shrink-0 items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-medium"
      aria-label="Kanal teilen"
    >
      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"
        />
      </svg>
      <span class="hidden sm:inline">Teilen</span>
    </button>
  </div>
</div>

<!-- Eingebetteter Live-Stream (wenn der Kanal gerade live ist) -->
{#if liveStream}
  <div class="mt-6">
    <div class="mx-auto max-w-3xl">
      <LivePlayer
        whepUrl={liveStream.whepUrl}
        hlsUrl={liveStream.hlsUrl}
        poster={liveStream.thumbnailUrl}
        live={true}
        viewers={liveStream.viewers}
        startedAt={liveStream.startedAt}
        channelAvatarUrl={liveStream.channel.avatarUrl}
        channelName={liveStream.channel.name}
      />
      <div class="mt-2 flex items-center justify-between gap-2">
        <p class="truncate font-medium">{liveStream.title}</p>
        <a
          href="/live/@{data.channel.handle}"
          class="border-line hover:bg-surface-3 shrink-0 rounded-full border px-3 py-1 text-sm font-medium"
        >
          Vollbild &amp; Chat
        </a>
      </div>
    </div>
  </div>
{/if}

<!-- Tabs -->
<div class="border-line mt-6 flex gap-6 border-b text-sm font-medium">
  {#each [['videos', 'Videos'], ['shorts', 'Shorts'], ['about', 'Über']] as [key, label] (key)}
    <button
      onclick={() => (tab = key as typeof tab)}
      class="-mb-px border-b-2 pb-2 transition-colors {tab === key
        ? 'border-accent text-zinc-100'
        : 'border-transparent text-zinc-400 hover:text-zinc-100'}"
    >
      {label}
    </button>
  {/each}
</div>

{#if tab !== 'about'}
  <div class="mt-4 flex gap-2">
    {#each sortOptions as [key, label] (key)}
      <button
        onclick={() => setSort(key)}
        class="rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors {data.sort === key
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
        aria-pressed={data.sort === key}
      >
        {label}
      </button>
    {/each}
  </div>
{/if}

<div class="mt-6">
  {#if tab === 'videos'}
    {#if longVideos.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">Noch keine Videos.</p>
    {:else}
      <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {#each longVideos as video (video.id)}
          <VideoCard {video} />
        {/each}
      </div>
    {/if}
  {:else if tab === 'shorts'}
    {#if shorts.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">Noch keine Shorts.</p>
    {:else}
      <div
        class="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
      >
        {#each shorts as video (video.id)}
          <ShortCard {video} fluid />
        {/each}
      </div>
    {/if}
  {:else}
    <div class="max-w-2xl space-y-6 text-sm">
      <div class="space-y-2">
        <h2 class="text-base font-semibold">Beschreibung</h2>
        {#if data.channel.description}
          <p class="whitespace-pre-wrap">{data.channel.description}</p>
        {:else}
          <p class="text-zinc-500">Keine Beschreibung.</p>
        {/if}
      </div>

      {#if data.channel.links.length > 0}
        <div class="space-y-3">
          <h2 class="text-base font-semibold">Links</h2>
          <ChannelLinks links={data.channel.links} />
        </div>
      {/if}

      <p class="text-zinc-500">Kanal erstellt am {formatDate(data.channel.createdAt)}</p>
    </div>
  {/if}
</div>
