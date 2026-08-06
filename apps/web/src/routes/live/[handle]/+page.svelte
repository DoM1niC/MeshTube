<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import type { PublicLiveStream } from '@meshtube/shared';
  import LivePlayer from '$lib/components/LivePlayer.svelte';
  import LiveChat from '$lib/components/LiveChat.svelte';
  import SubscribeButton from '$lib/components/SubscribeButton.svelte';
  import { formatRelativeTime } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import { shareLink } from '$lib/share';
  import { instanceName } from '$lib/instance.svelte';

  let { data } = $props();

  // Anzeige-Metadaten (Titel, Kanal, Beschreibung) — ändern sich nur bei Navigation.
  let stream = $derived<PublicLiveStream>(data.stream);

  // Player-relevante Werte GETRENNT als primitives $state: der 5-s-Poll aktualisiert
  // sie nur bei ECHTEM Wertwechsel, sonst würde der Player unnötig neu verbinden
  // (und die LIVE-Badge flackern).
  let liveStatus = $state(data.stream.status);
  let viewers = $state(data.stream.viewers);
  let whepUrl = $state(data.stream.whepUrl);
  let hlsUrl = $state(data.stream.hlsUrl);
  let startedAt = $state(data.stream.startedAt);
  const isLive = $derived(liveStatus === 'live');

  // Bei Kanalwechsel (Navigation) die Quelle zurücksetzen
  $effect(() => {
    liveStatus = data.stream.status;
    viewers = data.stream.viewers;
    whepUrl = data.stream.whepUrl;
    hlsUrl = data.stream.hlsUrl;
    startedAt = data.stream.startedAt;
  });

  // Status/Zuschauer alle 5 s aktualisieren — nur geänderte Werte schreiben
  $effect(() => {
    const handle = data.stream.channel.handle;
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch(`/api/v1/live/${handle}`);
        if (!res.ok) return;
        const next = (await res.json()) as PublicLiveStream;
        if (next.status !== liveStatus) liveStatus = next.status;
        if (next.viewers !== viewers) viewers = next.viewers;
        if (next.whepUrl !== whepUrl) whepUrl = next.whepUrl;
        if (next.hlsUrl !== hlsUrl) hlsUrl = next.hlsUrl;
        if (next.startedAt !== startedAt) startedAt = next.startedAt;
      } catch {
        /* Instanz kurz nicht erreichbar */
      }
    }, 5000);
    return () => clearInterval(timer);
  });

  async function share() {
    await shareLink({ title: stream.title, path: `/live/@${stream.channel.handle}` });
  }

  // ── Vollbild mit Chat (YouTube-Verhalten) ────────────────────────────
  // Ins Vollbild geht die ganze BÜHNE (Player + Chat), nicht nur der Player —
  // sonst läge der Chat außerhalb des Vollbild-Elements und wäre unsichtbar.
  // Der Chat wird beim Umschalten nur versteckt, nie ausgehängt: ein Re-Mount
  // würde den WebSocket kappen und die History neu laden.
  const CHAT_PREF_KEY = 'mt_live_chat_fullscreen';
  function loadChatPref(): boolean {
    try {
      return localStorage.getItem(CHAT_PREF_KEY) !== '0';
    } catch {
      return true; // SSR oder localStorage gesperrt
    }
  }

  let stageEl = $state<HTMLDivElement>();
  let playerFullscreen = $state(false);
  let chatVisible = $state(loadChatPref());

  function onChatToggle(next: boolean) {
    chatVisible = next;
    try {
      localStorage.setItem(CHAT_PREF_KEY, next ? '1' : '0');
    } catch {
      /* localStorage nicht verfügbar */
    }
  }
  // Im Fenstermodus hat der Chat seine eigene Spalte — die Präferenz gilt nur
  // fürs Vollbild.
  const chatShown = $derived(!playerFullscreen || chatVisible);
</script>

<svelte:head>
  <title>{stream.title} — {t('nav.live')} — {instanceName()}</title>
</svelte:head>

