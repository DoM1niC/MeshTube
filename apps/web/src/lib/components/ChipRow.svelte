<script lang="ts">
  // Chip-Leiste mit Vor-/Zurück-Pfeilen (YT-Stil): Pfeile erscheinen nur, wenn
  // es in die jeweilige Richtung etwas zu scrollen gibt, mit Fade-Gradient über
  // den angeschnittenen Chips. Mausrad scrollt horizontal (wheelScrollX).
  import type { Snippet } from 'svelte';
  import { fade } from 'svelte/transition';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { wheelScrollX } from '#lib/platform.ts';

  let { children, class: cls = '' }: { children: Snippet; class?: string } = $props();

  let scroller: HTMLDivElement | undefined = $state();
  let canLeft = $state(false);
  let canRight = $state(false);

  function updateArrows() {
    const el = scroller;
    if (!el) return;
    canLeft = el.scrollLeft > 4;
    canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
  }

  function scrollByDir(direction: 1 | -1) {
    scroller?.scrollBy({ left: direction * (scroller.clientWidth * 0.66), behavior: 'smooth' });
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

<div class="relative min-w-0 {cls}">
  <!-- w-full + min-w-0: der Scroller füllt exakt den Container und klippt intern
       (WebKit/Safari lässt eine flex-Zeile sonst je nach Kontext auf max-content
       aufgehen → keine Pfeile, kein Wischen). overflow-y-hidden statt des
       impliziten „visible→auto" für ein sauberes, einachsiges Scroll-Element. -->
  <div
    bind:this={scroller}
    use:wheelScrollX
    onscroll={updateArrows}
    data-scroll-row
    class="flex w-full min-w-0 gap-2 overflow-x-auto overflow-y-hidden scroll-smooth [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
  >
    {@render children()}
  </div>

  {#if canLeft}
    <div
      transition:fade={{ duration: 120 }}
      data-scroll-arrow
      class="from-surface via-surface/80 absolute inset-y-0 left-0 flex items-center bg-gradient-to-r to-transparent pr-8"
    >
      <button
        type="button"
        onclick={() => scrollByDir(-1)}
        class="hover:bg-surface-3 flex h-8 w-8 items-center justify-center rounded-full transition-colors"
        aria-label={t('feed.chipsScrollBack')}
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="m14.5 6-6 6 6 6" />
        </svg>
      </button>
    </div>
  {/if}
  {#if canRight}
    <div
      transition:fade={{ duration: 120 }}
      data-scroll-arrow
      class="from-surface via-surface/80 absolute inset-y-0 right-0 flex items-center bg-gradient-to-l to-transparent pl-8"
    >
      <button
        type="button"
        onclick={() => scrollByDir(1)}
        class="hover:bg-surface-3 flex h-8 w-8 items-center justify-center rounded-full transition-colors"
        aria-label={t('feed.chipsScrollForward')}
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="m9.5 6 6 6-6 6" />
        </svg>
      </button>
    </div>
  {/if}
</div>
