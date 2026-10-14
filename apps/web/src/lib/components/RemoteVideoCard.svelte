<script lang="ts">
  import SensitiveOverlay from '#lib/components/SensitiveOverlay.svelte';
  import { resolveUrl } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import CardMenuButton from '#lib/components/CardMenuButton.svelte';
  import { formatDuration, formatRelativeTime } from '#lib/format.ts';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { openRemoteCardMenu, toggleRemoteCardMenu } from '#lib/ui.svelte.ts';
  import { remoteChannelHandle, remoteVideoDomain, type RemoteVideo } from '#lib/subscriptions.ts';
  import { withPlayContext, type PlayContext } from '#lib/playContext.ts';

  let {
    video,
    context = null,
  }: {
    video: RemoteVideo;
    /** Karte steht in einer Liste (Suche, Später ansehen) → Wiedergabe der Liste.
     *  Föderierte Shorts leitet /remote samt Kontext in den Swipe-Feed weiter. */
    context?: PlayContext | null;
  } = $props();

  const domain = $derived(remoteVideoDomain(video));

  // Remote-Thumbnails (fremde Instanz) sind die fehleranfälligsten Bilder —
  // bei Ladefehler auf den Play-Icon-Platzhalter zurückfallen statt Broken-Image.
  let thumbFailed = $state(false);
  $effect(() => {
    void video.thumbnailUrl;
    thumbFailed = false;
  });
</script>

<a
  href={withPlayContext(`/remote/${video.id}`, context)}
  class="group mt-card mt-card-cv block"
  data-menu-toggle="context"
  use:pressMenu={{ onOpen: (e) => toggleRemoteCardMenu(video, e.x, e.y, e.variant) }}
>
  <div
    class="mt-card-media bg-surface-3 relative aspect-video overflow-hidden rounded-xl transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-xl motion-reduce:transition-none"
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
        <svg class="h-10 w-10 text-zinc-600" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </div>
    {/if}
    <span
      class="absolute top-1.5 left-1.5 flex max-w-[calc(100%-0.75rem)] items-center gap-1 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-medium text-white"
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
      <span class="truncate">{t('card.federated')} · {domain}</span>
    </span>
    {#if video.isShort}
      <span
        class="bg-accent absolute top-1.5 right-1.5 flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
      >
        <svg class="h-3 w-3" viewBox="0 0 24 24" fill="currentColor">
          <path d="M13 2 4.5 13.5h5L8 22l10.5-11.5h-5z" />
        </svg>
        {t('card.shortBadge')}
      </span>
    {/if}
    {#if video.durationSeconds !== null}
      <span
        class="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 text-xs font-medium text-white"
      >
        {formatDuration(video.durationSeconds)}
      </span>
    {/if}
    <SensitiveOverlay type={video.sensitive ? 'other' : null} />
    {#if !video.isShort}
      <!-- Short-Badge belegt bei Shorts oben rechts → dort nur per Rechtsklick/Long-Press -->
      <CardMenuButton id={video.id} onOpen={(x, y, v) => openRemoteCardMenu(video, x, y, v)} />
    {/if}
  </div>
  <div class="mt-3 flex gap-3">
    <LiveAvatar avatarUrl={video.channel.avatarUrl} name={video.channel.name} pill={false} />
    <div class="min-w-0">
      <h3
        class="line-clamp-2 text-sm leading-snug font-semibold transition-colors group-hover:text-zinc-50"
      >
        {video.title}
      </h3>
      <p class="mt-0.5 truncate text-xs text-zinc-400">
        {video.channel.name} · {remoteChannelHandle(video)}
      </p>
      <p class="text-xs text-zinc-500">{formatRelativeTime(video.publishedAt)}</p>
    </div>
  </div>
</a>
