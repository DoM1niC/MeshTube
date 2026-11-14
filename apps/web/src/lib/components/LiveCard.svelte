<script lang="ts">
  import { resolveUrl } from '#lib/api.ts';
  import type { PublicLiveStream } from '@meshtube/shared';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import { formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';

  let { stream }: { stream: PublicLiveStream } = $props();

  // Stream-Standbild kann fehlen (erste ~20 s) → auf Avatar zurückfallen.
  // onerror am <img> reicht nicht: bei SSR schlägt das Bild vor der Hydration
  // fehl und das Event feuert nie wieder. Deshalb wie im LivePlayer vorab
  // prüfen (opt-in) und periodisch nachfassen, bis das Standbild existiert.
  let thumbSrc = $state<string | null>(null);
  // `$derived`: Die Live-Übersicht ersetzt `stream` bei jedem Poll — ohne das
  // prüfte jede Karte ihr Standbild im selben Takt neu (und ein laufender
  // 8-s-Wiederholversuch begann jedes Mal von vorn).
  const thumbnailUrl = $derived(stream.thumbnailUrl);
  $effect(() => {
    const url = thumbnailUrl ? resolveUrl(thumbnailUrl) : null;
    if (!url) {
      thumbSrc = null;
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const probe = (src: string) => {
      const img = new Image();
      img.onload = () => {
        if (!cancelled && img.naturalWidth > 0) thumbSrc = src;
      };
      img.onerror = () => {
        if (!cancelled)
          timer = setTimeout(
            () => probe(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`),
            8_000,
          );
      };
      img.src = src;
    };
    probe(url);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  });
</script>

<a href="/live/@{stream.channel.handle}" class="group mt-card block">
  <div
    class="mt-card-media relative flex aspect-video items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-surface-3 to-surface-2"
  >
    {#if thumbSrc}
      <img src={thumbSrc} alt="" class="h-full w-full object-cover" />
    {:else if stream.channel.avatarUrl}
      <img
        src={resolveUrl(stream.channel.avatarUrl)}
        alt=""
        class="h-20 w-20 rounded-full object-cover opacity-90 ring-2 ring-white/10"
      />
    {:else}
      <span
        class="from-accent flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-2xl font-bold text-white"
      >
        {stream.channel.name.slice(0, 1).toUpperCase()}
      </span>
    {/if}
    <span
      class="absolute top-2 left-2 flex items-center gap-1.5 rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-bold tracking-wide text-white uppercase"
    >
      <span class="live-pulse h-1.5 w-1.5 rounded-full bg-white"></span>
      {t('nav.live')}
    </span>
    <span
      class="absolute right-2 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums"
    >
      {t('live.viewersCount', { count: formatViews(stream.viewers) })}
    </span>
    {#if stream.locked}
      <!-- Passwortgeschützte Streams bleiben auffindbar, aber sichtbar verschlossen -->
      <span
        class="absolute top-2 right-2 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white"
        title={t('live.locked')}
      >
        <svg class="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="4" y="10" width="16" height="10" rx="2" />
          <path stroke-linecap="round" d="M8 10V7a4 4 0 0 1 8 0v3" />
        </svg>
      </span>
    {/if}
  </div>
  <div class="mt-3 flex gap-3">
    <LiveAvatar
      avatarUrl={stream.channel.avatarUrl}
      name={stream.channel.name}
      live={true}
      size="h-9 w-9"
      initialClass="text-sm"
    />
    <div class="min-w-0">
      <p class="line-clamp-2 font-medium group-hover:underline">{stream.title}</p>
      <p class="mt-0.5 truncate text-sm text-zinc-400">{stream.channel.name}</p>
      {#if stream.category}
        <p class="text-accent-text mt-0.5 truncate text-xs">{stream.category}</p>
      {/if}
    </div>
  </div>
</a>
