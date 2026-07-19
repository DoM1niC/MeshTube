<script lang="ts">
  // Smiley-Button + Popover mit fester Twemoji-Palette (sieht auf jedem
  // System identisch aus). onPick liefert das Unicode-Emoji zurück.
  // Das Popover ist position:fixed und wählt seine Richtung selbst, damit es
  // immer vollständig im Viewport sichtbar ist (kein Clipping durch
  // Scroll-Container wie das Shorts-Kommentar-Panel).
  import { fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { EMOJI_CATEGORIES, emojiUrl } from '$lib/emoji';
  import { t } from '$lib/i18n/index.svelte';

  let { onPick }: { onPick: (emoji: string) => void } = $props();

  let open = $state(false);
  let openUpwards = $state(false);
  let popoverStyle = $state('');
  let container: HTMLDivElement | undefined = $state();
  let popoverEl: HTMLDivElement | undefined = $state();

  function toggleOpen() {
    if (open) {
      open = false;
      return;
    }
    const rect = container?.getBoundingClientRect();
    if (!rect) return;
    const margin = 8;
    const width = Math.min(320, window.innerWidth - 2 * margin);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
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
  function onWindowScroll(event: Event) {
    if (!open) return;
    const target = event.target as Node | null;
    if (target && popoverEl && (target === popoverEl || popoverEl.contains(target))) return;
    open = false;
  }
</script>

<svelte:document onclick={onDocumentClick} onkeydown={onDocumentKeydown} />
<svelte:window onscrollcapture={onWindowScroll} onresize={() => (open = false)} />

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
    <div
      bind:this={popoverEl}
      transition:fly={{ y: openUpwards ? 6 : -6, duration: 150, easing: quintOut }}
      style={popoverStyle}
      class="border-line bg-surface-2 fixed z-50 overflow-y-auto rounded-xl border p-2 shadow-xl"
      role="menu"
      aria-label={t('comments.emojiPicker')}
    >
      {#each EMOJI_CATEGORIES as category (category.label)}
        <p class="px-1 pt-2 pb-1 text-[11px] font-semibold text-zinc-500 uppercase first:pt-0">
          {category.label}
        </p>
        <div class="grid grid-cols-8">
          {#each category.emojis as emoji (emoji)}
            <button
              type="button"
              onclick={() => onPick(emoji)}
              class="hover:bg-surface-3 flex items-center justify-center rounded-lg p-1.5 transition-colors"
              aria-label={emoji}
            >
              <img src={emojiUrl(emoji)} alt={emoji} loading="lazy" class="h-6.5 w-6.5" />
            </button>
          {/each}
        </div>
      {/each}
    </div>
  {/if}
</div>
