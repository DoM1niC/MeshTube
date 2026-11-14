<script lang="ts">
  import { notifySubscriptionsChanged } from '#lib/subscriptionSignal.svelte.ts';
  import { loginHref } from '#lib/loginLink.ts';
  import { untrack } from 'svelte';
  import { descriptionText } from '#lib/emoji.ts';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { goto } from '$app/navigation';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import RemoteVideoCard from '#lib/components/RemoteVideoCard.svelte';
  import RemoteShortCard from '#lib/components/RemoteShortCard.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { openLightbox, toast } from '#lib/ui.svelte.ts';
  import type { RemoteChannel, RemoteVideo } from '#lib/subscriptions.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // isFollowing wird lokal umgeschaltet → $state statt $derived; per $effect an
  // die geladenen Daten koppeln, damit Navigation zwischen Kanälen frisch startet.
  let channel = $state<RemoteChannel>(untrack(() => data.channel));
  let tab = $state<'videos' | 'shorts' | 'about'>('videos');
  // Banner kann fehlschlagen (Remote-Origin down / Hotlink-Block) → Gradient-Fallback
  let bannerFailed = $state(false);

  async function copyHandle() {
    // Remote-Handle ist bereits name@domain → direkt kopierbar (aus PeerTube/
    // Mastodon suchbar).
    try {
      await navigator.clipboard.writeText(channel.handle);
      toast(t('channel.handleCopied'), 'success');
    } catch {
      toast(t('share.copyManually'), 'info');
    }
  }

  // Videos-Tab (erste Seite vom Loader), Shorts-Tab wird beim ersten Klick geladen.
  // Anfangswerte fürs Server-Rendering; der Effekt unten setzt sie bei Kanalwechsel neu
  let videos = $state<RemoteVideo[]>(untrack(() => [...data.videos.items]));
  let videosCursor = $state<number | null>(untrack(() => data.videos.nextCursor));
  let shorts = $state<RemoteVideo[]>([]);
  let shortsCursor = $state<number | null>(null);
  let shortsLoaded = $state(false);
  let shortsLoading = $state(false);
  let loadingMore = $state(false);
  let subBusy = $state(false);

  $effect(() => {
    // Bei Kanalwechsel (gleiche Route, andere id) alles zurücksetzen
    void data.channel.id;
    channel = data.channel;
    bannerFailed = false;
    videos = [...data.videos.items];
    videosCursor = data.videos.nextCursor;
    shorts = [];
    shortsCursor = null;
    shortsLoaded = false;
    tab = 'videos';
  });

  async function fetchVideos(type: 'video' | 'short', cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder
    const params = new URLSearchParams({ type });
    if (cursor) params.set('cursor', String(cursor));
    const res = await apiFetch(
      `/api/v1/subscriptions/remote-channels/${channel.id}/videos?${params.toString()}`,
    ).catch(() => null);
    if (!res?.ok) return null;
    return (await res.json()) as { items: RemoteVideo[]; nextCursor: number | null };
  }

  async function selectShorts() {
    tab = 'shorts';
    // Re-Entry-Schutz gegen Doppel-Fetch bei schnellem Nachklicken
    if (shortsLoaded || shortsLoading) return;
    shortsLoading = true;
    try {
      const page = await fetchVideos('short', null);
      if (page) {
        shorts = page.items;
        shortsCursor = page.nextCursor;
        // erst bei Erfolg als geladen markieren → ein Fehler erlaubt Retry beim nächsten Tab-Klick
        shortsLoaded = true;
      }
    } finally {
      shortsLoading = false;
    }
  }

  async function loadMore() {
    if (loadingMore) return;
    // Reiter festhalten: Wer während des Ladens wechselt, bekäme die Seite
    // sonst an die Liste des ANDEREN Reiters gehängt.
    const kind = tab === 'videos' ? 'videos' : 'shorts';
    const cursor = kind === 'videos' ? videosCursor : shortsCursor;
    if (cursor === null) return;
    loadingMore = true;
    try {
      const page = await fetchVideos(kind === 'videos' ? 'video' : 'short', cursor);
      if (page) {
        if (kind === 'videos') {
          videos = [...videos, ...page.items];
          videosCursor = page.nextCursor;
        } else {
          shorts = [...shorts, ...page.items];
          shortsCursor = page.nextCursor;
        }
      }
    } finally {
      loadingMore = false;
    }
  }

  async function toggleSub() {
    if (subBusy) return;
    subBusy = true;
    try {
      if (channel.isFollowing) {
        const res = await apiFetch(`/api/v1/subscriptions/remote/${channel.id}`, {
          method: 'DELETE',
        });
        if (res.ok) {
          channel = { ...channel, isFollowing: false };
          notifySubscriptionsChanged();
        } else toast(t('feed.unsubscribeFailed'), 'error');
      } else {
        // handle akzeptiert auch die http-Actor-URL direkt (kein WebFinger nötig)
        const res = await apiFetch('/api/v1/subscriptions/remote', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ handle: channel.uri }),
        });
        if (res.status === 401) {
          await goto(loginHref());
        } else if (res.ok) {
          channel = { ...channel, isFollowing: true };
          notifySubscriptionsChanged();
        } else {
          toast(t('feed.remoteSubscribeFailed'), 'error');
        }
      }
    } catch {
      toast(t('feed.remoteSubscribeFailed'), 'error');
    } finally {
      subBusy = false;
    }
  }

  const canLoadMore = $derived(
    tab === 'videos' ? videosCursor !== null : tab === 'shorts' ? shortsCursor !== null : false,
  );

  function tabClass(name: 'videos' | 'shorts' | 'about') {
    return `px-4 py-2 text-sm font-medium ${
      tab === name
        ? 'border-accent text-accent-text border-b-2'
        : 'text-zinc-400 hover:text-zinc-200'
    }`;
  }
