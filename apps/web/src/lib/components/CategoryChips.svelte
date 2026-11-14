<script lang="ts">
  // Filter-Chips mit fester Höchstzahl + Überlauf-Menü (3 Punkte). Die Items
  // sind bereits nach Popularität sortiert; der aktive Chip wird — falls im
  // Überlauf — nach vorne gezogen, damit die Auswahl immer sichtbar bleibt.
  // Zwei Modi: `href` (Navigation, Start) ODER `onSelect` (State, Live).
  import { fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  interface ChipItem {
    key: string;
    label: string;
    href?: string;
    active: boolean;
  }

  let {
    items,
    onSelect,
    maxVisible = 8,
  }: { items: ChipItem[]; onSelect?: (key: string) => void; maxVisible?: number } = $props();

  let menuOpen = $state(false);
  let container: HTMLDivElement | undefined = $state();

  // Zurück-Taste (Fernbedienung) schließt das „Mehr"-Menü, statt die Seite zu verlassen
  $effect(() => {
    if (menuOpen) return registerDismiss(() => (menuOpen = false));
  });

  const visible = $derived.by(() => {
    if (items.length <= maxVisible) return items;
    const head = items.slice(0, maxVisible);
    const tail = items.slice(maxVisible);
    const activeInTail = tail.find((i) => i.active);
    // aktiven Überlauf-Chip an die letzte sichtbare Position ziehen
    return activeInTail ? [...head.slice(0, maxVisible - 1), activeInTail] : head;
  });
  const overflow = $derived.by(() => {
    const shown = new Set(visible.map((i) => i.key));
    return items.filter((i) => !shown.has(i.key));
  });
  const overflowActive = $derived(overflow.some((i) => i.active));

  function pick(item: ChipItem) {
    menuOpen = false;
    if (!item.href) onSelect?.(item.key);
  }
  function onDocClick(event: MouseEvent) {
    if (menuOpen && container && !container.contains(event.target as Node)) menuOpen = false;
  }

  const chipBase =
    'shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors';
  const chipClass = (active: boolean) =>
    `${chipBase} ${active ? 'bg-accent text-white' : 'bg-surface-3 hover:bg-line text-zinc-300'}`;
</script>

<svelte:document onclick={onDocClick} />

<div bind:this={container} class="mb-6 flex items-center gap-2">
  {#each visible as item (item.key)}
    {#if item.href}
      <a href={item.href} class={chipClass(item.active)}>{item.label}</a>
    {:else}
      <button type="button" onclick={() => pick(item)} class={chipClass(item.active)}
        >{item.label}</button
      >
    {/if}
  {/each}

  {#if overflow.length > 0}
    <div class="relative shrink-0">
      <button
        type="button"
        onclick={() => (menuOpen = !menuOpen)}
        aria-label={t('feed.moreCategories')}
        aria-expanded={menuOpen}
        class="bg-surface-3 hover:bg-line flex h-8 w-9 items-center justify-center rounded-full text-zinc-300 {overflowActive
          ? 'ring-accent ring-2'
          : ''}"
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="19" cy="12" r="1.6" />
        </svg>
      </button>
      {#if menuOpen}
        <div
          transition:fly={{ y: -4, duration: 150, easing: quintOut }}
          class="border-line bg-surface-2 absolute top-full right-0 z-30 mt-1 max-h-72 w-52 overflow-y-auto rounded-xl border py-1 shadow-xl"
        >
          {#each overflow as item (item.key)}
            {#if item.href}
              <a
                href={item.href}
                onclick={() => (menuOpen = false)}
                class="hover:bg-surface-3 block px-3 py-2 text-sm {item.active
                  ? 'text-accent-text font-medium'
                  : 'text-zinc-200'}">{item.label}</a
              >
            {:else}
              <button
                type="button"
                onclick={() => pick(item)}
                class="hover:bg-surface-3 block w-full px-3 py-2 text-left text-sm {item.active
                  ? 'text-accent-text font-medium'
                  : 'text-zinc-200'}">{item.label}</button
              >
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>
