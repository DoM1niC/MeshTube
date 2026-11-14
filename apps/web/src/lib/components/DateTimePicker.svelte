<script lang="ts">
  /* eslint-disable svelte/prefer-svelte-reactivity -- Dates sind hier lokale Wegwerf-Werte, kein reaktiver State */
  // Eigener Datum/Zeit-Picker im MeshTube-Theme (der native Browser-Popup
  // lässt sich nicht stylen). value-Format: "YYYY-MM-DDTHH:mm" (lokal).
  import { fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import Select from '#lib/components/Select.svelte';
  import { intlLocale } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  let { value = $bindable('') }: { value?: string } = $props();

  // Wochentage in der Oberflächensprache, Woche beginnt Montag (1.1.2024 war
  // ein Montag). „Mo." → „Mo": Die Spalten sind schmal.
  const WEEKDAYS = $derived(
    Array.from({ length: 7 }, (_, i) =>
      new Date(2024, 0, 1 + i)
        .toLocaleDateString(intlLocale(), { weekday: 'short' })
        .replace(/\.$/, ''),
    ),
  );

  const initial = value ? new Date(value) : new Date();
  let open = $state(false);
  let openUpwards = $state(false);
  let triggerEl: HTMLButtonElement | undefined = $state();

  const PANEL_HEIGHT = 430;
  function toggle() {
    if (!open && triggerEl) {
      // Nach oben öffnen, wenn unten nicht genug Platz im Viewport ist
      const rect = triggerEl.getBoundingClientRect();
      openUpwards = window.innerHeight - rect.bottom < PANEL_HEIGHT && rect.top > PANEL_HEIGHT;
    }
    open = !open;
  }
  // Zurück-Geste/-Taste schließt den Kalender, statt die Seite zu verlassen
  $effect(() => {
    if (open) return registerDismiss(() => (open = false));
  });
  let viewYear = $state(initial.getFullYear());
  let viewMonth = $state(initial.getMonth());
  let hour = $state(value ? initial.getHours() : 19);
  let minute = $state(value ? initial.getMinutes() : 0);

  const selected = $derived(value ? new Date(value) : null);

  function pad(n: number): string {
    return String(n).padStart(2, '0');
  }

  function apply(day: Date | null) {
    const base = day ?? selected ?? new Date();
    value = `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}T${pad(hour)}:${pad(minute)}`;
  }

  const grid = $derived.by(() => {
    const first = new Date(viewYear, viewMonth, 1);
    const offset = (first.getDay() + 6) % 7; // Woche beginnt Montag
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<Date | null> = Array.from({ length: offset }, () => null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(viewYear, viewMonth, d));
    return cells;
  });

  function isPastDay(day: Date): boolean {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return day < today;
  }

  function isSelectedDay(day: Date): boolean {
    return (
      selected !== null &&
      day.getFullYear() === selected.getFullYear() &&
      day.getMonth() === selected.getMonth() &&
      day.getDate() === selected.getDate()
    );
  }

  function shiftMonth(delta: number) {
    const d = new Date(viewYear, viewMonth + delta, 1);
    viewYear = d.getFullYear();
    viewMonth = d.getMonth();
  }

  const display = $derived(
    selected
      ? selected.toLocaleString(intlLocale(), { dateStyle: 'medium', timeStyle: 'short' }) +
          t('picker.timeSuffix')
      : t('picker.chooseDateTime'),
  );
</script>

<div class="relative inline-block">
  <button
    bind:this={triggerEl}
    type="button"
    onclick={toggle}
    class="border-line bg-surface hover:border-accent flex items-center gap-2 rounded-lg border px-3 py-2 text-sm"
  >
    <svg
      class="h-4 w-4 text-zinc-400"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path stroke-linecap="round" d="M8 3v4m8-4v4M3 10h18" />
    </svg>
    <span class={selected ? '' : 'text-zinc-500'}>{display}</span>
  </button>

  {#if open}
    <button
      type="button"
      class="fixed inset-0 z-40 cursor-default"
      onclick={() => (open = false)}
      aria-label={t('picker.close')}
      tabindex="-1"
    ></button>
    <div
      transition:fly={{ y: openUpwards ? 6 : -6, duration: 150, easing: quintOut }}
      class="border-line bg-surface-2 absolute z-50 w-72 rounded-xl border p-3 shadow-2xl {openUpwards
        ? 'bottom-full mb-2'
        : 'top-full mt-2'}"
    >
      <div class="mb-2 flex items-center justify-between">
        <button
          type="button"
          onclick={() => shiftMonth(-1)}
          class="hover:bg-surface-3 rounded-lg p-1.5"
          aria-label={t('picker.prevMonth')}
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="m15 6-6 6 6 6" />
          </svg>
        </button>
        <span class="text-sm font-semibold">
          {new Date(viewYear, viewMonth, 1).toLocaleDateString(intlLocale(), {
            month: 'long',
            year: 'numeric',
          })}
        </span>
        <button
          type="button"
          onclick={() => shiftMonth(1)}
          class="hover:bg-surface-3 rounded-lg p-1.5"
          aria-label={t('picker.nextMonth')}
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="m9 6 6 6-6 6" />
          </svg>
        </button>
      </div>

      <div class="mb-1 grid grid-cols-7 text-center text-[11px] font-medium text-zinc-500">
        {#each WEEKDAYS as day (day)}<span class="py-1">{day}</span>{/each}
      </div>
      <div class="grid grid-cols-7 gap-0.5 text-center text-sm">
        {#each grid as day, index (index)}
          {#if day}
            <button
              type="button"
              disabled={isPastDay(day)}
              onclick={() => apply(day)}
              class="rounded-lg py-1.5 transition-colors disabled:opacity-30 {isSelectedDay(day)
                ? 'bg-accent font-semibold text-white'
                : 'hover:bg-surface-3'}"
            >
              {day.getDate()}
            </button>
          {:else}
            <span></span>
          {/if}
        {/each}
      </div>

      <div class="border-line mt-3 flex items-center gap-2 border-t pt-3">
        <svg
          class="h-4 w-4 text-zinc-400"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <circle cx="12" cy="12" r="9" />
          <path stroke-linecap="round" d="M12 7v5l3 2" />
        </svg>
        <Select
          value={String(hour)}
          options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: pad(h) }))}
          onChange={(v) => {
            hour = Number(v);
            apply(null);
          }}
          class="py-1.5"
        />
        <span class="text-zinc-500">:</span>
        <Select
          value={String(minute)}
          options={[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => ({
            value: String(m),
            label: pad(m),
          }))}
          onChange={(v) => {
            minute = Number(v);
            apply(null);
          }}
          class="py-1.5"
        />
        <span class="text-xs text-zinc-500">{t('picker.time')}</span>
        <button
          type="button"
          onclick={() => (open = false)}
          class="bg-accent hover:bg-accent-hover ml-auto rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
        >
          {t('picker.done')}
        </button>
      </div>
    </div>
  {/if}
</div>