</script>

<svelte:head><title>{channel.name} — {instanceName()}</title></svelte:head>

<div class="mx-auto max-w-[1600px] px-4 py-6">
  <!-- Banner (vom Origin-Kanal übernommen) -->
  <div
    class="bg-surface-3 -mx-4 -mt-6 mb-4 h-32 overflow-hidden sm:mx-0 sm:mt-0 sm:mb-6 sm:h-48 sm:rounded-2xl"
  >
    {#if channel.bannerUrl && !bannerFailed}
      <button
        type="button"
        onclick={() =>
          openLightbox(channel.bannerUrl!, t('channel.bannerAlt', { name: channel.name }))}
        class="h-full w-full cursor-zoom-in"
      >
        <img
          src={resolveUrl(channel.bannerUrl)}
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

  <!-- Kanal-Kopf -->
  <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
    <LiveAvatar
      avatarUrl={channel.avatarUrl}
      name={channel.name}
      pill={false}
      size="h-20 w-20 sm:h-24 sm:w-24 shrink-0"
      initialClass="text-2xl"
    />
    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-2">
        <h1 class="truncate text-2xl font-bold">{channel.name}</h1>
        <span class="border-line shrink-0 rounded-full border px-2 py-0.5 text-xs text-zinc-400">
          {t('remoteChannel.federated')}
        </span>
      </div>
      <p class="truncate text-sm text-zinc-400">
        <button
          type="button"
          onclick={copyHandle}
          class="hover:text-accent-text inline-flex max-w-full items-center gap-1 align-middle transition-colors"
          title={t('channel.copyHandle')}
          aria-label={t('channel.copyHandle')}
        >
          <span class="truncate">@{channel.handle}</span>
          <svg
            class="h-3.5 w-3.5 shrink-0 opacity-70"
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
      </p>
      <p class="mt-1 text-sm text-zinc-500">
        {channel.videoCount === 1
          ? t('channel.videoCountOne')
          : t('channel.videoCountMany', { count: channel.videoCount })}
      </p>
    </div>
    <div class="flex shrink-0 flex-wrap items-center gap-2">
      <button
        onclick={() => void toggleSub()}
        disabled={subBusy}
        class="{channel.isFollowing
          ? 'border-line hover:bg-surface-3 border'
          : 'bg-accent hover:opacity-90 text-black'} rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60"
      >
        {channel.isFollowing ? t('feed.unsubscribe') : t('feed.subscribe')}
      </button>
      <a
        href={channel.uri}
        target="_blank"
        rel="noopener noreferrer"
        class="border-line hover:bg-surface-3 rounded-full border px-4 py-2 text-sm font-medium"
      >
        {t('remoteChannel.viewOnOrigin', { domain: channel.domain })}
      </a>
    </div>
  </div>

  <!-- Tabs -->
  <div class="border-line mt-6 mb-4 flex gap-1 border-b">
    <button onclick={() => (tab = 'videos')} class={tabClass('videos')}>
      {t('channel.tabVideos')}
    </button>
    <button onclick={() => void selectShorts()} class={tabClass('shorts')}>
      {t('channel.tabShorts')}
    </button>
    <button onclick={() => (tab = 'about')} class={tabClass('about')}>
      {t('channel.tabAbout')}
    </button>
  </div>

  <!-- Inhalt -->
  {#if tab === 'videos'}
    {#if videos.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">{t('channel.noVideos')}</p>
    {:else}
      <div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {#each videos as v (v.id)}
          <RemoteVideoCard video={v} />
        {/each}
      </div>
    {/if}
  {:else if tab === 'shorts'}
    {#if shortsLoading}
      <p class="py-12 text-center text-sm text-zinc-500">{t('common.loading')}</p>
    {:else if shorts.length === 0}
      <p class="py-12 text-center text-sm text-zinc-500">{t('channel.noShorts')}</p>
    {:else}
      <div
        class="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
      >
        {#each shorts as v (v.id)}
          <RemoteShortCard video={v} />
        {/each}
      </div>
    {/if}
  {:else if tab === 'about'}
    <div class="max-w-2xl space-y-2 py-2 text-sm">
      <h2 class="text-base font-semibold">{t('channel.aboutDescription')}</h2>
      {#if channel.description}
        <p class="text-zinc-300" use:descriptionText={{ text: channel.description }}></p>
      {:else}
        <p class="text-zinc-500">{t('channel.noDescription')}</p>
      {/if}
    </div>
  {/if}

  {#if canLoadMore}
    <div class="mt-8 text-center">
      <button
        onclick={() => void loadMore()}
        disabled={loadingMore}
        class="border-line hover:bg-surface-3 rounded-full border px-6 py-2 text-sm font-medium disabled:opacity-60"
      >
        {loadingMore ? t('common.loading') : t('remoteChannel.loadMore')}
      </button>
    </div>
  {/if}
</div>
