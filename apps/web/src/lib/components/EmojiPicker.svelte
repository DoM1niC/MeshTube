<script lang="ts">
  // Smiley-Button + Popover mit fester Twemoji-Palette (sieht auf jedem
  // System identisch aus). onPick liefert das Unicode-Emoji zurück.
  // Das Popover ist position:fixed und wählt seine Richtung selbst, damit es
  // immer vollständig im Viewport sichtbar ist (kein Clipping durch
  // Scroll-Container wie das Shorts-Kommentar-Panel).
  import { fade, fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { emojiUrl, getRecentEmojis, pushRecentEmoji } from '#lib/emoji.ts';
  import {
    emojiCategories,
    emojiPaletteReady,
    loadEmojiPalette,
    searchEmojis,
  } from '#lib/emojiPalette.svelte.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { swipeDownDismiss } from '#lib/platform.ts';

  let { onPick }: { onPick: (emoji: string) => void } = $props();

  let open = $state(false);
  let openUpwards = $state(false);
  /**
   * Unter `sm` erscheint der Picker als Bottom-Sheet statt als Popover.
   * Ein 320-px-Popover neben einem Knopf, der auf dem Handy ohnehin am rechten
   * Rand sitzt, hat schlicht keinen Platz — es klebte am Bildschirmrand und
   * verdeckte die Eingabe, die man gerade befüllen will.
   */
  const SHEET_BREAKPOINT = 640;
  let asSheet = $state(false);

  $effect(() => {
    if (open) return registerDismiss(() => (open = false));
  });
  let popoverStyle = $state('');
  let container: HTMLDivElement | undefined = $state();
  let popoverEl: HTMLDivElement | undefined = $state();
  let search = $state('');
  let recent = $state<string[]>([]);
  const results = $derived(search.trim() ? searchEmojis(search) : []);
  // Die Palette (~1900 Emojis) wird erst beim Öffnen geholt — sie würde sonst in
  // jedem Seiten-Bundle stecken, obwohl die meisten Besuche den Picker nie öffnen.
  const categories = $derived(emojiCategories());
  const paletteReady = $derived(emojiPaletteReady());

  // Auswahl: merken (Recent) und zurückmelden.
  function choose(emoji: string) {
    pushRecentEmoji(emoji);
    onPick(emoji);
  }

  function toggleOpen() {
    if (open) {
      open = false;
      return;
    }
    search = '';
    recent = getRecentEmojis();
    void loadEmojiPalette();
    // Mobil: Bottom-Sheet — Position wird komplett per CSS gesetzt.
    asSheet = window.innerWidth < SHEET_BREAKPOINT;
    if (asSheet) {
      openUpwards = false;
      popoverStyle = '';
      open = true;
      return;
    }
    const rect = container?.getBoundingClientRect();
    if (!rect) return;
    const margin = 8;
    const width = Math.min(320, window.innerWidth - 2 * margin);
    // RECHTS am Knopf ausrichten, nicht links: Der Emoji-Knopf sitzt am rechten
    // Ende der Eingabezeile, ein nach rechts aufklappendes Popover ragte über
    // das Chat-Panel (und bei schmalen Spalten aus dem Fenster) hinaus.
    const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin));
    const spaceBelow = window.innerHeight - rect.bottom - 2 * margin;
    const spaceAbove = rect.top - 2 * margin;
    let top: number;
    let maxHeight: number;
    if (spaceBelow >= 260 || spaceBelow >= spaceAbove) {
      openUpwards = false;
      top = rect.bottom + margin;
      maxHeight = Math.min(320, spaceBelow);
    } else {
      openUpwards = true;
      maxHeight = Math.min(320, spaceAbove);
      top = rect.top - margin - maxHeight;
    }
    popoverStyle = `left:${left}px; top:${top}px; width:${width}px; max-height:${Math.max(160, maxHeight)}px;`;
    open = true;
  }

  function onDocumentClick(event: MouseEvent) {
    if (!open) return;
    const target = event.target as Node;
    if (container?.contains(target) || popoverEl?.contains(target)) return;
    open = false;
  }
  function onDocumentKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') open = false;
  }
  // Scrollt die Seite (oder ein Panel), stimmt die fixe Position nicht mehr →
  // schließen. Scrollen INNERHALB des Popovers bleibt natürlich erlaubt.
  // Der Bottom-Sheet klebt am unteren Rand und ist von beidem unabhängig — er
  // darf hier NICHT mitschließen: das Öffnen der Bildschirmtastatur löst auf
  // Mobilgeräten ein resize aus und hätte ihn sonst beim ersten Tippen ins
  // Suchfeld sofort wieder zugeklappt.
  function onWindowScroll(event: Event) {
    if (!open || asSheet) return;
    const target = event.target as Node | null;
    if (target && popoverEl && (target === popoverEl || popoverEl.contains(target))) return;
    open = false;
  }

  function onWindowResize() {
    if (asSheet) return;
    open = false;
  }
