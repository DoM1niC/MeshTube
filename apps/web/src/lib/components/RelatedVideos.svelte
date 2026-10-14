<script lang="ts" generics="Chip extends { key: string; label: string }">
  // „Weitere Videos" — rechte Spalte der Watch- UND der Remote-Seite: Filter-
  // Chips, Shorts als Reihe, Videos als Liste. Beide Seiten zeigen damit
  // dasselbe; Laden und Filtern bleibt bei der Seite (andere Endpunkte).
  // Einträge können lokal oder föderiert sein (gemischt): föderierte verlinken
  // auf /remote/:id, lokale auf /watch/:id; Shorts laufen im Swipe-Feed.
  import { fade } from 'svelte/transition';
  import { formatDuration, formatRelativeTime, formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import ChipRow from '#lib/components/ChipRow.svelte';
  import HorizontalScroller from '#lib/components/HorizontalScroller.svelte';
  import ShortCard from '#lib/components/ShortCard.svelte';
  import type { PublicVideo } from '@meshtube/shared';
  import { thumbUrl } from '#lib/thumbs.ts';

  let {
    filters,
    active,
    onSelect,
    items,
    theater = false,
  }: {
    filters: Chip[];
    /** Schlüssel des gewählten Chips */
    active: string;
    onSelect: (chip: Chip) => void;
    items: PublicVideo[];
    /** Kinomodus: Liste als Raster über die volle Breite */
    theater?: boolean;
  } = $props();

  const videos = $derived(items.filter((v) => !v.isShort));
  const shorts = $derived(items.filter((v) => v.isShort));
</script>

<!-- Filter für verwandte Videos (YouTube-Stil) -->
<ChipRow class="mb-4">
  {#each filters as chip (chip.key)}
    <button
      type="button"
      onclick={() => onSelect(chip)}
      aria-pressed={active === chip.key}
      class="shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors {active ===
      chip.key
        ? 'bg-zinc-100 text-zinc-900'
        : 'bg-surface-3 hover:bg-line text-zinc-300'}"
    >
      {chip.label}
    </button>
  {/each}
</ChipRow>

{#if shorts.length > 0}
  <!-- Verwandte Shorts als horizontale Reihe -->
  <section class="mb-6">
    <h2 class="mb-3 flex items-center gap-1.5 text-base font-bold">
      <svg class="text-accent-text h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
        <path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z" />
      </svg>
      {t('nav.shorts')}
    </h2>
    <HorizontalScroller fit>
      {#each shorts as video (video.id)}
        <div>
          <ShortCard {video} fluid />
        </div>
      {/each}
    </HorizontalScroller>
  </section>
{/if}

<h2 class="mb-3 text-base font-bold">{t('watch.moreVideos')}</h2>
{#if videos.length === 0}
  <p class="text-sm text-zinc-500">{t('watch.noMoreVideos')}</p>
{:else}
  {#key theater}
    <div
      in:fade={{ duration: 200 }}
      class={theater ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3'}
    >
      {#each videos as video (video.id)}
        <a href="/{video.remote ? 'remote' : 'watch'}/{video.id}" class="group flex gap-3">
          <div class="bg-surface-3 relative aspect-video w-40 shrink-0 overflow-hidden rounded-lg">
            {#if video.thumbnailUrl}
              <img
                src={thumbUrl(video.thumbnailUrl)}
                alt={video.title}
                loading="lazy"
                decoding="async"
                onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
                class="h-full w-full object-cover transition-transform group-hover:scale-105"
              />
            {:else}
              <div
                class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
              >
                <svg class="h-6 w-6 text-zinc-600" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5.5v13l11-6.5z" />
                </svg>
              </div>
            {/if}
            {#if video.durationSeconds !== null}
              <span
                class="absolute right-1 bottom-1 rounded bg-black/80 px-1 py-0.5 text-[10px] font-medium text-white"
              >
                {formatDuration(video.durationSeconds)}
              </span>
            {/if}
          </div>
          <div class="min-w-0">
            <h3 class="line-clamp-2 text-sm leading-snug font-semibold">{video.title}</h3>
            <p class="mt-0.5 text-xs text-zinc-400">{video.channel.name}</p>
            <p class="text-xs text-zinc-500">
              {video.views === 0
                ? t('watch.noViews')
                : t('watch.viewsCount', { views: formatViews(video.views) })}
              · {formatRelativeTime(video.publishedAt ?? video.createdAt)}
            </p>
          </div>
        </a>
      {/each}
    </div>
  {/key}
{/if}
