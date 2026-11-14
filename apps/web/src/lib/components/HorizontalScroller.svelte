<script lang="ts">
  // Horizontale Reihe mit Vor-/Zurück-Pfeilen (YT-Stil) statt Scrollbalken.
  import type { Snippet } from 'svelte';
  import { fade } from 'svelte/transition';
  import { t } from '#lib/i18n/index.svelte.ts';

  let {
    children,
    fit = false,
  }: {
    children: Snippet;
    /**
     * Karten füllen die Reihe exakt (Container-Query-Spalten) — es ist immer
     * eine ganze Anzahl Karten sichtbar, nichts wird angeschnitten (YT-Stil).
     * Direkte Kinder dürfen dann keine eigene Breite setzen (ShortCard: fluid).
     */
    fit?: boolean;
  } = $props();

  // Slot-Breite = (Containerbreite − Lücken) / Spaltenzahl; --cols je Containerbreite
  const fitClasses =
    '[--cols:2] @lg:[--cols:3] @2xl:[--cols:4] @4xl:[--cols:5] @5xl:[--cols:6] @7xl:[--cols:7] ' +
    '[&>*]:w-[calc((100%_-_(var(--cols)_-_1)_*_0.75rem)_/_var(--cols))] [&>*]:shrink-0';

  let scroller: HTMLDivElement | undefined = $state();
  let canLeft = $state(false);
  let canRight = $state(false);

  function updateArrows() {
    const el = scroller;
    if (!el) return;
    canLeft = el.scrollLeft > 4;
    canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
  }

  // Blättert um ganze Karten, damit am Rand nichts halb angeschnitten stehen bleibt
  function scrollByDir(direction: 1 | -1) {
    const el = scroller;
    if (!el) return;
    const first = el.firstElementChild as HTMLElement | null;
    const gap = Number.parseFloat(getComputedStyle(el).columnGap) || 12;
    const step = first ? first.offsetWidth + gap : el.clientWidth * 0.8;
    const cards = Math.max(1, Math.floor(el.clientWidth / step));
    el.scrollBy({ left: direction * cards * step, behavior: 'smooth' });
  }

  $effect(() => {
    updateArrows();
    const el = scroller;
    if (!el) return;
    const observer = new ResizeObserver(updateArrows);
    observer.observe(el);
    // Kommen Einträge dazu oder fallen weg (Filter-Chip, Nachladen, Entfernen),
    // ändert sich nur die Scrollbreite, nicht die Größe der Reihe — der
    // ResizeObserver schweigt, und der Pfeil fehlte bzw. blieb ohne Wirkung stehen.
    const mutations = new MutationObserver(updateArrows);
    mutations.observe(el, { childList: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
  });
</script>

<div class="group/scroller relative {fit ? '@container' : ''}">
  <div
    bind:this={scroller}
    onscroll={updateArrows}
    data-scroll-row
    class="flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:snap-start {fit
      ? fitClasses
      : ''}"
  >
    {@render children()}
  </div>

  {#if canLeft}
    <button
      transition:fade={{ duration: 120 }}
      data-scroll-arrow
      onclick={() => scrollByDir(-1)}
      class="border-line bg-surface-2/95 absolute top-[38%] left-1 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border shadow-lg backdrop-blur transition-transform hover:scale-105"
      aria-label={t('card.scrollBack')}
    >
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="m14.5 6-6 6 6 6" />
      </svg>
    </button>
  {/if}
  {#if canRight}
    <button
      transition:fade={{ duration: 120 }}
      data-scroll-arrow
      onclick={() => scrollByDir(1)}
      class="border-line bg-surface-2/95 absolute top-[38%] right-1 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border shadow-lg backdrop-blur transition-transform hover:scale-105"
      aria-label={t('card.scrollForward')}
    >
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="m9.5 6 6 6-6 6" />
      </svg>
    </button>
  {/if}
</div>
