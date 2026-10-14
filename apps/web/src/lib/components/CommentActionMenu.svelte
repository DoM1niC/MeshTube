<script lang="ts">
  import { emojiUrl } from '#lib/emoji.ts';
  import { fade, fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { t } from '#lib/i18n/index.svelte.ts';
  // Menü-Typen leben in #lib/menu (reines TS-Modul), damit auch der ui.svelte-Store
  // sie ohne .svelte-Zyklus nutzen kann.
  import type { CommentMenuIcon, CommentMenuItem } from '#lib/menu.ts';
  import type { PressMenuVariant } from '#lib/pressMenu.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  let {
    open = $bindable(false),
    variant = 'popover',
    x = 0,
    y = 0,
    align = 'left',
    items = [],
    title = '',
    layout = 'list',
  }: {
    open?: boolean;
    variant?: PressMenuVariant;
    x?: number;
    y?: number;
    /** 'right' → x ist die RECHTE Kante (Menü klappt nach links auf) */
    align?: 'left' | 'right';
    items?: CommentMenuItem[];
    title?: string;
    /**
     * 'row' = Einträge nebeneinander als Emoji-Knöpfe (Reaktionsauswahl).
     * Als Liste stünde jedes Emoji in einer eigenen vollbreiten Zeile — für
     * sechs Symbole eine unnötig hohe Spalte.
     */
    layout?: 'list' | 'row';
  } = $props();

  // ── Popover-Positionierung (fixed, an den Viewport geklemmt) ──
  let menuEl: HTMLDivElement | undefined = $state();
  let left = $state(0);
  let top = $state(0);
  let placed = $state(false);

  $effect(() => {
    if (!open || variant !== 'popover' || !menuEl) {
      placed = false;
      return;
    }
    // Abhängigkeiten explizit lesen, damit der Effekt bei Neupositionierung läuft
    void x;
    void y;
    void align;
    const w = menuEl.offsetWidth;
    const h = menuEl.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // align='right' → x ist die rechte Kante; sonst die linke. Danach beidseitig
    // an den Viewport klemmen (nie links < 8 und nie rechts über vw-8 hinaus).
    const anchorLeft = align === 'right' ? x - w : x;
    left = Math.max(8, Math.min(anchorLeft, vw - 8 - w));
    top = Math.max(8, Math.min(y, vh - 8 - h));
    placed = true;
  });

  // Zurück-Geste/-Taste schließt das Menü, statt die Seite zu verlassen
  $effect(() => {
    if (open) return registerDismiss(() => (open = false));
  });

  function select(item: CommentMenuItem) {
    open = false;
    item.onSelect();
  }

  // ── Popover schließen: Klick außerhalb, Scroll, Resize, Escape ──
  $effect(() => {
    if (!open || variant !== 'popover') return;
    const close = () => (open = false);
    const onPointerDown = (e: PointerEvent) => {
      if (!menuEl) return;
      const path = e.composedPath();
      if (path.includes(menuEl)) return;
      // Ein Toggle-Auslöser verwaltet das Menü selbst → hier NICHT schließen,
      // sonst würde der folgende Klick es sofort wieder öffnen (Schließen +
      // Neu-Öffnen ⇒ es bliebe scheinbar offen). Ausgenommen sind:
      //  • der 3-Punkte-Button (data-menu-toggle="button", Linksklick), und
      //  • ein Rechtsklick (Button 2) auf einen Kontext-Auslöser (Karte).
      // Ein Linksklick auf den Kartenkörper (Navigation) schließt weiterhin.
      const toggler = path.find(
        (n) => n instanceof HTMLElement && n.hasAttribute('data-menu-toggle'),
      );
      if (
        toggler instanceof HTMLElement &&
        (e.button === 2 || toggler.dataset.menuToggle === 'button')
      )
        return;
      open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') open = false;
    };
    // Scroll überall abfangen (auch innere Scroll-Container der Kommentarliste)
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  });

  $effect(() => {
    if (!open || variant !== 'sheet') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') open = false;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ── Bottom-Sheet: Wisch nach unten schließt (wie Topbar/Shorts) ──
  let sheetDragging = $state(false);
  let sheetDeltaY = $state(0);
  let sheetStartY = 0;
  let sheetLastY = 0;
  let sheetLastT = 0;
  let sheetVel = 0;

  // Beim (Neu-)Öffnen den Wisch-Versatz zurücksetzen
  $effect(() => {
    if (open) sheetDeltaY = 0;
  });

  function shouldDismiss(delta: number, velocity: number): boolean {
    return delta > 60 || (velocity > 0.5 && delta > 12);
  }
  function onSheetPointerDown(event: PointerEvent & { currentTarget: HTMLElement }) {
    if (event.button !== 0) return;
    sheetDragging = true;
    sheetStartY = event.clientY;
    sheetLastY = event.clientY;
    sheetLastT = event.timeStamp;
    sheetVel = 0;
    sheetDeltaY = 0;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onSheetPointerMove(event: PointerEvent) {
    if (!sheetDragging) return;
    const dt = event.timeStamp - sheetLastT;
    if (dt > 0) sheetVel = (event.clientY - sheetLastY) / dt;
    sheetLastY = event.clientY;
    sheetLastT = event.timeStamp;
    sheetDeltaY = Math.max(0, event.clientY - sheetStartY);
  }
  function onSheetPointerEnd() {
    if (!sheetDragging) return;
    sheetDragging = false;
    if (shouldDismiss(sheetDeltaY, sheetVel)) open = false;
    else sheetDeltaY = 0;
  }
</script>

{#snippet icon(kind: CommentMenuIcon, active: boolean)}
  <svg
    class="h-4 w-4 shrink-0"
    viewBox="0 0 24 24"
    fill={active && (kind === 'like' || kind === 'dislike') ? 'currentColor' : 'none'}
    stroke="currentColor"
    stroke-width="1.8"
  >
    {#if kind === 'copy'}
      <rect x="9" y="9" width="11" height="11" rx="2" stroke-linejoin="round" />
      <path stroke-linecap="round" d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    {:else if kind === 'like'}
      <path
        stroke-linejoin="round"
        d="M7 11v9m0-9 3.8-7.1a1.7 1.7 0 0 1 3.2.8V9h4.9a2 2 0 0 1 2 2.4l-1.3 6.5a2 2 0 0 1-2 1.6H7m0-9H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h3"
      />
    {:else if kind === 'dislike'}
      <path
        transform="rotate(180 12 12)"
        stroke-linejoin="round"
        d="M7 11v9m0-9 3.8-7.1a1.7 1.7 0 0 1 3.2.8V9h4.9a2 2 0 0 1 2 2.4l-1.3 6.5a2 2 0 0 1-2 1.6H7m0-9H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h3"
      />
    {:else if kind === 'reply'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M9 17H7a4 4 0 0 1-4-4V7m0 0 4-4M3 7l4 4"
      />
      <path stroke-linecap="round" stroke-linejoin="round" d="M3 7h9a6 6 0 0 1 6 6v4" />
    {:else if kind === 'edit'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3zm10.5-11.5 3 3"
      />
    {:else if kind === 'delete'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m2 0v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7"
      />
    {:else if kind === 'clock'}
      <circle cx="12" cy="12" r="9" />
      <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 2" />
    {:else if kind === 'queue'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M4 6h11M4 12h11M4 18h7M18 13v7M21.5 16.5h-7"
      />
    {:else if kind === 'playlist'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M4 7h12M4 12h12M4 17h7M16 15v6m3-3h-6"
      />
    {:else if kind === 'open'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M14 4h6v6m0-6L10 14M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"
      />
    {:else if kind === 'share'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M14 9V5.5a.7.7 0 0 1 1.2-.5l6 5.5a.7.7 0 0 1 0 1l-6 5.5a.7.7 0 0 1-1.2-.5V13c-4 0-6.8 1.2-9 4 .7-4.3 3.4-8 9-8z"
      />
    {:else if kind === 'move'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM11 15l3-3-3-3M14 12H7"
      />
    {:else if kind === 'channel'}
      <circle cx="12" cy="8" r="4" />
      <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
    {:else if kind === 'log'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7zm0 0v4h4M9 12h6M9 16h4"
      />
    {:else if kind === 'ban'}
      <circle cx="12" cy="12" r="9" />
      <path stroke-linecap="round" d="m5.6 5.6 12.8 12.8" />
    {:else if kind === 'pin'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M9 4h6l-1 6 3 3v2H7v-2l3-3z M12 15v5"
      />
    {:else if kind === 'check'}
      <path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7" />
    {:else if kind === 'retry'}
      <path stroke-linecap="round" stroke-linejoin="round" d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" />
    {:else if kind === 'dismiss'}
      <circle cx="12" cy="12" r="9" />
      <path stroke-linecap="round" d="m9 9 6 6m0-6-6 6" />
    {:else if kind === 'stop'}
      <rect x="6" y="6" width="12" height="12" rx="2" stroke-linejoin="round" />
    {:else if kind === 'cast'}
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M3 8V6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-6M3 12a7 7 0 0 1 7 7M3 16a3 3 0 0 1 3 3M3 19h.01"
      />
    {/if}
  </svg>
{/snippet}

{#if open}
  {#if variant === 'popover'}
    <div
      bind:this={menuEl}
      data-tv-trap
      transition:fade={{ duration: 100 }}
      class="border-line bg-surface-2/95 fixed z-[60] rounded-xl border py-1.5 text-sm shadow-xl backdrop-blur {layout ===
      'row'
        ? 'w-auto'
        : 'w-56'} {placed ? '' : 'invisible'}"
      style="left: {left}px; top: {top}px;"
    >
      {@render itemList()}
    </div>
  {:else}
    <button
      type="button"
      transition:fade={{ duration: 150 }}
      onclick={() => (open = false)}
      class="fixed inset-0 z-[59] cursor-default bg-black/60"
      aria-label={t('common.close')}
      tabindex="-1"
    ></button>
    <div
      data-tv-trap
      transition:fly={{ y: '100%', duration: 200, easing: quintOut }}
      class="border-line bg-surface-2 fixed inset-x-0 bottom-0 z-[60] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] shadow-2xl {sheetDragging
        ? ''
        : 'transition-transform duration-200'}"
      style="transform: translateY({sheetDeltaY}px)"
    >
      <!-- Griff-Zone zum Wischen nach unten (schließt) -->
      <div
        class="touch-none cursor-grab pt-3 pb-2 active:cursor-grabbing"
        aria-hidden="true"
        onpointerdown={onSheetPointerDown}
        onpointermove={onSheetPointerMove}
        onpointerup={onSheetPointerEnd}
        onpointercancel={onSheetPointerEnd}
      >
        <div class="bg-line mx-auto h-1.5 w-12 rounded-full"></div>
      </div>
      {#if title}
        <p class="border-line truncate border-b px-4 pb-3 text-sm font-semibold">{title}</p>
      {/if}
      <div class="p-2">
        {@render itemList()}
      </div>
    </div>
  {/if}
{/if}

{#snippet itemList()}
  {#if layout === 'row'}
    <div class="flex flex-wrap justify-center gap-1 px-2 py-1">
      {#each items as item (item.key)}
        <button
          type="button"
          onclick={() => select(item)}
          title={item.label}
          aria-label={item.label}
          class="hover:bg-surface-3 flex h-10 w-10 items-center justify-center rounded-full transition-colors {item.active
            ? 'bg-accent/20 ring-accent ring-1'
            : ''}"
        >
          {#if item.emoji}
            <img src={emojiUrl(item.emoji)} alt="" class="h-6 w-6" />
          {:else if item.icon}
            {@render icon(item.icon, item.active ?? false)}
          {/if}
        </button>
      {/each}
    </div>
  {:else}
    {#each items as item (item.key)}
      <button
        type="button"
        onclick={() => select(item)}
        class="hover:bg-surface-3 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors {item.danger
          ? 'text-red-400'
          : item.active
            ? 'text-accent-text'
            : ''}"
      >
        {#if item.emoji}
          <img src={emojiUrl(item.emoji)} alt="" class="h-5 w-5 shrink-0" />
        {:else if item.icon}
          {@render icon(item.icon, item.active ?? false)}
        {/if}
        <span class="font-medium">{item.label}</span>
      </button>
    {/each}
  {/if}
{/snippet}
