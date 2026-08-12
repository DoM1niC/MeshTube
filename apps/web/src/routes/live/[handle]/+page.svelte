<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import type { PublicLiveStream } from '@meshtube/shared';
  import LivePlayer from '$lib/components/LivePlayer.svelte';
  import LiveChat from '$lib/components/LiveChat.svelte';
  import SubscribeButton from '$lib/components/SubscribeButton.svelte';
  import { descriptionText } from '$lib/emoji';
  import { formatRelativeTime, formatViews } from '$lib/format';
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
  let playbackToken = $state(data.stream.playbackToken ?? null);
  let locked = $state(data.stream.locked);
  let lockReason = $state(data.stream.lockReason ?? null);
  const isLive = $derived(liveStatus === 'live');

  // ── Passwortgeschützte Streams ──────────────────────────────────────
  // Ein einmal erworbenes Ticket überlebt das Neuladen der Seite (sessionStorage
  // statt localStorage: es soll das Schließen des Tabs NICHT überdauern).
  const ticketKey = $derived(`mt_live_ticket_${data.stream.channel.handle}`);
  let password = $state('');
  let unlocking = $state(false);
  let unlockError = $state('');

  function storedTicket(): string | null {
    try {
      return sessionStorage.getItem(ticketKey);
    } catch {
      return null;
    }
  }

  async function tryStoredTicket() {
    const ticket = storedTicket();
    if (!ticket || !locked) return;
    try {
      const res = await apiFetch(
        `/api/v1/live/${data.stream.channel.handle}?ticket=${encodeURIComponent(ticket)}`,
      );
      if (!res.ok) return;
      applyStream((await res.json()) as PublicLiveStream);
    } catch {
      /* Instanz kurz nicht erreichbar */
    }
  }

  async function unlock(event: SubmitEvent) {
    event.preventDefault();
    if (!password.trim() || unlocking) return;
    unlocking = true;
    unlockError = '';
    try {
      const res = await apiFetch(`/api/v1/live/${data.stream.channel.handle}/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        unlockError = t('live.unlockFailed');
        return;
      }
      const next = (await res.json()) as PublicLiveStream;
      applyStream(next);
      password = '';
      try {
        if (next.playbackToken) sessionStorage.setItem(ticketKey, next.playbackToken);
      } catch {
        /* sessionStorage gesperrt — dann eben nur für diese Ansicht */
      }
    } catch {
      unlockError = t('live.unlockFailed');
    } finally {
      unlocking = false;
    }
  }

  function applyStream(next: PublicLiveStream) {
    if (next.status !== liveStatus) liveStatus = next.status;
    if (next.viewers !== viewers) viewers = next.viewers;
    if (next.whepUrl !== whepUrl) whepUrl = next.whepUrl;
    if (next.hlsUrl !== hlsUrl) hlsUrl = next.hlsUrl;
    if (next.startedAt !== startedAt) startedAt = next.startedAt;
    if ((next.playbackToken ?? null) !== playbackToken) playbackToken = next.playbackToken ?? null;
    if (next.locked !== locked) locked = next.locked;
    lockReason = next.lockReason ?? null;
  }

  // Bei Kanalwechsel (Navigation) die Quelle zurücksetzen
  $effect(() => {
    liveStatus = data.stream.status;
    viewers = data.stream.viewers;
    whepUrl = data.stream.whepUrl;
    hlsUrl = data.stream.hlsUrl;
    startedAt = data.stream.startedAt;
    playbackToken = data.stream.playbackToken ?? null;
    locked = data.stream.locked;
    lockReason = data.stream.lockReason ?? null;
    void tryStoredTicket();
  });

  // Status/Zuschauer alle 5 s aktualisieren — nur geänderte Werte schreiben.
  // Das Ticket wandert mit: es läuft nach Stunden ab und wird so still erneuert.
  $effect(() => {
    const handle = data.stream.channel.handle;
    const timer = setInterval(async () => {
      try {
        const ticket = playbackToken ?? storedTicket();
        const query = ticket ? `?ticket=${encodeURIComponent(ticket)}` : '';
        const res = await apiFetch(`/api/v1/live/${handle}${query}`);
        if (!res.ok) return;
        applyStream((await res.json()) as PublicLiveStream);
      } catch {
        /* Instanz kurz nicht erreichbar */
      }
    }, 5000);
    return () => clearInterval(timer);
  });

  // ── Chat im eigenen Fenster ─────────────────────────────────────────
  let chatPoppedOut = $state(false);

  // Laufzeit unter dem Player (der Player hat seinen eigenen Ticker fürs
  // Overlay — hier braucht es einen, weil die Zeile auch außerhalb steht).
  let nowTs = $state(Date.now());
  $effect(() => {
    if (!isLive || startedAt === null) return;
    const timer = setInterval(() => (nowTs = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  const uptime = $derived.by(() => {
    if (!isLive || startedAt === null) return null;
    const s = Math.max(0, Math.floor((nowTs - startedAt) / 1000));
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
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
      {#if locked}
        <!-- Schloss-Schirm statt Player. Bewusst KEINE Wiedergabe-URL im
             Hintergrund: die Wiedergabe läuft direkt gegen MediaMTX, eine URL
             im DOM wäre bereits der halbe Zugang. -->
        <div
          class="border-line bg-surface-2/60 flex aspect-video w-full flex-col items-center justify-center gap-4 rounded-xl border px-6 text-center"
        >
          <svg
            class="h-12 w-12 text-zinc-500"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
          >
            <rect x="4" y="10" width="16" height="10" rx="2" />
            <path stroke-linecap="round" d="M8 10V7a4 4 0 0 1 8 0v3" />
          </svg>
          <div>
            <p class="font-semibold">{t('live.locked')}</p>
            <p class="mt-1 text-sm text-zinc-400">
              {#if lockReason === 'password'}{t('live.lockedPassword')}
              {:else if lockReason === 'registered'}{t('live.lockedRegistered')}
              {:else}{t('live.lockedCircle')}{/if}
            </p>
          </div>

          {#if lockReason === 'password'}
            <form onsubmit={unlock} class="flex w-full max-w-sm flex-col gap-2 sm:flex-row">
              <input
                type="password"
                bind:value={password}
                placeholder={t('live.passwordLabel')}
                autocomplete="off"
                class="border-line bg-surface focus:border-accent min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
              />
              <button
                type="submit"
                disabled={!password.trim() || unlocking}
                class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
              >
                {t('live.unlock')}
              </button>
            </form>
            {#if unlockError}
              <p class="text-sm text-red-400">{unlockError}</p>
            {/if}
          {:else if lockReason === 'registered' && data.user === null}
            <a
              href="/login"
              class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white"
            >
              {t('chat.signInToChat')}
            </a>
          {/if}
        </div>
      {:else}
        <LivePlayer
          {whepUrl}
          {hlsUrl}
          {playbackToken}
          poster={data.stream.thumbnailUrl}
          live={isLive}
          {viewers}
          {startedAt}
          channelAvatarUrl={stream.channel.avatarUrl}
          channelName={stream.channel.name}
          channelHandle={stream.channel.handle}
          streamTitle={stream.title}
          category={stream.category}
          fullscreenTarget={stageEl ?? null}
          chatAvailable
          {chatVisible}
          onToggleChat={onChatToggle}
          onFullscreenChange={(fullscreen) => (playerFullscreen = fullscreen)}
        />
      {/if}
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

      <!-- Zuschauer + Laufzeit unter dem Player (wie bei Twitch): im Overlay
           verschwinden sie mit den Controls, hier stehen sie dauerhaft. -->
      {#if isLive}
        <div class="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <span class="flex items-center gap-1.5 font-medium text-red-400">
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
                d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7"
              />
              <circle cx="12" cy="12" r="3" />
            </svg>
            <span class="tabular-nums"
              >{t('live.viewersCount', { count: formatViews(viewers) })}</span
            >
          </span>
          {#if uptime}
            <span class="flex items-center gap-1.5 text-zinc-400" title={t('live.uptime')}>
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <circle cx="12" cy="12" r="9" />
                <path stroke-linecap="round" d="M12 7v5l3 2" />
              </svg>
              <span class="tabular-nums">{uptime}</span>
            </span>
          {/if}
          {#if startedAt}
            <span class="text-zinc-500">
              {t('live.liveSince', { time: formatRelativeTime(startedAt) })}
            </span>
          {/if}
        </div>
      {/if}

      <!-- Mit-Streamer: „Gemeinsam mit @a, @b" -->
      {#if stream.collaborators.length > 0}
        <div class="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span class="text-zinc-400">{t('live.withChannels')}</span>
          {#each stream.collaborators as collab (collab.id)}
            <a
              href="/channel/@{collab.handle}"
              class="border-line hover:bg-surface-3 flex items-center gap-1.5 rounded-full border py-0.5 pr-3 pl-1"
            >
              {#if collab.avatarUrl}
                <img
                  src={resolveUrl(collab.avatarUrl)}
                  alt=""
                  class="h-6 w-6 rounded-full object-cover"
                />
              {:else}
                <span
                  class="from-accent flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-[10px] font-bold text-white"
                >
                  {collab.name.slice(0, 1).toUpperCase()}
                </span>
              {/if}
              <span class="font-medium">{collab.name}</span>
            </a>
          {/each}
        </div>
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
          class="border-line bg-surface-2/50 mt-4 rounded-xl border p-4 text-sm"
          use:descriptionText={{ text: stream.description }}
        ></div>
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
    {#if chatPoppedOut}
      <!-- Der Chat läuft in einem eigenen Fenster (YouTube-Verhalten): hier
           bleibt der Platzhalter mit dem Weg zurück. -->
      <div
        class="border-line bg-surface-2/40 flex h-[60vh] flex-col items-center justify-center gap-3 rounded-2xl border px-6 text-center lg:h-full"
      >
        <svg
          class="h-10 w-10 text-zinc-600"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M7 17 17 7M9 7h8v8" />
        </svg>
        <p class="text-sm text-zinc-400">{t('live.chatPopoutOpen')}</p>
        <button
          onclick={() => (chatPoppedOut = false)}
          class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm font-medium"
        >
          {t('live.chatPopoutRestore')}
        </button>
      </div>
    {:else}
      <LiveChat
        streamId={stream.id}
        loggedIn={data.user !== null}
        visible={chatShown}
        channelHandle={stream.channel.handle}
        onPopout={() => (chatPoppedOut = true)}
        class={playerFullscreen
          ? 'bg-surface h-full'
          : 'border-line bg-surface-2/40 h-[60vh] rounded-2xl border lg:h-full'}
      />
    {/if}
  </aside>
</div>
