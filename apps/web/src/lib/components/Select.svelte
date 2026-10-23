<script lang="ts" module>
  export interface SelectOption {
    value: string;
    label: string;
    disabled?: boolean;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { tv } from '#lib/tv.svelte.ts';

  // Eigener Dropdown im App-Design als Ersatz für <select> — der native Picker
  // (gerade unter Android) sieht veraltet aus und lässt sich per CSS nicht stylen.
  // Popover ist `fixed` positioniert (kein Clipping in Dialogen/Tabellen),
  // vollständig tastaturbedienbar und schließt bei Außenklick/Scroll.
  let {
    value = $bindable(''),
    options,
    placeholder = undefined,
    disabled = false,
    id = undefined,
    ariaLabel = undefined,
    class: className = '',
    wrapperClass = '',
    onChange = undefined,
  }: {
    value?: string;
    options: SelectOption[];
    placeholder?: string;
    disabled?: boolean;
    id?: string;
    ariaLabel?: string;
    class?: string;
    wrapperClass?: string;
    onChange?: (value: string) => void;
  } = $props();

  let open = $state(false);
  let triggerEl = $state<HTMLButtonElement>();
  let listEl = $state<HTMLDivElement>();
  let highlight = $state(-1);
  let menuStyle = $state('');

  const selected = $derived(options.find((o) => o.value === value) ?? null);
  const shown = $derived(selected?.label ?? placeholder ?? t('admin.selectPlaceholder'));
  // Der sichtbare Text muss im zugänglichen Namen stecken (WCAG 2.5.3) — wer
  // per Sprache steuert, sagt „Beliebig", nicht „Uploaddatum"
  const accessibleName = $derived(ariaLabel ? `${ariaLabel}: ${shown}` : undefined);

  function positionMenu() {
    const t = triggerEl;
    if (!t) return;
    const r = t.getBoundingClientRect();
    const spaceBelow = window.innerHeight - r.bottom;
    const up = spaceBelow < 260 && r.top > spaceBelow;
    const maxH = Math.max(120, Math.min(256, (up ? r.top : spaceBelow) - 12));
    menuStyle = up
      ? `left:${r.left}px; width:${r.width}px; bottom:${window.innerHeight - r.top + 4}px; max-height:${maxH}px;`
      : `left:${r.left}px; width:${r.width}px; top:${r.bottom + 4}px; max-height:${maxH}px;`;
  }

  function openMenu() {
    if (disabled) return;
    positionMenu();
    highlight = options.findIndex((o) => o.value === value);
    open = true;
    void tick().then(() =>
      listEl
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: 'nearest' }),
    );
  }
  function close() {
    open = false;
    highlight = -1;
  }
  function toggle() {
    if (open) close();
    else openMenu();
  }

  function choose(opt: SelectOption) {
    if (opt.disabled) return;
    value = opt.value;
    onChange?.(opt.value);
    close();
    triggerEl?.focus();
  }

  function move(dir: 1 | -1) {
    const n = options.length;
    if (n === 0) return;
    let i = highlight < 0 ? (dir === 1 ? -1 : 0) : highlight;
    for (let k = 0; k < n; k++) {
      i = (i + dir + n) % n;
      if (!options[i]?.disabled) {
        highlight = i;
        break;
      }
    }
    void tick().then(() =>
      listEl
        ?.querySelector<HTMLElement>(`[data-i="${highlight}"]`)
        ?.scrollIntoView({ block: 'nearest' }),
    );
  }

  // Zurück-Geste/-Taste schließt die offene Liste, statt die Seite zu verlassen
  $effect(() => {
    if (open) return registerDismiss(close);
  });

  function onKeydown(event: KeyboardEvent) {
    if (disabled) return;
    if (!open) {
      // Fernseher: ↑/↓ gehören der Fokus-Navigation — sonst käme man mit dem
      // Steuerkreuz an keiner Auswahlliste vorbei, jede öffnete sich im Weg.
      const opens = tv.active ? ['Enter', ' '] : ['ArrowDown', 'ArrowUp', 'Enter', ' '];
      if (opens.includes(event.key)) {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const opt = options[highlight];
      if (opt) choose(opt);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
      triggerEl?.focus();
    } else if (event.key === 'Tab') {
      close();
    }
  }

  // Außenklick + Scroll/Resize schließen bzw. repositionieren
  function onWindowPointer(event: MouseEvent) {
    if (!open) return;
    const target = event.target as Node;
    if (triggerEl?.contains(target) || listEl?.contains(target)) return;
    close();
  }
</script>

<svelte:window
  onmousedown={onWindowPointer}
  onscroll={() => open && close()}
  onresize={() => open && close()}
/>

<div class="relative {wrapperClass}">
  <button
    bind:this={triggerEl}
    type="button"
    {id}
    {disabled}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-label={accessibleName}
    onclick={toggle}
    onkeydown={onKeydown}
    class="border-line bg-surface-2 focus:border-accent flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm outline-none disabled:cursor-not-allowed disabled:opacity-50 {className}"
  >
    <span class="truncate {selected ? '' : 'text-zinc-500'}">{shown}</span>
    <svg
      class="h-4 w-4 shrink-0 text-zinc-400 transition-transform {open ? 'rotate-180' : ''}"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
    >
      <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
    </svg>
  </button>

  {#if open}
    <div
      bind:this={listEl}
      role="listbox"
      tabindex="-1"
      style={menuStyle}
      class="border-line bg-surface-2 fixed z-[60] overflow-y-auto rounded-lg border py-1 text-sm shadow-xl"
    >
      {#each options as opt, i (opt.value)}
        <button
          type="button"
          role="option"
          aria-selected={opt.value === value}
          data-i={i}
          data-active={i === highlight}
          disabled={opt.disabled}
          onclick={() => choose(opt)}
          onmousemove={() => (highlight = i)}
          class="flex w-full items-center gap-2 px-3 py-1.5 text-left disabled:opacity-40 {i ===
          highlight
            ? 'bg-surface-3'
            : ''} {opt.value === value ? 'text-accent-text font-medium' : ''}"
        >
          <span class="truncate">{opt.label}</span>
          {#if opt.value === value}
            <svg
              class="ml-auto h-4 w-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="m5 12 5 5L20 7" />
            </svg>
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>
