<script lang="ts">
  // Hochformat-Karte für föderierte Shorts (Optik wie ShortCard, mit
  // Föderiert-Badge) — öffnet die Remote-Wiedergabe (/remote/[id]).
  import { resolveUrl } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import SensitiveOverlay from '#lib/components/SensitiveOverlay.svelte';
  import CardMenuButton from '#lib/components/CardMenuButton.svelte';
  import { formatViews } from '#lib/format.ts';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { openRemoteCardMenu, toggleRemoteCardMenu } from '#lib/ui.svelte.ts';
  import { remoteVideoDomain, type RemoteVideo } from '#lib/subscriptions.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';

  let {
    video,
    fluid = false,
  }: {
    video: RemoteVideo;
    /** Füllt die Slot-Breite des Elternelements (HorizontalScroller-fit) statt fester Breite */
    fluid?: boolean;
  } = $props();

  const domain = $derived(remoteVideoDomain(video));

  // Remote-Thumbnails sind die fehleranfälligsten Bilder — Fallback statt Broken-Image
  let thumbFailed = $state(false);
  $effect(() => {
    void video.thumbnailUrl;
    thumbFailed = false;
  });
</script>

<a
  href="/shorts/{video.id}"
  {...swipeFeedLink(`/shorts/${video.id}`)}
  class="group mt-card block shrink-0 {fluid ? 'w-full' : 'w-40 sm:w-44'}"
  data-menu-toggle="context"
  use:pressMenu={{ onOpen: (e) => toggleRemoteCardMenu(video, e.x, e.y, e.variant) }}
>
  <div
    class="mt-card-media bg-surface-3 relative aspect-[9/16] overflow-hidden rounded-xl transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-xl motion-reduce:transition-none"
  >
    {#if video.thumbnailUrl && !thumbFailed}
      <img
        src={resolveUrl(video.thumbnailUrl)}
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
    <!-- Föderiert-Badge (kompakt: Globus + Domain) -->
    <span
      class="absolute top-1.5 left-1.5 flex max-w-[calc(100%-0.75rem)] items-center gap-1 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-medium text-white"
      title={t('card.federated')}
    >
      <svg
        class="h-3 w-3 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
      </svg>
      <span class="truncate">{domain}</span>
    </span>
    <SensitiveOverlay type={video.sensitive ? 'other' : null} />
    <!-- 3-Punkte: bei Shorts nur „Zur Playlist" (Badge sitzt links oben) -->
    <CardMenuButton id={video.id} onOpen={(x, y, v) => openRemoteCardMenu(video, x, y, v)} />
  </div>
  <h3 class="mt-2 line-clamp-2 text-sm leading-snug font-medium">{video.title}</h3>
  <p class="mt-0.5 text-xs text-zinc-400">
    {video.views === 0
      ? t('card.noViews')
      : t('card.viewsCount', { views: formatViews(video.views) })}
  </p>
</a>
