<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { goto, refreshAll } from '$app/navigation';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { categoryName } from '#lib/categories.ts';
  import type { PublicVideo } from '@meshtube/shared';
  import type { PublicLiveStream } from '@meshtube/shared';
  import ChipRow from '#lib/components/ChipRow.svelte';
  import HorizontalScroller from '#lib/components/HorizontalScroller.svelte';
  import LiveCard from '#lib/components/LiveCard.svelte';
  import PullToRefresh from '#lib/components/PullToRefresh.svelte';
  import RemoteShortCard from '#lib/components/RemoteShortCard.svelte';
  import RemoteVideoCard from '#lib/components/RemoteVideoCard.svelte';
  import ShortCard from '#lib/components/ShortCard.svelte';
  import VideoCard from '#lib/components/VideoCard.svelte';
  import type { HomeFeed } from './+page';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // Beschreibung der Instanz (Admin → Einstellungen), sonst ein Satz mit ihrem Namen
  const homeDescription = $derived(
    data.config?.instanceDescription?.trim() || t('feed.metaDescription', { name: instanceName() }),
  );

  // Reihenfolge = Anzeige der Chips (nur eingeloggt)
  const FEEDS: [HomeFeed, MessageKey][] = [
    ['fuer-dich', 'feed.forYou'],
    ['abos', 'nav.subscriptions'],
    ['weiterschauen', 'feed.continueWatching'],
    ['neu', 'feed.newest'],
  ];

  const activeFeed = $derived<HomeFeed>(data.activeFeed ?? 'neu');
  const activeCategory = $derived(data.activeCategory ?? '');
  // Filter-Chips: „Alle" + nach Popularität sortierte Kategorien (Server liefert
  // sie gerankt); horizontaler Scroller (ChipRow) übernimmt den Überlauf.
  const categoryChips = $derived([
    // „Alle" bleibt auf dem aktuellen Stöber-Feed (für-dich/neu); eine konkrete
    // Kategorie filtert immer den chronologischen Feed (serverseitig nur dort aktiv).
    { key: '', label: t('feed.all'), href: `/?feed=${activeFeed}`, active: activeCategory === '' },
    ...data.categories.map((c) => ({
      key: c.slug,
      label: categoryName(c),
      href: `/?feed=neu&category=${c.slug}`,
      active: activeCategory === c.slug,
    })),
  ]);
  // Live-/Remote-Reihen nur in den „Stöbern"-Feeds und nicht in der Kategorieansicht
  const showRows = $derived(
    !activeCategory && (activeFeed === 'neu' || activeFeed === 'fuer-dich'),
  );
  // Shorts-Reihe zusätzlich im Abos-Tab (Shorts der abonnierten Kanäle, getrennt
  // vom Video-Feed) — die globale Live-/Remote-Reihe bleibt den Stöber-Feeds vorbehalten.
  const showShorts = $derived(showRows || (!activeCategory && activeFeed === 'abos'));
  const feedHeading = $derived(
    activeFeed === 'fuer-dich'
      ? t('feed.forYou')
      : activeFeed === 'abos'
        ? t('feed.yourSubscriptions')
        : activeFeed === 'weiterschauen'
          ? t('feed.continueWatching')
          : t('feed.videos'),
  );

  // Filter wechseln: URL-Param trägt den Feed und überlebt so F5. „Start"/Logo
  // führt bewusst wieder auf den Standard („Für dich") — kein Redirect-Umweg.
  function selectFeed(key: HomeFeed): void {
    void goto(`/?feed=${key}`, { reset: false });
  }

  // „Jetzt live"-Sektion in Echtzeit halten (Streams gehen offline/online) — alle 10 s,
  // ohne den Video-Grid + Infinite-Scroll zurückzusetzen.
  let liveStreams = $derived<PublicLiveStream[]>(data.liveStreams);
  $effect(() => {
    // Ohne Livestreaming auf der Instanz gibt es nichts nachzuladen
    if (!data.config?.livestreaming) return;
    return pollWhileVisible(async () => {
      try {
        const res = await apiFetch('/api/v1/live/feed');
        if (res.ok) liveStreams = ((await res.json()) as { items: PublicLiveStream[] }).items;
      } catch {
        /* kurz nicht erreichbar */
      }
    }, 10000);
  });

  // Nachgeladene Seiten (Infinite Scroll) getrennt vom Load-Ergebnis halten,
  // damit ein invalidiertes `data` den Zustand sauber zurücksetzt.
  let extraVideos = $state<PublicVideo[]>([]);
  let cursorOverride = $state<number | null | undefined>(undefined);
  let loadingMore = $state(false);
  let sentinel = $state<HTMLDivElement>();
  // „Für dich" paginiert über eine Feed-Sitzung: Der Server merkt sich, was er
  // in dieser Sitzung schon geliefert hat, und schließt es beim Nachladen aus.
  // Der Cursor ist dort also eine Seitennummer, kein Zeitstempel.
  let sessionOverride = $state<string | null | undefined>(undefined);
  const feedSession = $derived(
    sessionOverride === undefined ? (data.feedSession ?? null) : sessionOverride,
  );

  // Feed-/Kategoriewechsel → Infinite-Scroll-Zustand zurücksetzen, sonst blieben
  // die Videos des vorigen Feeds angehängt. epoch verwirft veraltete loadMore-Antworten.
  // WICHTIG: epoch ist KEIN $state — sonst würde `epoch += 1` (liest+schreibt) den
  // Effect endlos selbst neu auslösen und den Browser einfrieren.
  let epoch = 0;
  $effect(() => {
    void data.activeCategory;
    void data.activeFeed;
    // Auch eine neu geladene erste Seite (refreshAll) setzt zurück — die alten
    // Folgeseiten passten nicht mehr dazu (doppelte Einträge im {#each}).
    void data.videos;
    extraVideos = [];
    cursorOverride = undefined;
    sessionOverride = undefined;
    // Eine laufende Anfrage wird über epoch verworfen und räumt ihr
    // loadingMore dann NICHT mehr ab — ohne das hier bliebe das Nachladen im
    // neuen Feed für immer gesperrt.
    loadingMore = false;
    epoch += 1;
  });

  const videos = $derived([...data.videos, ...extraVideos]);
  // Föderierte Sektion: Shorts (Hochformat-Reihe) getrennt von Videos (Grid)
  const remoteShorts = $derived(data.remoteVideos.filter((v) => v.isShort));
  const remoteLongs = $derived(data.remoteVideos.filter((v) => !v.isShort));
  const nextCursor = $derived(cursorOverride === undefined ? data.nextCursor : cursorOverride);

  function feedQuery(): string {
    if (activeFeed !== 'neu') return `type=video&feed=${activeFeed}`;
    if (activeCategory) return `type=video&category=${encodeURIComponent(activeCategory)}`;
    return 'type=video';
  }

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    const requestEpoch = epoch;
    try {
      // „Für dich": Seitennummer + Sitzung. Alle anderen Feeds bleiben beim
      // chronologischen Zeitstempel-Cursor.
      const paging =
        activeFeed === 'fuer-dich'
          ? `&page=${nextCursor}${feedSession ? `&session=${encodeURIComponent(feedSession)}` : ''}`
          : `&cursor=${nextCursor}`;
      const res = await apiFetch(`/api/v1/videos/feed?${feedQuery()}${paging}`);
      // Feed inzwischen gewechselt → veraltete Antwort verwerfen
      if (requestEpoch !== epoch) return;
      if (!res.ok) {
        cursorOverride = null;
        return;
      }
      const body = (await res.json()) as {
        items: PublicVideo[];
        nextCursor: number | null;
        session?: string;
      };
      if (requestEpoch !== epoch) return;
      const known = new Set(videos.map((v) => v.id));
      const fresh = body.items.filter((v) => !known.has(v.id));
      extraVideos = [...extraVideos, ...fresh];
      // Bringt eine Antwort nichts Neues, ist hier Schluss. Sonst bleibt der
      // Sentinel im Bild, der IntersectionObserver löst sofort das nächste
      // Nachladen aus — und der Feed hängt in einer Endlosschleife aus Requests,
      // in der nur die Skeleton-Karten flackern und die Liste springt.
      cursorOverride = fresh.length > 0 ? body.nextCursor : null;
      if (body.session) sessionOverride = body.session;
    } catch {
      if (requestEpoch === epoch) cursorOverride = null;
    } finally {
      if (requestEpoch === epoch) loadingMore = false;
    }
  }

  $effect(() => {
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { rootMargin: '400px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  });

  // Pull-to-Refresh (mobil): Infinite-Scroll-Zustand verwerfen + Load neu laufen
  // lassen (frische erste Seite, Live-/Remote-Reihen inklusive). Neu gemischt
  // wird serverseitig: Seite 1 ohne Sitzungs-ID setzt die laufende Feed-Sitzung
  // fort und bringt, was darin noch nicht dran war (`resumeFeedSession`).
  async function refresh() {
    extraVideos = [];
    cursorOverride = undefined;
    sessionOverride = undefined;
    epoch += 1;
    await refreshAll();
  }
</script>

<svelte:head>
  <title>{instanceName()}</title>
  <meta name="description" content={homeDescription} />
  <!-- Link-Vorschau (OG/Twitter): das Instanz-Logo statt eines zufälligen Video-Thumbnails -->
  <meta property="og:title" content={instanceName()} />
  <meta property="og:description" content={homeDescription} />
  <meta property="og:type" content="website" />
  <meta property="og:image" content="{data.origin}/og-image.png" />
  <meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<PullToRefresh onRefresh={refresh} />

<!-- Feed-Filter (nur eingeloggt): Für dich / Abos / Weiterschauen / Neueste -->
{#if data.loggedIn}
  <ChipRow class="mb-4">
    {#each FEEDS as [key, labelKey] (key)}
      <button
        type="button"
        onclick={() => selectFeed(key)}
        aria-pressed={activeFeed === key}
        class="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors {activeFeed ===
        key
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
      >
        {t(labelKey)}
      </button>
    {/each}
  </ChipRow>
{/if}

{#if (activeFeed === 'fuer-dich' || activeFeed === 'neu') && data.categories.length > 0}
  <!-- Kategorien als horizontaler Scroller (Pfeile + Wischen, wie auf Watch) —
       zeigt alle Kategorien, statt bei 8 abzuschneiden. -->
  <ChipRow class="mb-6">
    {#each categoryChips as chip (chip.key)}
      <a
        href={chip.href}
        aria-current={chip.active ? 'page' : undefined}
        class="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors {chip.active
          ? 'bg-accent text-white'
          : 'bg-surface-3 hover:bg-line text-zinc-300'}"
      >
        {chip.label}
      </a>
    {/each}
  </ChipRow>
{/if}

{#if showRows && liveStreams.length > 0}
  <section class="mb-8">
    <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
      <span
        class="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-red-500 to-pink-600"
      >
        <svg
          class="h-4 w-4 text-white"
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
      {t('feed.liveNow')}
    </h2>
    <!-- data-tv-autofocus: Fernseher starten auf dem ersten Inhalt, nicht auf den Chips -->
    <div
      class="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      data-tv-autofocus
    >
      {#each liveStreams as stream (stream.id)}
        <LiveCard {stream} />
      {/each}
    </div>
  </section>
{/if}

{#if showShorts && data.shorts.length > 0}
  <section class="mb-8">
    <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
      <svg class="text-accent-text h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
        <path d="M13 2 4.5 13.5h5L8 22l10.5-11.5h-5z" />
      </svg>
      {activeFeed === 'abos' ? t('feed.shortsFromSubs') : t('nav.shorts')}
    </h2>
    <!-- Neu geladene Reihe = neue Reihe, vorne beginnend. Ohne {#key} rastet der
         Browser (Scroll-Snap) nach dem Neuladen wieder auf die Karte ein, an der
         die Reihe vorher stand — steckt sie noch irgendwo in der neuen Reihe,
         springt die Reihe dorthin, und links steht derselbe Short wie zuvor. -->
    {#key data.shorts}
      <div class="contents" data-tv-autofocus>
        <HorizontalScroller fit>
          {#each data.shorts as short (short.id)}
            <div>
              <ShortCard video={short} fluid />
            </div>
          {/each}
        </HorizontalScroller>
      </div>
    {/key}
  </section>
{/if}

{#if (showRows || activeFeed === 'abos') && data.remoteVideos.length > 0}
  <section class="mb-8">
    <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
      <svg
        class="text-accent-text h-5 w-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
      </svg>
      {activeFeed === 'abos' ? t('feed.subsFromFediverse') : t('feed.fromFediverse')}
    </h2>
    <!-- Föderierte Shorts getrennt als Hochformat-Reihe (wie lokale Shorts) -->
    {#if remoteShorts.length > 0}
      <div class="mb-6">
        <HorizontalScroller fit>
          {#each remoteShorts as video (video.id)}
            <div>
              <RemoteShortCard {video} fluid />
            </div>
          {/each}
        </HorizontalScroller>
      </div>
    {/if}
    {#if remoteLongs.length > 0}
      <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {#each remoteLongs as video (video.id)}
          <RemoteVideoCard {video} />
        {/each}
      </div>
    {/if}
  </section>
{/if}

{#if videos.length === 0 && !(activeFeed === 'abos' && data.remoteVideos.length > 0)}
  {#if activeFeed === 'weiterschauen'}
    <div class="py-24 text-center">
      <p class="mb-2 text-lg font-semibold">{t('feed.noUnfinished')}</p>
      <p class="text-sm text-zinc-400">
        {t('feed.noUnfinishedHint')}
      </p>
    </div>
  {:else if activeFeed === 'abos'}
    <div class="py-24 text-center">
      <p class="mb-2 text-lg font-semibold">{t('feed.noSubVideos')}</p>
      <a href="/abos" class="text-accent-text text-sm hover:underline"
        >{t('feed.subscribeChannels')}</a
      >
    </div>
  {:else if activeCategory}
    <div class="py-24 text-center">
      <p class="mb-2 text-lg font-semibold">{t('feed.noCategoryVideos')}</p>
      <a href="/?feed=neu" class="text-accent-text text-sm hover:underline"
        >{t('feed.showAllVideos')}</a
      >
    </div>
  {:else}
    <div class="py-24 text-center">
      <p class="mb-2 text-lg font-semibold">{t('feed.noVideosYet')}</p>
      <p class="mb-6 text-sm text-zinc-400">
        {t('feed.noVideosHint')}
      </p>
      <a
        href="/upload"
        class="bg-accent hover:bg-accent-hover inline-flex items-center gap-2 rounded-full px-5 py-2 text-sm font-medium text-white transition-colors"
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M12 5v14M5 12h14" />
        </svg>
        {t('feed.uploadVideo')}
      </a>
    </div>
  {/if}
{:else}
  <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
    <svg
      class="text-accent-text h-5 w-5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
      <path d="M10 9.2v5.6l5-2.8z" fill="currentColor" stroke="none" />
    </svg>
    {feedHeading}
  </h2>
  <div
    class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
    data-tv-autofocus
  >
    {#each videos as video (video.id)}
      <VideoCard {video} />
    {/each}
    {#if loadingMore}
      {#each Array(4) as _, i (i)}
        <div>
          <div class="bg-surface-3 shimmer aspect-video rounded-xl"></div>
          <div class="mt-3 flex gap-3">
            <div class="bg-surface-3 shimmer h-9 w-9 shrink-0 rounded-full"></div>
            <div class="w-full space-y-2">
              <div class="bg-surface-3 shimmer h-3.5 w-4/5 rounded"></div>
              <div class="bg-surface-3 shimmer h-3 w-1/2 rounded"></div>
            </div>
          </div>
        </div>
      {/each}
    {/if}
  </div>
  {#if nextCursor !== null}
    <div bind:this={sentinel} class="h-1"></div>
  {/if}
{/if}
