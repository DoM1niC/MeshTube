<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { untrack } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import type { PublicLiveStream } from '@meshtube/shared';
  import LivePlayer from '#lib/components/LivePlayer.svelte';
  import LiveChat from '#lib/components/LiveChat.svelte';
  import SubscribeButton from '#lib/components/SubscribeButton.svelte';
  import { descriptionText } from '#lib/emoji.ts';
  import { formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { shareLink } from '#lib/share.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { metaDescription, previewImage } from '#lib/meta.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import { afterNavigate } from '$app/navigation';
  import { cast, castLoad, castShowing, setCastPageItem } from '#lib/cast/sender.svelte.ts';
  import CastButton from '#lib/components/CastButton.svelte';
  import CastRemote from '#lib/components/CastRemote.svelte';

  let { data } = $props();

  // Anzeige-Metadaten (Titel, Kanal, Beschreibung) — ändern sich nur bei Navigation.
  let stream = $derived<PublicLiveStream>(data.stream);

  // Player-relevante Werte GETRENNT als primitives $state: der 5-s-Poll aktualisiert
  // sie nur bei ECHTEM Wertwechsel, sonst würde der Player unnötig neu verbinden
  // (und die LIVE-Badge flackern).
  // Anfangswerte (Server-Rendering); bei Kanalwechsel setzt der Effekt unten neu
  const initial = untrack(() => data.stream);
  let liveStatus = $state(initial.status);
  let viewers = $state(initial.viewers);
  let whepUrl = $state(initial.whepUrl);
  let hlsUrl = $state(initial.hlsUrl);
  let moqUrl = $state(initial.moqUrl ?? null);
  let startedAt = $state(initial.startedAt);
  // Streamer kurz weg, Server wartet auf Wiederverbindung (Gnadenfrist)
  let reconnecting = $state(initial.reconnecting ?? false);
  let playbackToken = $state(initial.playbackToken ?? null);
  let locked = $state(initial.locked);
  let lockReason = $state(initial.lockReason ?? null);
  const isLive = $derived(liveStatus === 'live');

  // ── Auf dem Fernseher abspielen ──────────────────────────────────────
  // Verbunden ⇒ Fernbedienung statt Player (der Chat bleibt). Geschützte
  // Streams bleiben hier: Das Passwort müsste sonst am Fernseher eingetippt
  // werden — der Schloss-Schirm am Handy ist der bessere Ort dafür.
  const castRef = $derived({ kind: 'live' as const, id: data.stream.channel.handle });
  const casting = $derived(cast.session !== null && !locked);
  afterNavigate((nav) => {
    if (nav.type !== 'link' && nav.type !== 'goto') return;
    if (!cast.session || locked || !isLive || castShowing(castRef)) return;
    castLoad(castRef);
  });
  $effect(() => {
    if (locked || !isLive) return;
    return setCastPageItem(castRef);
  });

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
    if ((next.moqUrl ?? null) !== moqUrl) moqUrl = next.moqUrl ?? null;
    if (next.startedAt !== startedAt) startedAt = next.startedAt;
    if ((next.reconnecting ?? false) !== reconnecting) reconnecting = next.reconnecting ?? false;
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
    moqUrl = data.stream.moqUrl ?? null;
    startedAt = data.stream.startedAt;
    reconnecting = data.stream.reconnecting ?? false;
    playbackToken = data.stream.playbackToken ?? null;
    locked = data.stream.locked;
    lockReason = data.stream.lockReason ?? null;
    // untrack: tryStoredTicket liest `locked`. Ohne das hinge der Effekt daran —
    // das eingelöste Ticket (locked → false) ließe ihn neu laufen, er setzte
    // wieder den gesperrten Serverstand und löste das Ticket erneut ein: nach
    // dem Neuladen eines entsperrten Streams eine Schleife aus Sperren/Entsperren.
    untrack(() => void tryStoredTicket());
  });

  // Status/Zuschauer alle 5 s aktualisieren — nur geänderte Werte schreiben.
  // Das Ticket wandert mit: es läuft nach Stunden ab und wird so still erneuert.
  $effect(() => {
    const handle = data.stream.channel.handle;
    return pollWhileVisible(async () => {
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
    await shareLink({
      title: stream.title,
      path: `/live/@${stream.channel.handle}`,
      // Einbettungscode nur für offene Streams (siehe PublicLiveStream.embeddable)
      embeddable: stream.embeddable,
    });
  }

  // ── Vollbild mit Chat (YouTube-Verhalten) ────────────────────────────
  // Ins Vollbild geht die ganze BÜHNE (Player + Chat), nicht nur der Player —
  // sonst läge der Chat außerhalb des Vollbild-Elements und wäre unsichtbar.
  // Der Chat wird beim Umschalten nur versteckt, nie ausgehängt: ein Re-Mount
  // würde den WebSocket kappen und die History neu laden.
  // Jeder Vollbild-Einstieg beginnt OHNE Chat — wer ihn will, klickt den
  // Chat-Schalter in der Steuerleiste (bewusst keine gemerkte Präferenz).
  let stageEl = $state<HTMLDivElement>();
  let playerFullscreen = $state(false);
  let chatVisible = $state(false);

  function onChatToggle(next: boolean) {
    chatVisible = next;
  }
  // Im Fenstermodus hat der Chat seine eigene Spalte — die Wahl gilt nur
  // fürs Vollbild.
  const chatShown = $derived(!playerFullscreen || chatVisible);

  // ── Link-Vorschau (Open Graph / Twitter Card) ────────────────────────
  // Bewusst aus `data.stream` und nicht aus dem 5-s-Poll-State: Ein Crawler
  // holt die Seite genau einmal und sieht ausschließlich den SSR-Stand.
  const shareUrl = $derived(`${data.origin}/live/@${data.stream.channel.handle}`);
  const ogDescription = $derived(
    metaDescription(
      data.stream.description,
      data.stream.status === 'live'
        ? t('meta.liveNow', { channel: data.stream.channel.name })
        : t('meta.liveOffline', { channel: data.stream.channel.name }),
    ),
  );
  // Das Standbild liefert der Server nur, solange wirklich gesendet wird (und
  // der Betrachter zusehen darf) — sonst bleibt der Kanal-Avatar.
  const ogImage = $derived(
    previewImage(data.origin, data.stream.thumbnailUrl, data.stream.channel.avatarUrl),
  );
  // Einbettbarer Player für Rich-Previews (X/Slack „player"-Card, og:video) —
  // nur solange gesendet wird: Für einen Offline-Kanal wäre eine Player-Karte
  // mit „Gerade offline" darin schlechter als die normale Bildkarte.
  const embedUrl = $derived(`${data.origin}/embed/live/@${data.stream.channel.handle}`);
  const playerCard = $derived(data.stream.embeddable && data.stream.status === 'live');
</script>

<svelte:head>
  <title>{stream.title} — {t('nav.live')} — {instanceName()}</title>
  <meta name="description" content={ogDescription} />
  <!-- video.other statt website: Mastodon, Discord & Co. rahmen den Stream
       damit als Medien-Karte statt als nackten Textlink -->
  <meta property="og:type" content="video.other" />
  <meta
    property="og:title"
    content={`${data.stream.status === 'live' ? '🔴 ' : ''}${stream.title}`}
  />
  <meta property="og:description" content={ogDescription} />
  <meta property="og:site_name" content={instanceName()} />
  <meta property="og:url" content={shareUrl} />
  <meta property="og:image" content={ogImage.url} />
  <!-- Bewusst OHNE og:image:width/height: das Standbild erbt das
       Seitenverhältnis der Quelle (ffmpeg skaliert auf 640:-2) — feste Maße
       wären bei einem Hochkant-Stream schlicht gelogen. -->
  {#if playerCard}
    <meta property="og:video" content={embedUrl} />
    <meta property="og:video:url" content={embedUrl} />
    <meta property="og:video:secure_url" content={embedUrl} />
    <meta property="og:video:type" content="text/html" />
    <meta property="og:video:width" content="1280" />
    <meta property="og:video:height" content="720" />
    <meta name="twitter:card" content="player" />
    <meta name="twitter:player" content={embedUrl} />
    <meta name="twitter:player:width" content="1280" />
    <meta name="twitter:player:height" content="720" />
  {:else}
    <meta name="twitter:card" content={ogImage.card} />
  {/if}
  <meta name="twitter:title" content={stream.title} />
  <meta name="twitter:description" content={ogDescription} />
  <meta name="twitter:image" content={ogImage.url} />
  {#if data.stream.embeddable}
    <!-- oEmbed-Discovery: Mastodon, WordPress & Co. holen sich das <iframe>
         über /api/v1/oembed (auch offline — das Embed zieht den Status nach) -->
    <link
      rel="alternate"
      type="application/json+oembed"
      href={`${data.origin}/api/v1/oembed?format=json&url=${encodeURIComponent(shareUrl)}`}
      title={data.stream.title}
    />
  {/if}
</svelte:head>

<!-- Vollbild-Bühne: quer liegt der Chat NEBEN dem Player, hochkant DARUNTER.
     Die Sicherheitsabstände sind hier PFLICHT: Im Web-Vollbild zeichnet
     Android die Statusleiste weiterhin über den Inhalt — ohne Polsterung schnitte sie oben ins Bild. Der Bühnenhintergrund
     ist schwarz, die Polsterung wird damit zum unauffälligen Platzhalter.
     Eine 360-px-Spalte neben einem Hochkant-Video lässt vom Player nichts
     übrig — deshalb dort gestapelt (Player oben in 16:9, Chat füllt den Rest).
     Rein über portrait:/landscape:-Varianten, damit kein JS die Ausrichtung
     nachhalten muss. -->
<div
  bind:this={stageEl}
  class={playerFullscreen
    ? 'flex h-full w-full flex-col bg-black portrait:pt-[var(--mt-safe-top)] portrait:pb-[var(--mt-safe-bottom)] landscape:flex-row landscape:pl-[var(--mt-safe-left)]'
    : 'mx-auto grid max-w-[1900px] gap-6 lg:grid-cols-[1fr_360px]'}
>
  <!-- Player + Metadaten -->
  <div
    class="min-w-0 {playerFullscreen ? 'w-full shrink-0 landscape:h-full landscape:flex-1' : ''}"
  >
    <div
      class={playerFullscreen ? 'mx-auto w-full portrait:aspect-video landscape:h-full' : 'mx-auto'}
      style={playerFullscreen
        ? ''
        : `max-width: min(100%, calc((100dvh - ${tv.active ? '9rem' : '12rem'}) * 16 / 9));`}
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
              href={loginHref()}
              class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white"
            >
              {t('chat.signInToChat')}
            </a>
          {/if}
        </div>
      {:else if casting}
        <CastRemote
          item={{
            kind: 'live',
            id: stream.channel.handle,
            title: stream.title || stream.channel.name,
            thumbnailUrl: stream.channel.avatarUrl,
            channelName: stream.channel.name,
            channelHandle: stream.channel.handle,
            durationSeconds: null,
            isShort: false,
          }}
          poster={resolveUrl(data.stream.thumbnailUrl ?? stream.channel.avatarUrl)}
          onPlayHere={() => {}}
        />
      {:else}
        <LivePlayer
          castItem={castRef}
          {whepUrl}
          {hlsUrl}
          {moqUrl}
          {playbackToken}
          poster={data.stream.thumbnailUrl}
          live={isLive}
          {reconnecting}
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
          onFullscreenChange={(fullscreen) => {
            playerFullscreen = fullscreen;
            // Jeder Einstieg startet ohne Chat — der Nutzer holt ihn selbst dazu
            if (fullscreen) chatVisible = false;
          }}
        />
      {/if}
    </div>

    <!-- Metadaten: im Vollbild ausgeblendet, aber im DOM (kein Re-Mount) -->
    <div class={playerFullscreen ? 'hidden' : ''}>
      <!-- Kopfzeile im Twitch-Layout: großer Avatar links (mit LIVE-Marke),
           daneben Kanalname + Mit-Streamer, darunter der Titel; Zuschauer,
           Laufzeit und Teilen stehen RECHTS auf Höhe des Titels. -->
      <div class="mt-4 flex items-start gap-3 sm:gap-4">
        <!-- `items-start` ist hier PFLICHT: ohne das streckt Flexbox die
             Avatar-Spalte auf die volle Höhe des Blocks daneben, und die
             absolut positionierte LIVE-Marke hinge nicht am Bild, sondern ganz
             unten neben den Kategorie-Chips. -->
        <div class="relative shrink-0">
          <a href="/channel/@{stream.channel.handle}">
            {#if stream.channel.avatarUrl}
              <img
                src={resolveUrl(stream.channel.avatarUrl)}
                alt=""
                class="h-14 w-14 rounded-full object-cover {isLive ? 'ring-2 ring-red-500' : ''}"
              />
            {:else}
              <span
                class="from-accent flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-xl font-bold text-white {isLive
                  ? 'ring-2 ring-red-500'
                  : ''}"
              >
                {stream.channel.name.slice(0, 1).toUpperCase()}
              </span>
            {/if}
          </a>
          {#if isLive}
            <span
              class="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded bg-red-600 px-1.5 text-[10px] font-bold tracking-wide text-white uppercase"
            >
              {t('nav.live')}
            </span>
          {/if}
        </div>

        <div class="min-w-0 flex-1">
          <!-- Zeile 1: Kanal (+ Mit-Streamer) | rechts: Abonnieren -->
          <div class="flex flex-wrap items-center gap-x-2 gap-y-2">
            <a href="/channel/@{stream.channel.handle}" class="text-lg font-bold hover:underline">
              {stream.channel.name}
            </a>
            {#if stream.collaborators.length > 0}
              <span class="text-sm text-zinc-400">{t('live.withChannels')}</span>
              {#each stream.collaborators as collab (collab.id)}
                <a
                  href="/channel/@{collab.handle}"
                  class="flex items-center gap-1.5 text-sm font-semibold hover:underline"
                >
                  {#if collab.avatarUrl}
                    <img
                      src={resolveUrl(collab.avatarUrl)}
                      alt=""
                      class="h-5 w-5 rounded-full object-cover"
                    />
                  {:else}
                    <span
                      class="from-accent flex h-5 w-5 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-[9px] font-bold text-white"
                    >
                      {collab.name.slice(0, 1).toUpperCase()}
                    </span>
                  {/if}
                  {collab.name}
                </a>
              {/each}
            {/if}
            <div class="ml-auto shrink-0">
              <SubscribeButton channelId={stream.channel.id} loggedIn={data.user !== null} small />
            </div>
          </div>

          <!-- Zeile 2: Titel | rechts: Zuschauer, Laufzeit, Teilen -->
          <div class="mt-1 flex items-start gap-3">
            <h1 class="min-w-0 flex-1 text-base font-medium">{stream.title}</h1>
            <div class="flex shrink-0 items-center gap-3 text-sm">
              {#if isLive}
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
                  <span class="tabular-nums">{formatViews(viewers)}</span>
                </span>
                {#if uptime}
                  <span class="tabular-nums text-zinc-400" title={t('live.uptime')}>{uptime}</span>
                {/if}
              {/if}
              {#if !locked && !casting}
                <CastButton
                  place="live"
                  item={castRef}
                  class="hover:bg-surface-3 rounded-full p-1.5 text-zinc-400 hover:text-zinc-100"
                  iconClass="h-4 w-4"
                />
              {/if}
              <button
                onclick={share}
                class="hover:bg-surface-3 rounded-full p-1.5 text-zinc-400 hover:text-zinc-100"
                aria-label={t('live.share')}
                title={t('live.share')}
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
              </button>
            </div>
          </div>

          <!-- Zeile 3: Kategorie + Tags -->
          {#if stream.category || stream.tags.length > 0}
            <div class="mt-2 flex flex-wrap items-center gap-2">
              {#if stream.category}
                <span
                  class="bg-accent/15 text-accent-text rounded-full px-3 py-1 text-xs font-medium"
                >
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
        </div>
      </div>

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
      ? `border-line min-h-0 ${chatShown ? 'flex-1 border-t landscape:w-[min(360px,38vw)] landscape:flex-none landscape:border-t-0 landscape:border-l' : 'hidden'} landscape:h-full landscape:shrink-0`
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
        ticket={playbackToken}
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
