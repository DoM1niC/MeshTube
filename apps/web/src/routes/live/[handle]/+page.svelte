<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import type { PublicLiveStream } from '@meshtube/shared';
  import LivePlayer from '$lib/components/LivePlayer.svelte';
  import LiveChat from '$lib/components/LiveChat.svelte';
  import SubscribeButton from '$lib/components/SubscribeButton.svelte';
  import { formatRelativeTime } from '$lib/format';
  import { toast } from '$lib/ui.svelte';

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
    const url = `${location.origin}/live/@${stream.channel.handle}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: stream.title, url });
        return;
      } catch {
        /* abgebrochen */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('Link kopiert.', 'success');
    } catch {
      toast('Teilen fehlgeschlagen.', 'error');
    }
  }
</script>

<svelte:head>
  <title>{stream.title} — Live — MeshTube</title>
</svelte:head>

<div class="mx-auto grid max-w-[1900px] gap-6 lg:grid-cols-[1fr_360px]">
  <!-- Player + Metadaten -->
  <div class="min-w-0">
    <div class="mx-auto" style="max-width: min(100%, calc((100dvh - 12rem) * 16 / 9));">
      <LivePlayer
        {whepUrl}
        {hlsUrl}
        poster={data.stream.thumbnailUrl}
        live={isLive}
        {viewers}
        {startedAt}
      />
    </div>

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
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13"
          />
        </svg>
        Teilen
      </button>
    </div>

    {#if isLive && stream.startedAt}
      <p class="mt-2 text-sm text-zinc-400">Live seit {formatRelativeTime(stream.startedAt)}</p>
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

  <!-- Live-Chat (Phase 11) -->
  <aside class="lg:h-[calc(100dvh-9rem)] lg:sticky lg:top-[calc(3.5rem+var(--mt-safe-top)+1rem)]">
    <LiveChat streamId={stream.id} loggedIn={data.user !== null} />
  </aside>
</div>
