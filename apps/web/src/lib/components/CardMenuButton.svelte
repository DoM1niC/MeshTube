<script lang="ts">
  import { t } from '#lib/i18n/index.svelte.ts';
  import type { PressMenuVariant } from '#lib/pressMenu.ts';
  import { cardMenuState, closeCardMenu } from '#lib/ui.svelte.ts';

  let {
    id,
    onOpen,
  }: {
    id: string;
    onOpen: (x: number, y: number, variant: PressMenuVariant) => void;
  } = $props();

  // Sichtbar bleiben, solange DAS zu dieser Karte gehörende Menü offen ist.
  const active = $derived(cardMenuState.open && cardMenuState.target?.id === id);

  // In der Karte steckt der Button im umschließenden <a> — Klick darf NICHT
  // navigieren. Mobile: Bottom-Sheet, Desktop: Popover am Button.
  // Erneuter Klick bei offenem Menü ⇒ schließen (Toggle).
  function open(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (active) {
      closeCardMenu();
      return;
    }
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      onOpen(e.clientX, e.clientY, 'sheet');
    } else {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      onOpen(r.right, r.bottom + 4, 'popover');
    }
  }
</script>

<button
  type="button"
  onclick={open}
  data-menu-toggle="button"
  aria-label={t('card.more')}
  class="absolute top-1.5 right-1.5 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white transition-opacity hover:bg-black/80 {active
    ? 'opacity-100'
    : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-sm:opacity-100'}"
>
  <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="12" cy="5" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="12" cy="19" r="1.6" />
  </svg>
</button>
