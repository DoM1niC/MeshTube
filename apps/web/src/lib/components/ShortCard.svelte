<script lang="ts">
  import { resolveUrl } from '$lib/api';
  import type { PublicVideo } from '@meshtube/shared';
  import { formatViews } from '$lib/format';

  let {
    video,
    fluid = false,
  }: {
    video: PublicVideo;
    /** Füllt die Slot-Breite des Elternelements (HorizontalScroller-fit) statt fester Breite */
    fluid?: boolean;
  } = $props();
</script>

<a href="/shorts?start={video.id}" class="group block shrink-0 {fluid ? 'w-full' : 'w-40 sm:w-44'}">
  <div
    class="bg-surface-3 relative aspect-[9/16] overflow-hidden rounded-xl transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-xl motion-reduce:transition-none"
  >
    {#if video.thumbnailUrl}
      <img
        src={resolveUrl(video.thumbnailUrl)}
        alt={video.title}
        loading="lazy"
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
  </div>
  <h3
    class="mt-2 line-clamp-2 text-sm leading-snug font-semibold transition-colors group-hover:text-zinc-50"
  >
    {video.title}
  </h3>
  <p class="text-xs text-zinc-500">
    {video.views === 0 ? 'Keine Aufrufe' : `${formatViews(video.views)} Aufrufe`}
  </p>
</a>