<div
  bind:this={stageEl}
  class={playerFullscreen
    ? 'flex h-full w-full bg-black'
    : 'mx-auto grid max-w-[1900px] gap-6 lg:grid-cols-[1fr_360px]'}
>
  <!-- Player + Metadaten -->
  <div class="min-w-0 {playerFullscreen ? 'h-full flex-1' : ''}">
    <div
      class="mx-auto {playerFullscreen ? 'h-full' : ''}"
      style={playerFullscreen ? '' : 'max-width: min(100%, calc((100dvh - 12rem) * 16 / 9));'}
    >
      <LivePlayer
        {whepUrl}
        {hlsUrl}
        poster={data.stream.thumbnailUrl}
        live={isLive}
        {viewers}
        {startedAt}
        channelAvatarUrl={stream.channel.avatarUrl}
        channelName={stream.channel.name}
        fullscreenTarget={stageEl ?? null}
        chatAvailable
        {chatVisible}
        onToggleChat={onChatToggle}
        onFullscreenChange={(fullscreen) => (playerFullscreen = fullscreen)}
      />
    </div>

    <!-- Metadaten: im Vollbild ausgeblendet, aber im DOM (kein Re-Mount) -->
    <div class={playerFullscreen ? 'hidden' : ''}>
      <h1 class="mt-4 text-xl font-bold">{stream.title}</h1>

      <div class="mt-3 flex flex-wrap items-center gap-3">
        <a href="/channel/@{stream.channel.handle}" class="flex items-center gap-3">
          {#if stream.channel.avatarUrl}
            <img
              src={resolveUrl(stream.channel.avatarUrl)}
              alt=""
              class="h-11 w-11 rounded-full object-cover"
            />
          {:else}
            <span
              class="from-accent flex h-11 w-11 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 font-bold text-white"
            >
              {stream.channel.name.slice(0, 1).toUpperCase()}
            </span>
          {/if}
          <span class="font-semibold">{stream.channel.name}</span>
        </a>
        <SubscribeButton channelId={stream.channel.id} loggedIn={data.user !== null} small />
        <button
          onclick={share}
          class="border-line hover:bg-surface-3 ml-auto flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-medium"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"
            />
          </svg>
          {t('live.share')}
        </button>
      </div>

      {#if isLive && stream.startedAt}
        <p class="mt-2 text-sm text-zinc-400">
          {t('live.liveSince', { time: formatRelativeTime(stream.startedAt) })}
        </p>
      {/if}

      {#if stream.category || stream.tags.length > 0}
        <div class="mt-3 flex flex-wrap items-center gap-2">
          {#if stream.category}
            <span class="bg-accent/15 text-accent rounded-full px-3 py-1 text-xs font-medium">
              {stream.category}
            </span>
          {/if}
          {#each stream.tags as tag (tag)}
            <a
              href="/tag/{tag}"
              class="bg-surface-3 hover:bg-line rounded-full px-3 py-1 text-xs text-zinc-300"
            >
              #{tag}
            </a>
          {/each}
        </div>
      {/if}

      {#if stream.description}
        <div
          class="border-line bg-surface-2/50 mt-4 rounded-xl border p-4 text-sm whitespace-pre-wrap"
        >
          {stream.description}
        </div>
      {/if}
    </div>
  </div>

  <!-- Live-Chat (Phase 11) — im Vollbild als Seitenleiste neben dem Player.
       Ausblenden heißt display:none, NIE aushängen: sonst reißt der WebSocket. -->
  <aside
    class={playerFullscreen
      ? `border-line h-full shrink-0 border-l ${chatShown ? 'w-[min(360px,38vw)]' : 'hidden'}`
      : 'lg:sticky lg:top-[calc(3.5rem+var(--mt-safe-top)+1rem)] lg:h-[calc(100dvh-9rem)]'}
  >
    <LiveChat
      streamId={stream.id}
      loggedIn={data.user !== null}
      visible={chatShown}
      class={playerFullscreen
        ? 'bg-surface h-full'
        : 'border-line bg-surface-2/40 h-[60vh] rounded-2xl border lg:h-full'}
    />
  </aside>
</div>
