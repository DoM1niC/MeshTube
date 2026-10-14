<script lang="ts">
  import { t } from '#lib/i18n/index.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import { actionMenuState, closeActionMenu, toggleActionMenu } from '#lib/ui.svelte.ts';

  // Sichtbarer 3-Punkte-Button für Listen-/Tabellenzeilen. Öffnet das global im
  // Layout gehostete Aktionsmenü: Desktop = Popover am Button, Mobile = Bottom-Sheet.
  // Die Einträge werden erst beim Öffnen erzeugt (items als Funktion → immer aktuell).
  // `tone`: „default" für helle Flächen, „overlay" (bg-black) für Buttons auf Medien.
  let {
    menuKey,
    title = '',
    items,
    label,
    tone = 'default',
    class: className = '',
  }: {
    menuKey: string;
    title?: string;
    items: () => CommentMenuItem[];
    label?: string;
    tone?: 'default' | 'overlay';
    class?: string;
  } = $props();

  const active = $derived(actionMenuState.open && actionMenuState.key === menuKey);

  const toneClass = $derived(
    tone === 'overlay'
      ? active
        ? 'bg-black/80 text-white'
        : 'bg-black/60 text-white hover:bg-black/80'
      : active
        ? 'bg-surface-3 text-zinc-100'
        : 'text-zinc-400 hover:bg-surface-3 hover:text-zinc-100',
  );

  function open(e: MouseEvent) {
    // Sitzt oft in einem umschließenden <a>/Zeilen-Link → nicht navigieren.
    e.preventDefault();
    e.stopPropagation();
    if (active) {
      closeActionMenu();
      return;
    }
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      toggleActionMenu({
        key: menuKey,
        title,
        items: items(),
        x: e.clientX,
        y: e.clientY,
        variant: 'sheet',
      });
    } else {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      // Zeilen-Buttons sitzen rechts → rechtsbündig aufklappen (nach links),
      // sonst klebt das Menü am rechten Rand bzw. wird abgeschnitten.
      toggleActionMenu({
        key: menuKey,
        title,
        items: items(),
        x: r.right,
        y: r.bottom + 4,
        variant: 'popover',
        align: 'right',
      });
    }
  }
</script>

<button
  type="button"
  onclick={open}
  data-menu-toggle="button"
  aria-label={label ?? t('card.more')}
  class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors {toneClass} {className}"
>
  <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="12" cy="5" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="12" cy="19" r="1.6" />
  </svg>
</button>
