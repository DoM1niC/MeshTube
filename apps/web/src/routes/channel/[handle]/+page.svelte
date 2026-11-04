<script lang="ts" module>
  import type { PublicVideo } from '@meshtube/shared';

  /** Stand der Listen, mit dem „Zurück" die Seite wieder so lang macht wie vorher. */
  interface ChannelLists {
    channelId: string;
    sort: string;
    videos: PublicVideo[];
    shorts: PublicVideo[];
    longCursor: number | null;
    shortCursor: number | null;
  }

  // Die Listen liegen im Arbeitsspeicher, NICHT im Snapshot: SvelteKit schreibt
  // Snapshots bei jedem Verstecken des Tabs in den sessionStorage, und ein paar
  // Hundert Videos samt Beschreibung sind schnell ein Megabyte. Nach einem
  // Neuladen ist der Speicher leer — dann kommt nur der Reiter zurück.
  // Beschrieben wird er nur im Browser (capture läuft nie beim SSR).
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- Zwischenspeicher, nichts rendert daraus
  const listCache = new Map<string, ChannelLists>();
  const LIST_CACHE_SIZE = 10;
  const cacheRun = Date.now().toString(36);
  let instances = 0;

  /**
   * Schlüssel je Seiten-Instanz, mit dem Seitenaufruf davor: Ein Schlüssel, der
   * von VOR einem Neuladen im sessionStorage liegt, trifft nie einen neuen Eintrag.
   */
  function newCacheKey(): string {
    instances += 1;
    return `${cacheRun}-${instances}`;
  }

  function rememberLists(key: string, lists: ChannelLists): void {
    listCache.delete(key); // ans Ende — die Map hält die Einfügereihenfolge
    listCache.set(key, lists);
    if (listCache.size > LIST_CACHE_SIZE) listCache.delete(listCache.keys().next().value!);
  }
</script>

