<script lang="ts">
  // Die Liste, aus der gerade abgespielt wird (Playlist, Tag, Suche) — oben in
  // der rechten Spalte der Watch-/Remote-Seite, schmal unter der Aktionszeile.
  // Wie bei YouTube: Titel, Position, alle Einträge mit dem laufenden markiert;
  // ✕ verlässt die Liste (danach gilt wieder „Weiter" = Kanal/Empfehlungen).
  // Laden und Weiterschalten macht die Seite (#lib/playContext).
  import { formatDuration } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import {
    playContextPageHref,
    playItemHref,
    playListTitle,
    type PlayList,
  } from '#lib/playContext.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let {
    list,
    currentId,
    onLeave,
    onLoadMore,
    loadingMore = false,
    collapsed = false,
  }: {
    list: PlayList;
    currentId: string;
    onLeave: () => void;
    /** Nur Tag-Listen kommen seitenweise (list.more !== null) */
    onLoadMore?: () => void;
    loadingMore?: boolean;
    /** Eingeklappt beginnen (schmale Ansicht unter dem Player) */
    collapsed?: boolean;
  } = $props();

  // Aufgeklappt folgt der Ansicht, bis der Nutzer selbst umschaltet
  let toggled = $state<boolean | null>(null);
  const open = $derived(toggled ?? !collapsed);

  const index = $derived(list.items.findIndex((v) => v.id === currentId));
  const next = $derived(index >= 0 ? (list.items[index + 1] ?? null) : null);
  const title = $derived(playListTitle(list));
  const position = $derived(`${index + 1} / ${list.items.length}${list.more !== null ? '+' : ''}`);
  const otherHref = $derived(list.other ? playItemHref(list.other, list.ctx) : null);
  const otherLabel = $derived(
    list.otherCount === null
      ? t('playList.otherShorts')
      : list.otherCount === 1
        ? t('playList.otherShortsOne')
        : t('playList.otherShortsMany', { count: list.otherCount }),
  );

  // Den laufenden Eintrag in der Liste sichtbar halten — nur IN der Liste
  // scrollen (scrollIntoView zöge die ganze Seite mit)
  let scroller = $state<HTMLDivElement>();
  $effect(() => {
    const el = scroller;
    const id = currentId;
    if (!el || !open) return;
    const row = el.querySelector<HTMLElement>(`[data-play-id="${CSS.escape(id)}"]`);
    if (row) el.scrollTop = Math.max(0, row.offsetTop - el.clientHeight / 3);
  });
</script>

<section class="border-line bg-surface-2/40 overflow-hidden rounded-xl border">
  <div class="flex items-start gap-1 py-2.5 pr-1.5 pl-3.5">
    <div class="min-w-0 flex-1 pt-0.5">
      <a
        href={playContextPageHref(list.ctx)}
        class="line-clamp-2 text-sm leading-snug font-bold break-words hover:underline"
      >
        {title}
      </a>
      <p class="mt-0.5 truncate text-xs text-zinc-400 tabular-nums">
        {list.owner ? `${list.owner} · ${position}` : position}
      </p>
      {#if !open}
        <p class="mt-1 truncate text-xs text-zinc-300">
          {next ? t('playList.upNext', { title: next.title }) : t('playList.lastItem')}
        </p>
      {/if}
    </div>
    <button
      type="button"
      onclick={() => (toggled = !open)}
      aria-expanded={open}
      aria-label={open ? t('playList.collapse') : t('playList.expand')}
      use:tooltip={open ? t('playList.collapse') : t('playList.expand')}
      class="hover:bg-surface-3 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:text-zinc-100"
    >
      <svg
        class="h-5 w-5 transition-transform {open ? 'rotate-180' : ''}"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
      </svg>
    </button>
    <button
      type="button"
      onclick={onLeave}
      aria-label={t('playList.leave')}
      use:tooltip={t('playList.leave')}
      class="hover:bg-surface-3 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:text-zinc-100"
    >
      <svg
        class="h-4.5 w-4.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
      </svg>
    </button>
  </div>

  {#if open}
    <div
      bind:this={scroller}
      class="border-line relative max-h-[min(26rem,55dvh)] overflow-y-auto border-t px-1.5 py-1.5"
    >
      {#each list.items as video, i (video.id)}
        {@const href = playItemHref(video, list.ctx)}
        {@const current = i === index}
        <a
          {href}
          {...swipeFeedLink(href)}
          data-play-id={video.id}
          aria-current={current ? 'true' : undefined}
          class="flex items-center gap-2 rounded-lg py-1.5 pr-2 pl-1 transition-colors {current
            ? 'bg-surface-3'
            : 'hover:bg-surface-3/60'}"
        >
          <span class="w-5 shrink-0 text-center text-xs text-zinc-500 tabular-nums">
            {#if current}
              <svg
                class="text-accent-text mx-auto h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="currentColor"
              >
                <path d="M8 5.5v13l11-6.5z" />
              </svg>
            {:else}
              {i + 1}
            {/if}
          </span>
          <div class="bg-surface-3 relative aspect-video w-24 shrink-0 overflow-hidden rounded-md">
            {#if video.thumbnailUrl}
              <img
                src={thumbUrl(video.thumbnailUrl)}
                alt=""
                loading="lazy"
                decoding="async"
                onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
                class="h-full w-full object-cover"
              />
            {/if}
            {#if video.durationSeconds !== null}
              <span
                class="absolute right-0.5 bottom-0.5 rounded bg-black/80 px-1 text-[10px] font-medium text-white tabular-nums"
              >
                {formatDuration(video.durationSeconds)}
              </span>
            {/if}
          </div>
          <div class="min-w-0">
            <h3
              class="line-clamp-2 text-xs leading-snug font-semibold {current
                ? 'text-accent-text'
                : ''}"
            >
              {video.title}
            </h3>
            <p class="mt-0.5 truncate text-[11px] text-zinc-400">{video.channelName}</p>
          </div>
        </a>
      {/each}
      {#if list.more !== null && onLoadMore}
        <button
          type="button"
          onclick={onLoadMore}
          disabled={loadingMore}
          class="hover:bg-surface-3 mt-1 w-full rounded-lg py-2 text-xs font-semibold text-zinc-400 transition-colors hover:text-zinc-100 disabled:opacity-50"
        >
          {loadingMore ? t('common.loading') : t('common.loadMore')}
        </button>
      {/if}
    </div>

    {#if otherHref}
      <!-- Gemischte Liste: Shorts laufen im Swipe-Feed, nicht hier -->
      <a
        href={otherHref}
        {...swipeFeedLink(otherHref)}
        class="border-line hover:bg-surface-3/60 flex items-center gap-2 border-t px-3.5 py-2.5 text-sm font-medium transition-colors"
      >
        <svg class="text-accent-text h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="currentColor">
          <path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z" />
        </svg>
        {otherLabel}
      </a>
    {/if}
  {/if}
</section>
