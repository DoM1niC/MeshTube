<script lang="ts">
  import { resolveUrl } from '$lib/api';
  import type { PublicVideo } from '@meshtube/shared';
  import {
    formatDuration,
    formatExactDateTime,
    formatRelativeTime,
    formatViews,
  } from '$lib/format';
  import { tooltip } from '$lib/tooltip';

  let { video }: { video: PublicVideo } = $props();

  // Hover-Preview: bei mouseenter das animierte Preview zeigen, bei Fehler dauerhaft Thumbnail
  let hovering = $state(false);
  let previewFailed = $state(false);

  const showPreview = $derived(hovering && !previewFailed && video.previewUrl !== null);
</script>

<a
  href="/watch/{video.id}"
  class="group block"
  onmouseenter={() => (hovering = true)}
  onmouseleave={() => (hovering = false)}
>
  <div
    class="bg-surface-3 relative aspect-video overflow-hidden rounded-xl transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-xl motion-reduce:transition-none"
  >
    {#if video.thumbnailUrl}
      <img
        src={resolveUrl(showPreview ? video.previewUrl : video.thumbnailUrl)}
        alt={video.title}
        loading="lazy"
        onerror={() => {
          if (showPreview) previewFailed = true;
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
    {#if video.durationSeconds !== null}
      <span
        class="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 text-xs font-medium text-white"
      >
        {formatDuration(video.durationSeconds)}
      </span>
    {/if}
  </div>
  <div class="mt-3 flex gap-3">
    <div class="h-9 w-9 shrink-0 overflow-hidden rounded-full">
      {#if video.channel.avatarUrl}
        <img
          src={resolveUrl(video.channel.avatarUrl)}
          alt={video.channel.name}
          class="h-full w-full object-cover"
        />
      {:else}
        <div
          class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
        >
          {video.channel.name.slice(0, 1).toUpperCase()}
        </div>
      {/if}
    </div>
    <div class="min-w-0">
      <h3
        class="line-clamp-2 text-sm leading-snug font-semibold transition-colors group-hover:text-zinc-50"
      >
        {video.title}
      </h3>
      <p class="mt-0.5 text-xs text-zinc-400">{video.channel.name}</p>
      <p class="text-xs text-zinc-500">
        {video.views === 0 ? 'Keine Aufrufe' : `${formatViews(video.views)} Aufrufe`}
        ·
        <span use:tooltip={formatExactDateTime(video.publishedAt ?? video.createdAt)}>
          {formatRelativeTime(video.publishedAt ?? video.createdAt)}
        </span>
      </p>
    </div>
  </div>
</a>