<script lang="ts">
  import { descriptionText } from '#lib/emoji.ts';
  import { apiFetch, pageUrl, resolveUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { PublicLiveStream } from '@meshtube/shared';
  import HorizontalScroller from '#lib/components/HorizontalScroller.svelte';
  import ChannelLinks from '#lib/components/ChannelLinks.svelte';
  import LivePlayer from '#lib/components/LivePlayer.svelte';
  import ShortCard from '#lib/components/ShortCard.svelte';
  import SubscribeButton from '#lib/components/SubscribeButton.svelte';
  import VideoCard from '#lib/components/VideoCard.svelte';
  import { formatDate, formatViews } from '#lib/format.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { shareLink } from '#lib/share.ts';
  import { confirmDialog, openLightbox, toast } from '#lib/ui.svelte.ts';
  import { blockChannel } from '#lib/blocks.ts';
  import type { ChannelSort } from './+page';
  import type { Snapshot } from './$types';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { metaDescription, previewImage } from '#lib/meta.ts';

  let { data } = $props();

  type ChannelTab = 'overview' | 'videos' | 'shorts' | 'about';
  let tab = $state<ChannelTab>('overview');

  // Reiterwechsel immer oben beginnen: die „Alle ansehen"-Knöpfe stehen weit
  // unten in der Übersicht — ohne das landet man mitten in der neuen Liste.
  // Mobil scrollt <main> intern (Dokument-Scroll ist aus), ab sm das Dokument;
  // das jeweils andere ist ein No-op.
  function selectTab(next: ChannelTab) {
    tab = next;
    document.querySelector('main')?.scrollTo({ top: 0, behavior: 'smooth' });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ── Infinite Scroll, getrennt je Reiter ───────────────────────────────────
  // Bewusst zwei Zustände: Videos und Shorts werden serverseitig als eigene
  // Listen geladen (type=video|short). Mit EINER gemischten Liste brachte eine
  // nachgeladene Seite dem aktiven Reiter oft nichts, der Sentinel blieb an
  // derselben Stelle — und ein IntersectionObserver meldet sich nur bei einem
  // Zustandswechsel. Danach lud nie wieder etwas nach.
  // Listen werden nur ersetzt, nie verändert — daher $state.raw (kein Proxy je Video).
  let extraLong = $state.raw<PublicVideo[]>([]);
  let longCursorOverride = $state<number | null | undefined>(undefined);
  let longLoading = $state(false);
  let longSentinel = $state<HTMLDivElement>();

  let extraShorts = $state.raw<PublicVideo[]>([]);
  let shortCursorOverride = $state<number | null | undefined>(undefined);
  let shortLoading = $state(false);
  let shortSentinel = $state<HTMLDivElement>();

  // Nach „Zurück" die Listen, wie sie waren (erste Seite + nachgeladene) statt
  // der frisch geladenen ersten Seite — siehe snapshot unten.
  let restoredLong = $state.raw<PublicVideo[] | null>(null);
  let restoredShorts = $state.raw<PublicVideo[] | null>(null);

  // Kanal-/Sortierwechsel → angehängte Seiten verwerfen. epoch ist bewusst KEIN
  // $state (lesen+schreiben im Effect würde ihn endlos selbst neu auslösen).
  let epoch = 0;
  function resetLists(saved: ChannelLists | null) {
    restoredLong = saved?.videos ?? null;
    extraLong = [];
    longCursorOverride = saved ? saved.longCursor : undefined;
    longLoading = false;
    restoredShorts = saved?.shorts ?? null;
    extraShorts = [];
    shortCursorOverride = saved ? saved.shortCursor : undefined;
    shortLoading = false;
    epoch += 1;
  }
  $effect(() => {
    void data.channel.id;
    void data.sort;
    resetLists(null);
  });

  const longCursor = $derived(
    longCursorOverride === undefined ? data.videos.nextCursor : longCursorOverride,
  );
  const shortCursor = $derived(
    shortCursorOverride === undefined ? data.shorts.nextCursor : shortCursorOverride,
  );

  async function loadMore(kind: 'video' | 'short') {
    const isVideo = kind === 'video';
    const cursor = isVideo ? longCursor : shortCursor;
    if ((isVideo ? longLoading : shortLoading) || cursor === null) return;
    if (isVideo) longLoading = true;
    else shortLoading = true;
    const requestEpoch = epoch;
    try {
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder
      const params = new URLSearchParams({ type: kind, cursor: String(cursor) });
      if (data.sort !== 'newest') params.set('sort', data.sort);
      const res = await apiFetch(
        `/api/v1/channels/${data.channel.handle}/videos?${params.toString()}`,
      );
      if (requestEpoch !== epoch) return;
      if (!res.ok) {
        if (isVideo) longCursorOverride = null;
        else shortCursorOverride = null;
        return;
      }
      const body = (await res.json()) as { items: PublicVideo[]; nextCursor: number | null };
      if (requestEpoch !== epoch) return;
      // Offset-Pagination kann einen bereits gezeigten Treffer erneut liefern —
      // doppelte Keys würden den {#each}-Block sprengen.
      const known = new Set((isVideo ? longVideos : shorts).map((v) => v.id));
      const fresh = body.items.filter((v) => !known.has(v.id));
      if (isVideo) {
        extraLong = [...extraLong, ...fresh];
        longCursorOverride = body.nextCursor;
      } else {
        extraShorts = [...extraShorts, ...fresh];
        shortCursorOverride = body.nextCursor;
      }
    } catch {
      if (requestEpoch === epoch) {
        if (isVideo) longCursorOverride = null;
        else shortCursorOverride = null;
      }
    } finally {
      // Bedingungslos zurücksetzen: bei einem Epoch-Wechsel bliebe das Flag sonst
      // für immer true und der Reiter würde nie wieder nachladen.
      if (isVideo) longLoading = false;
      else shortLoading = false;
    }
  }

  function observe(node: HTMLDivElement | undefined, kind: 'video' | 'short') {
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore(kind);
      },
      { rootMargin: '400px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }

  $effect(() => observe(longSentinel, 'video'));
  $effect(() => observe(shortSentinel, 'short'));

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

  // Föderiertes Fediverse-Handle (handle@domain) — damit lässt sich der Kanal aus
  // PeerTube/Mastodon per Suche finden und abonnieren. Domain = Host der Instanz
  // (über pageUrl, die zentrale Stelle für teilbare Adressen).
  // Erst im Click-Handler bilden: beim SSR gäbe pageUrl('/') nur '/' zurück und
  // new URL('/') würde werfen.
  async function copyHandle() {
    const fediHandle = `${data.channel.handle}@${new URL(pageUrl('/')).host}`;
    try {
      await navigator.clipboard.writeText(fediHandle);
      toast(t('channel.handleCopied'), 'success');
    } catch {
      toast(t('share.copyManually'), 'info');
    }
  }

  // Kanal-URL in die Zwischenablage (die Adresse der Kanalseite, NICHT das
  // Fediverse-Handle darüber — die beiden werden sonst gern verwechselt).
  async function copyChannelUrl() {
    menuOpen = false;
    try {
      await navigator.clipboard.writeText(pageUrl(`/channel/@${data.channel.handle}`));
      toast(t('channel.urlCopied'), 'success');
    } catch {
      toast(t('share.copyManually'), 'info');
    }
  }

  // Overflow-Menü (URL kopieren, Kanal blockieren)
  let menuOpen = $state(false);
  async function blockThisChannel() {
    menuOpen = false;
    const ok = await confirmDialog({
      title: t('channel.block'),
      message: t('settings.blockedChannelsHint'),
      confirmLabel: t('channel.block'),
      danger: true,
    });
    if (!ok) return;
    await blockChannel(data.channel.id, data.channel.name);
  }

  // Live-Status reaktiv halten (Streamer geht offline/online) — alle 10 s aktualisieren.
  // Writable $derived: folgt data.liveStream (Navigation), wird vom Poll überschrieben.
  let liveStream = $derived<PublicLiveStream | null>(data.liveStream);
  const isLive = $derived(liveStream !== null);
  $effect(() => {
    if (!data.config?.livestreaming) return;
    const handle = data.channel.handle;
    return pollWhileVisible(async () => {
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
  });

  // Abonnenten-Zähler: aus dem Load, Abo/Deabo passt live an (writable derived)
  let subscriberCount = $derived(data.channel.subscriberCount ?? 0);

  function subscriberLabel(count: number): string {
    if (count === 1) return t('channel.subscriberOne');
    return t('channel.subscriberMany', { count: formatViews(count) });
  }

  // Serverseitig bereits nach Typ getrennt — kein Client-Filter mehr nötig.
  const longVideos = $derived([...(restoredLong ?? data.videos.items), ...extraLong]);
  const shorts = $derived([...(restoredShorts ?? data.shorts.items), ...extraShorts]);
  // Übersicht: Anreißer statt vollständiger Listen. „Neueste" und „Beliebteste"
  // kommen aus eigenen Abfragen, damit sie nicht der Sortierung des
  // Videos-Reiters folgen bzw. nicht von Shorts leergefiltert werden.
  const overviewLatest = $derived(data.latest);
  const overviewPopular = $derived(data.popular.slice(0, 8));
  const overviewShorts = $derived(shorts.slice(0, 12));
  const overviewEmpty = $derived(
    overviewLatest.length === 0 && overviewPopular.length === 0 && overviewShorts.length === 0,
  );

  // Tabs: Videos / Shorts / Über
  const tabs: { key: ChannelTab; labelKey: MessageKey }[] = [
    { key: 'overview', labelKey: 'channel.tabOverview' },
    { key: 'videos', labelKey: 'channel.tabVideos' },
    { key: 'shorts', labelKey: 'channel.tabShorts' },
    { key: 'about', labelKey: 'channel.tabAbout' },
  ];

  // Sortier-Chips (YT-Stil): Neueste / Beliebt / Älteste — serverseitig sortiert
  const sortOptions: [ChannelSort, MessageKey][] = [
    ['newest', 'channel.sortNewest'],
    ['popular', 'channel.sortPopular'],
    ['oldest', 'channel.sortOldest'],
  ];

  function setSort(sort: ChannelSort) {
    const target = sort === 'newest' ? page.url.pathname : `${page.url.pathname}?sort=${sort}`;
    void goto(target, { reset: false });
  }

  // ── Zurück zur Kanalseite ────────────────────────────────────────────────
  // Wer im Shorts-Reiter einen Short öffnet und zurückkommt, landet im selben
  // Reiter an derselben Stelle. Die Scroll-Position setzt das Layout, und zwar
  // NACH diesem Snapshot — bis dahin muss die Seite wieder so lang sein wie
  // vorher, samt nachgeladener Seiten.
  const cacheKey = newCacheKey();
  export const snapshot: Snapshot<{ tab: ChannelTab; lists: string }> = {
    capture: () => {
      // je Sortierung: ein Sortierwechsel ist ein eigener Verlaufseintrag derselben Instanz
      const key = `${cacheKey}:${data.sort}`;
      rememberLists(key, {
        channelId: data.channel.id,
        sort: data.sort,
        videos: longVideos,
        shorts,
        longCursor,
        shortCursor,
      });
      return { tab, lists: key };
    },
    restore: (saved) => {
      if (!saved) return;
      if (tabs.some((item) => item.key === saved.tab)) tab = saved.tab;
      const lists = listCache.get(saved.lists);
      if (lists?.channelId === data.channel.id && lists.sort === data.sort) resetLists(lists);
    },
  };

  // ── Link-Vorschau (Open Graph / Twitter Card) ────────────────────────
  const ogDescription = $derived(
    metaDescription(
      data.channel.description,
      t('meta.channelDescription', { channel: data.channel.name }),
    ),
  );
  // Banner (breit) schlägt Avatar (quadratisch) — siehe previewImage()
  const ogImage = $derived(
    previewImage(data.origin, data.channel.bannerUrl, data.channel.avatarUrl),
  );
</script>

<svelte:head>
  <title>{data.channel.name} — {instanceName()}</title>
  <meta name="description" content={ogDescription} />
  <meta property="og:type" content="profile" />
  <meta property="og:title" content={data.channel.name} />
  <meta property="og:description" content={ogDescription} />
  <meta property="og:site_name" content={instanceName()} />
  <meta property="og:url" content={`${data.origin}/channel/@${data.channel.handle}`} />
  <meta property="og:image" content={ogImage.url} />
  <meta name="twitter:card" content={ogImage.card} />
  <meta name="twitter:title" content={data.channel.name} />
  <meta name="twitter:description" content={ogDescription} />
  <meta name="twitter:image" content={ogImage.url} />
  <!-- RSS-Auto-Discovery: Feed-Reader finden den Kanal-Feed automatisch -->
  <link
    rel="alternate"
    type="application/rss+xml"
    title={data.channel.name}
    href="/api/v1/channels/{data.channel.handle}/rss"
  />
</svelte:head>

<!-- Banner -->
<div class="bg-surface-3 -mx-4 -mt-4 sm:mx-0 sm:mt-0 sm:rounded-2xl h-32 overflow-hidden sm:h-48">
  {#if data.channel.bannerUrl && !bannerFailed}
    <button
      type="button"
      onclick={() =>
        openLightbox(data.channel.bannerUrl!, t('channel.bannerAlt', { name: data.channel.name }))}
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
        {t('nav.live')}
      </a>
    {/if}
  </div>
  <div class="min-w-0">
    <h1 class="truncate text-xl font-bold sm:text-2xl">{data.channel.name}</h1>
    <p class="text-sm text-zinc-400">
      <button
        type="button"
        onclick={copyHandle}
        class="hover:text-accent-text inline-flex items-center gap-1 align-middle transition-colors"
        title={t('channel.copyHandle')}
      >
        @{data.channel.handle}
        <span class="sr-only">{t('channel.copyHandle')}</span>
        <svg
          class="h-3.5 w-3.5 opacity-70"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path stroke-linecap="round" stroke-linejoin="round" d="M5 15V5a2 2 0 0 1 2-2h10" />
        </svg>
      </button>
      · {subscriberLabel(subscriberCount)}
      {#if data.channel.videoCount !== undefined}
        · {data.channel.videoCount === 1
          ? t('channel.videoCountOne')
          : t('channel.videoCountMany', { count: data.channel.videoCount })}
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
      aria-label={t('channel.shareChannel')}
    >
      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"
        />
      </svg>
      <span class="hidden sm:inline">{t('channel.share')}</span>
    </button>
    {#if data.user}
      <div class="relative">
        <button
          type="button"
          onclick={() => (menuOpen = !menuOpen)}
          class="border-line hover:bg-surface-3 flex h-10 w-10 shrink-0 items-center justify-center rounded-full border"
          aria-label={t('channel.moreActions')}
          aria-expanded={menuOpen}
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <circle cx="12" cy="5" r="1.7" />
            <circle cx="12" cy="12" r="1.7" />
            <circle cx="12" cy="19" r="1.7" />
          </svg>
        </button>
        {#if menuOpen}
          <button
            type="button"
            class="fixed inset-0 z-10 cursor-default"
            aria-label={t('ui.closeMenu')}
            onclick={() => (menuOpen = false)}
          ></button>
          <div
            class="border-line bg-surface-2 absolute right-0 z-20 mt-2 w-52 rounded-xl border p-1.5 shadow-xl"
          >
            <button
              type="button"
              onclick={copyChannelUrl}
              class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
            >
              <svg
                class="h-4.5 w-4.5 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.5 1.5M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19"
                />
              </svg>
              {t('channel.copyUrl')}
            </button>
            <button
              type="button"
              onclick={blockThisChannel}
              class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-red-400"
            >
              <svg
                class="h-4.5 w-4.5 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <circle cx="12" cy="12" r="9" />
                <path stroke-linecap="round" d="M5.6 5.6l12.8 12.8" />
              </svg>
              {t('channel.block')}
            </button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>

<!-- Eingebetteter Live-Stream (wenn der Kanal gerade live ist) -->
{#if liveStream}
  <div class="mt-6">
    <div class="mx-auto max-w-3xl">
      <LivePlayer
        whepUrl={liveStream.whepUrl}
        hlsUrl={liveStream.hlsUrl}
        moqUrl={liveStream.moqUrl ?? null}
        poster={liveStream.thumbnailUrl}
        live={true}
        reconnecting={liveStream.reconnecting ?? false}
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
          {t('channel.fullscreenChat')}
        </a>
      </div>
    </div>
  </div>
{/if}

<!-- Tabs -->
<div class="border-line mt-6 flex gap-6 border-b text-sm font-medium">
  {#each tabs as item (item.key)}
    <button
      onclick={() => selectTab(item.key)}
      aria-pressed={tab === item.key}
      class="-mb-px border-b-2 pb-2 transition-colors {tab === item.key
        ? 'border-accent text-zinc-100'
        : 'border-transparent text-zinc-400 hover:text-zinc-100'}"
    >
      {t(item.labelKey)}
    </button>
  {/each}
</div>

{#if tab === 'videos' || tab === 'shorts'}
  <div class="mt-4 flex gap-2">
    {#each sortOptions as [key, labelKey] (key)}
      <button
        onclick={() => setSort(key)}
        class="rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors {data.sort === key
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
        aria-pressed={data.sort === key}
      >
        {t(labelKey)}
      </button>
    {/each}
  </div>
{/if}

<div class="mt-6">
  {#if tab === 'overview'}
    {#if overviewEmpty}
      <p class="py-12 text-center text-sm text-zinc-500">{t('channel.noVideos')}</p>
    {:else}
      <div class="space-y-10">
        {#if overviewLatest.length > 0}
          <section>
            <div class="mb-3 flex items-baseline justify-between gap-3">
              <h2 class="text-base font-semibold">{t('channel.latestVideos')}</h2>
              <button
                onclick={() => selectTab('videos')}
                class="text-accent-text shrink-0 text-sm font-medium hover:underline"
              >
                {t('channel.showAll')}
              </button>
            </div>
            <div
              class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
            >
              {#each overviewLatest as video (video.id)}
                <VideoCard {video} />
              {/each}
            </div>
          </section>
        {/if}

        {#if overviewShorts.length > 0}
          <section>
            <div class="mb-3 flex items-baseline justify-between gap-3">
              <h2 class="text-base font-semibold">{t('channel.tabShorts')}</h2>
              <button
                onclick={() => selectTab('shorts')}
                class="text-accent-text shrink-0 text-sm font-medium hover:underline"
              >
                {t('channel.showAll')}
              </button>
            </div>
            <HorizontalScroller fit>
              {#each overviewShorts as video (video.id)}
                <ShortCard {video} fluid channelScope channelSort={data.sort} />
              {/each}
            </HorizontalScroller>
          </section>
        {/if}

        {#if overviewPopular.length > 0}
          <section>
            <h2 class="mb-3 text-base font-semibold">{t('channel.popularVideos')}</h2>
            <div
              class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
            >
              {#each overviewPopular as video (video.id)}
                <VideoCard {video} />
              {/each}
            </div>
          </section>
        {/if}
      </div>
    {/if}
  {:else if tab === 'videos'}
    {#if longVideos.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">{t('channel.noVideos')}</p>
    {:else}
      <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {#each longVideos as video (video.id)}
          <VideoCard {video} />
        {/each}
      </div>
    {/if}
    {#if longCursor !== null}
      <div bind:this={longSentinel} class="h-1"></div>
    {/if}
  {:else if tab === 'shorts'}
    {#if shorts.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">{t('channel.noShorts')}</p>
    {:else}
      <div
        class="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
      >
        {#each shorts as video (video.id)}
          <ShortCard {video} fluid channelScope channelSort={data.sort} />
        {/each}
      </div>
    {/if}
    {#if shortCursor !== null}
      <div bind:this={shortSentinel} class="h-1"></div>
    {/if}
  {:else}
    <div class="max-w-2xl space-y-6 text-sm">
      <div class="space-y-2">
        <h2 class="text-base font-semibold">{t('channel.aboutDescription')}</h2>
        {#if data.channel.description}
          <p use:descriptionText={{ text: data.channel.description }}></p>
        {:else}
          <p class="text-zinc-500">{t('channel.noDescription')}</p>
        {/if}
      </div>

      {#if data.channel.links.length > 0}
        <div class="space-y-3">
          <h2 class="text-base font-semibold">{t('channel.links')}</h2>
          <ChannelLinks links={data.channel.links} />
        </div>
      {/if}

      <p class="text-zinc-500">
        {t('channel.createdOn', { date: formatDate(data.channel.createdAt) })}
      </p>
    </div>
  {/if}
</div>
