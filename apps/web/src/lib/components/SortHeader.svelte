<script lang="ts">
  // Klickbarer Tabellen-Header mit Sortier-Pfeil (auf/ab). Sortierung läuft
  // server-seitig (gilt über den ganzen Datensatz, nicht nur die geladene Seite).
  let {
    label,
    column,
    sort,
    dir,
    onSort,
    align = 'left',
    class: className = '',
  }: {
    label: string;
    column: string;
    sort: string;
    dir: 'asc' | 'desc';
    onSort: (column: string) => void;
    align?: 'left' | 'right';
    /** z. B. „hidden xl:table-cell", um Sekundärspalten schmal auszublenden */
    class?: string;
  } = $props();

  const active = $derived(sort === column);
</script>

<th class="px-4 py-3 {align === 'right' ? 'text-right' : ''} {className}">
  <button
    type="button"
    onclick={() => onSort(column)}
    class="group inline-flex items-center gap-1 uppercase transition-colors hover:text-zinc-200 {active
      ? 'text-zinc-200'
      : ''} {align === 'right' ? 'flex-row-reverse' : ''}"
  >
    {label}
    <svg
      class="h-3 w-3 shrink-0 transition-opacity {active
        ? 'opacity-100'
        : 'opacity-0 group-hover:opacity-40'}"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.5"
    >
      {#if active && dir === 'asc'}
        <path stroke-linecap="round" stroke-linejoin="round" d="m6 15 6-6 6 6" />
      {:else}
        <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
      {/if}
    </svg>
  </button>
</th>
