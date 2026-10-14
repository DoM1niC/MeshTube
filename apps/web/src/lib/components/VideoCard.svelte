<script lang="ts">
  import SensitiveOverlay from '#lib/components/SensitiveOverlay.svelte';
  import { resolveUrl } from '#lib/api.ts';
  import type { PublicVideo } from '@meshtube/shared';
  import {
    formatDuration,
    formatExactDateTime,
    formatRelativeTime,
    formatViews,
  } from '#lib/format.ts';
  import HoverVideoPreview from '#lib/components/HoverVideoPreview.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import CardMenuButton from '#lib/components/CardMenuButton.svelte';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { openCardMenu, toggleCardMenu } from '#lib/ui.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import { withPlayContext, type PlayContext } from '#lib/playContext.ts';
  import { thumbSrcset } from '#lib/thumbs.ts';

  let {
    video,
    context = null,
  }: {
    video: PublicVideo;
    /** Karte steht in einer Liste (Tag, Suche, Später ansehen): Die Watch-Seite
     *  spielt dann die Liste der Reihe nach ab (#lib/playContext). */
    context?: PlayContext | null;
  } = $props();

  // Hover-Preview: bei mouseenter das animierte Preview zeigen, bei Fehler dauerhaft Thumbnail
  let hovering = $state(false);
  let previewFailed = $state(false);
  // Thumbnail-Ladefehler (v. a. iOS-Safari) → auf den Play-Platzhalter zurückfallen
  let thumbFailed = $state(false);
  // Wiedergabeposition des Hover-Videos → Badge zählt die Restzeit runter (YouTube-Stil)
  let previewTime = $state(0);

  const showPreview = $derived(hovering && !previewFailed && video.previewUrl !== null);
  const badgeSeconds = $derived(
    previewTime > 0 && video.durationSeconds !== null
      ? Math.max(0, Math.round(video.durationSeconds - previewTime))
      : video.durationSeconds,
  );

  // „Weiterschauen": bisher geschauter Anteil (roter Balken unten am Thumbnail)
  const watchedPct = $derived(
    video.watchedSeconds != null && video.durationSeconds
      ? Math.min(100, Math.max(3, (video.watchedSeconds / video.durationSeconds) * 100))
      : null,
  );
</script>

<a
  href={withPlayContext(`/watch/${video.id}`, context)}
  class="group mt-card mt-card-cv block"
  onmouseenter={() => (hovering = true)}
  onmouseleave={() => (hovering = false)}
  onfocus={() => (hovering = tv.active)}
  onblur={() => (hovering = false)}
  data-menu-toggle="context"
  use:pressMenu={{ onOpen: (e) => toggleCardMenu(video, e.x, e.y, e.variant) }}
>
  <div
    class="mt-card-media bg-surface-3 relative aspect-video overflow-hidden rounded-xl transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-xl motion-reduce:transition-none"
  >
    {#if video.thumbnailUrl && !thumbFailed}
      <img
        src={resolveUrl(showPreview ? video.previewUrl : video.thumbnailUrl)}
        srcset={showPreview ? undefined : thumbSrcset(video.thumbnailUrl)}
        sizes="(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw"
        alt={video.title}
        loading="lazy"
        decoding="async"
        onerror={() => {
          if (showPreview) previewFailed = true;
          else thumbFailed = true;
        }}
        class="h-full w-full object-cover transition-transform group-hover:scale-105"
      />
    {:else}
      <div
        class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
      >
        <svg class="h-10 w-10 text-zinc-600" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </div>
    {/if}
    {#if video.hlsUrl}
      <HoverVideoPreview
        src={resolveUrl(video.hlsUrl)}
        active={hovering}
        bind:currentTime={previewTime}
      />
    {/if}
    {#if badgeSeconds !== null}
      <span
        class="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums"
      >
        {formatDuration(badgeSeconds)}
      </span>
    {/if}
    {#if watchedPct !== null}
      <div class="absolute inset-x-0 bottom-0 h-1 bg-black/40">
        <div class="h-full bg-red-600" style="width: {watchedPct}%"></div>
      </div>
    {/if}
    <SensitiveOverlay type={video.sensitiveType} />
    <CardMenuButton id={video.id} onOpen={(x, y, v) => openCardMenu(video, x, y, v)} />
  </div>
  <div class="mt-3 flex gap-3">
    <LiveAvatar
      avatarUrl={video.channel.avatarUrl}
      name={video.channel.name}
      live={video.channel.live}
    />
    <div class="min-w-0">
      <h3
        class="line-clamp-2 text-sm leading-snug font-semibold transition-colors group-hover:text-zinc-50"
      >
        {video.title}
      </h3>
      <p class="mt-0.5 text-xs text-zinc-400">{video.channel.name}</p>
      <p class="text-xs text-zinc-500">
        {video.views === 0
          ? t('card.noViews')
          : t('card.viewsCount', { views: formatViews(video.views) })}
        ·
        <span use:tooltip={formatExactDateTime(video.publishedAt ?? video.createdAt)}>
          {formatRelativeTime(video.publishedAt ?? video.createdAt)}
        </span>
      </p>
    </div>
  </div>
</a>
