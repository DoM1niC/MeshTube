<script lang="ts">
  import SensitiveOverlay from '#lib/components/SensitiveOverlay.svelte';
  import { resolveUrl } from '#lib/api.ts';
  import type { PublicVideo } from '@meshtube/shared';
  import { formatViews } from '#lib/format.ts';
  import HoverVideoPreview from '#lib/components/HoverVideoPreview.svelte';
  import CardMenuButton from '#lib/components/CardMenuButton.svelte';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { openCardMenu, toggleCardMenu } from '#lib/ui.svelte.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import { withPlayContext, type PlayContext } from '#lib/playContext.ts';
  import { thumbSrcset } from '#lib/thumbs.ts';

  let {
    video,
    fluid = false,
    menu = true,
    channelScope = false,
    channelSort = 'newest',
    context = null,
  }: {
    video: PublicVideo;
    /** Füllt die Slot-Breite des Elternelements (HorizontalScroller-fit) statt fester Breite */
    fluid?: boolean;
    /** Eingebautes Kontextmenü (3-Punkte + Langdruck). Aus, wenn der Aufrufer ein
     *  eigenes Menü über die Karte legt (z. B. Verlauf) → sonst öffnen sich zwei Sheets. */
    menu?: boolean;
    /** Karte steht auf einer Kanalseite: Der Swipe-Feed spielt dann ALLE Shorts
     *  DIESES Kanals durch, bevor er normal weiterempfiehlt. */
    channelScope?: boolean;
    /** Sortierung der Kanalseite — der Kanal-Lauf übernimmt sie 1:1. */
    channelSort?: 'newest' | 'popular' | 'oldest';
    /** Karte steht in einer Liste (Playlist, Tag, Suche): Der Swipe-Feed spielt
     *  erst ALLE Shorts dieser Liste (#lib/playContext). */
    context?: PlayContext | null;
  } = $props();

  const href = $derived(
    context
      ? withPlayContext(`/shorts/${video.id}`, context)
      : channelScope
        ? `/shorts/${video.id}?channel=${encodeURIComponent(video.channel.handle)}` +
          (channelSort === 'newest' ? '' : `&sort=${channelSort}`)
        : `/shorts/${video.id}`,
  );

  let hovering = $state(false);
  // Wiedergabeposition/-länge des Hover-Previews → mitlaufender Zeitstrahl
  let previewTime = $state(0);
  let previewDuration = $state(0);
  const progress = $derived(previewDuration > 0 ? Math.min(1, previewTime / previewDuration) : 0);
  // Thumbnail-Ladefehler (v. a. iOS-Safari) → auf den Play-Platzhalter zurückfallen
  let thumbFailed = $state(false);
</script>

<a
  {href}
  {...swipeFeedLink(href)}
  class="group mt-card block shrink-0 {fluid ? 'w-full' : 'w-40 sm:w-44'}"
  onmouseenter={() => (hovering = true)}
  onmouseleave={() => (hovering = false)}
  onfocus={() => (hovering = tv.active)}
  onblur={() => (hovering = false)}
  data-menu-toggle="context"
  use:pressMenu={{
    onOpen: (e) => {
      if (menu) toggleCardMenu(video, e.x, e.y, e.variant);
    },
  }}
>
  <div
    class="mt-card-media bg-surface-3 relative aspect-[9/16] overflow-hidden rounded-xl transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-xl motion-reduce:transition-none"
  >
    {#if video.thumbnailUrl && !thumbFailed}
      <img
        src={resolveUrl(video.thumbnailUrl)}
        srcset={thumbSrcset(video.thumbnailUrl)}
        sizes={fluid ? '(min-width: 640px) 230px, 45vw' : '176px'}
        alt={video.title}
        loading="lazy"
        decoding="async"
        onerror={() => (thumbFailed = true)}
        class="h-full w-full object-cover transition-transform group-hover:scale-105"
      />
    {:else}
      <div
        class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
      >
        <svg class="h-8 w-8 text-zinc-600" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </div>
    {/if}
    {#if video.hlsUrl}
      <HoverVideoPreview
        src={resolveUrl(video.hlsUrl)}
        active={hovering}
        bind:currentTime={previewTime}
        bind:duration={previewDuration}
      />
    {/if}
    {#if previewTime > 0 && previewDuration > 0}
      <div class="absolute inset-x-2 bottom-2 h-1 overflow-hidden rounded-full bg-white/25">
        <div class="bg-accent h-full rounded-full" style="width: {progress * 100}%"></div>
      </div>
    {/if}
    <SensitiveOverlay type={video.sensitiveType} />
    {#if menu}
      <CardMenuButton id={video.id} onOpen={(x, y, v) => openCardMenu(video, x, y, v)} />
    {/if}
  </div>
  <h3
    class="mt-2 line-clamp-2 text-sm leading-snug font-semibold transition-colors group-hover:text-zinc-50"
  >
    {video.title}
  </h3>
  <p class="text-xs text-zinc-500">
    {video.views === 0
      ? t('card.noViews')
      : t('card.viewsCount', { views: formatViews(video.views) })}
  </p>
</a>