</script>

<svelte:document onclick={onDocumentClick} onkeydown={onDocumentKeydown} />
<svelte:window onscrollcapture={onWindowScroll} onresize={onWindowResize} />

<div bind:this={container} class="relative">
  <button
    type="button"
    onclick={toggleOpen}
    class="rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-surface-3 hover:text-zinc-100 {open
      ? 'bg-surface-3 text-zinc-100'
      : ''}"
    aria-label={t('comments.insertEmoji')}
    aria-expanded={open}
    title={t('comments.insertEmoji')}
  >
    <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <circle cx="12" cy="12" r="9" />
      <path stroke-linecap="round" d="M8.5 15a4.5 4.5 0 0 0 7 0" />
      <circle cx="9" cy="10" r="0.5" fill="currentColor" stroke="none" />
      <circle cx="15" cy="10" r="0.5" fill="currentColor" stroke="none" />
      <path stroke-linecap="round" d="M8.6 9.9h.9m5 0h.9" />
    </svg>
  </button>

  {#if open}
    {#if asSheet}
      <!-- Abdunklung nur im Sheet-Modus: macht den Sheet als eigene Ebene
           lesbar und fängt Taps daneben ab. Als <button> wie in
           CommentActionMenu — ein div mit onclick wäre per Tastatur tot. -->
      <button
        type="button"
        onclick={() => (open = false)}
        transition:fade={{ duration: 150 }}
        class="fixed inset-0 z-40 cursor-default bg-black/50"
        aria-label={t('common.close')}
        tabindex="-1"
      ></button>
    {/if}
    <div
      bind:this={popoverEl}
      transition:fly={{
        y: asSheet ? 240 : openUpwards ? 6 : -6,
        duration: asSheet ? 220 : 150,
        easing: quintOut,
      }}
      use:swipeDownDismiss={{ enabled: asSheet, onDismiss: () => (open = false) }}
      style={asSheet ? '' : popoverStyle}
      class={asSheet
        ? 'border-line bg-surface-2 fixed inset-x-0 bottom-0 z-50 flex max-h-[70dvh] flex-col overflow-hidden rounded-t-2xl border-t pb-[var(--mt-safe-bottom)] shadow-xl'
        : 'border-line bg-surface-2 fixed z-50 flex flex-col overflow-hidden rounded-xl border shadow-xl'}
      role="menu"
      aria-label={t('comments.emojiPicker')}
    >
      {#if asSheet}
        <!-- Greifleiste wie bei den anderen Bottom-Sheets der App -->
        <div class="flex shrink-0 justify-center pt-2 pb-1">
          <span class="bg-line h-1 w-10 rounded-full"></span>
        </div>
      {/if}
      {#snippet emojiBtn(emoji: string)}
        <button
          type="button"
          onclick={() => choose(emoji)}
          class="hover:bg-surface-3 flex items-center justify-center rounded-lg p-1.5 transition-colors"
          aria-label={emoji}
        >
          <img src={emojiUrl(emoji)} alt={emoji} loading="lazy" class="h-6.5 w-6.5" />
        </button>
      {/snippet}

      <!-- Suchfeld (bleibt oben stehen) -->
      <div class="border-line bg-surface-2 shrink-0 border-b p-2">
        <input
          type="text"
          bind:value={search}
          placeholder={t('comments.emojiSearch')}
          aria-label={t('comments.emojiSearch')}
          class="border-line bg-surface-3 focus:border-accent w-full rounded-lg border px-3 py-1.5 text-sm outline-none"
        />
      </div>

      <div data-sheetscroll class="min-h-0 flex-1 overflow-y-auto p-2">
        {#if search.trim()}
          {#if results.length > 0}
            <div class="grid grid-cols-8">
              {#each results as emoji (emoji)}
                {@render emojiBtn(emoji)}
              {/each}
            </div>
          {:else}
            <p class="px-1 py-4 text-center text-xs text-zinc-500">
              {t('comments.emojiNoResults')}
            </p>
          {/if}
        {:else}
          {#if recent.length > 0}
            <p class="px-1 pb-1 text-[11px] font-semibold text-zinc-500 uppercase">
              {t('comments.emojiRecent')}
            </p>
            <div class="grid grid-cols-8">
              {#each recent as emoji (emoji)}
                {@render emojiBtn(emoji)}
              {/each}
            </div>
          {/if}
          {#if !paletteReady}
            <p class="px-1 py-4 text-center text-xs text-zinc-500">{t('comments.emojiLoading')}</p>
          {/if}
          {#each categories as category (category.label)}
            <p class="px-1 pt-2 pb-1 text-[11px] font-semibold text-zinc-500 uppercase">
              {category.label}
            </p>
            <div class="grid grid-cols-8">
              {#each category.emojis as emoji (emoji)}
                {@render emojiBtn(emoji)}
              {/each}
            </div>
          {/each}
        {/if}
      </div>
    </div>
  {/if}
</div>
