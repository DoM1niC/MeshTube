<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import type { PublicLiveStream } from '@meshtube/shared';
  import LivePlayer from '#lib/components/LivePlayer.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // Wie auf der Live-Seite: Player-relevante Werte als primitives $state, der
  // Poll schreibt nur bei ECHTEM Wertwechsel — sonst verbände der Player neu.
  // Anfangswerte (Server-Rendering); der Effekt unten setzt sie bei neuen Daten neu
  const initial = untrack(() => data.stream);
  let stream = $state<PublicLiveStream>(initial);
  let liveStatus = $state(initial.status);
  let viewers = $state(initial.viewers);
  let whepUrl = $state(initial.whepUrl);
  let hlsUrl = $state(initial.hlsUrl);
  let moqUrl = $state(initial.moqUrl ?? null);
  let startedAt = $state(initial.startedAt);
  // Streamer kurz weg, Server wartet auf Wiederverbindung (Gnadenfrist)
  let reconnecting = $state(initial.reconnecting ?? false);
  let thumbnailUrl = $state(initial.thumbnailUrl);
  let embeddable = $state(initial.embeddable);
  const isLive = $derived(liveStatus === 'live');

  function applyStream(next: PublicLiveStream) {
    if (next.status !== liveStatus) liveStatus = next.status;
    if (next.viewers !== viewers) viewers = next.viewers;
    if (next.whepUrl !== whepUrl) whepUrl = next.whepUrl;
    if (next.hlsUrl !== hlsUrl) hlsUrl = next.hlsUrl;
    if ((next.moqUrl ?? null) !== moqUrl) moqUrl = next.moqUrl ?? null;
    if (next.startedAt !== startedAt) startedAt = next.startedAt;
    if ((next.reconnecting ?? false) !== reconnecting) reconnecting = next.reconnecting ?? false;
    if (next.thumbnailUrl !== thumbnailUrl) thumbnailUrl = next.thumbnailUrl;
    if (next.embeddable !== embeddable) embeddable = next.embeddable;
    if (next.title !== stream.title || next.category !== stream.category) stream = next;
  }

  $effect(() => {
    stream = data.stream;
    liveStatus = data.stream.status;
    viewers = data.stream.viewers;
    whepUrl = data.stream.whepUrl;
    hlsUrl = data.stream.hlsUrl;
    moqUrl = data.stream.moqUrl ?? null;
    startedAt = data.stream.startedAt;
    reconnecting = data.stream.reconnecting ?? false;
    thumbnailUrl = data.stream.thumbnailUrl;
    embeddable = data.stream.embeddable;
  });

  // Status nachziehen: Ein Embed hängt oft stundenlang auf einer fremden Seite,
  // der Stream beginnt/endet derweil. Live alle 5 s (Zuschauerzahl), offline
  // gemächlicher. In einem unsichtbaren Tab wird gar nicht gefragt — ein Blog
  // mit Embed in zig Hintergrund-Tabs soll die Instanz nicht beschäftigen.
  $effect(() => {
    const handle = data.stream.channel.handle;
    const delay = isLive ? 5_000 : 20_000;
    return pollWhileVisible(async () => {
      try {
        const res = await apiFetch(`/api/v1/live/${handle}`);
        // 404 heißt: Kanal privat geworden, gesperrt oder Livestreaming aus.
        // Dann den Player aushängen (teardown schließt die WHEP-Session) —
        // MediaMTX fragt den Auth-Hook nur beim Verbindungsaufbau, eine
        // laufende Wiedergabe liefe sonst auf der fremden Seite einfach weiter.
        if (res.status === 404) {
          embeddable = false;
          liveStatus = 'offline';
          return;
        }
        if (!res.ok) return;
        applyStream((await res.json()) as PublicLiveStream);
      } catch {
        /* Instanz kurz nicht erreichbar */
      }
    }, delay);
  });
</script>

<svelte:head>
  <title>{stream.title} — {t('nav.live')} — {instanceName()}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<!-- Chromeless: der Layout-Zweig blendet Topbar/Sidebar aus, hier nur der Player -->
<div class="fixed inset-0 bg-black">
  {#if embeddable}
    <LivePlayer
      {whepUrl}
      {hlsUrl}
      {moqUrl}
      poster={thumbnailUrl}
      live={isLive}
      {reconnecting}
      {viewers}
      {startedAt}
      channelAvatarUrl={stream.channel.avatarUrl}
      channelName={stream.channel.name}
      channelHandle={stream.channel.handle}
      streamTitle={stream.title}
      category={stream.category}
      autoplay={data.autoplay}
      embed
    />
  {:else}
    <!-- Geschützte Streams (Passwort, Kreis, nur Angemeldete, nicht-öffentlicher
         Kanal) gehören nicht auf fremde Seiten — auch nicht für Zuschauer, die
         selbst zusehen dürften. Kein Passwortfeld: das eingetippte Passwort
         landete sonst in einem fremden Rahmen. -->
    <div
      class="flex h-full w-full flex-col items-center justify-center gap-3 px-4 text-center text-sm text-zinc-400"
    >
      <p>{t('embed.liveUnavailable')}</p>
      <a
        href="/live/@{stream.channel.handle}"
        target="_blank"
        rel="noopener"
        class="rounded-full bg-white/10 px-4 py-1.5 font-medium text-white hover:bg-white/20"
      >
        {t('embed.watchOn', { instance: instanceName() })}
      </a>
    </div>
  {/if}
</div>
