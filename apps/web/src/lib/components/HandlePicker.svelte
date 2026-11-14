<script lang="ts">
  // Eingabefeld für einen Kanal-Handle mit Vorschlagsliste.
  //
  // Warum als eigene Komponente: Ohne Vorschläge muss der Handle exakt geraten
  // werden — bekannt ist einem aber meist nur der Anzeigename. Dieselbe
  // Eingabe gibt es an mehreren Stellen (Mit-Streamer, Chat-Moderatoren,
  // Kanal-Bearbeiter); dreimal dieselbe Entprellung samt Dropdown wäre dreimal
  // dieselbe Fehlerquelle.
  //
  // Quelle ist `/mentions/suggest` (Handle-Präfix ODER Name enthält).
  // Föderierte Treffer fallen raus: Ein fremder Kanal kann hier weder
  // moderieren noch mitstreamen.
  import { apiFetch, resolveUrl } from '#lib/api.ts';

  interface Suggestion {
    kind: 'channel' | 'remote';
    name: string;
    handle: string;
    avatarUrl: string | null;
  }

  let {
    value = $bindable(''),
    placeholder = '@handle',
    exclude = [],
    onPick,
    class:
      inputClass = 'border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none',
  }: {
    value?: string;
    placeholder?: string;
    /** bereits vergebene Handles — erscheinen nicht in den Vorschlägen */
    exclude?: string[];
    /** Auswahl per Klick; ohne Callback wird nur das Feld gefüllt */
    onPick?: (handle: string) => void;
    class?: string;
  } = $props();

  let suggestions = $state<Suggestion[]>([]);
  let open = $state(false);
  let inputEl = $state<HTMLInputElement>();
  // Eben per Klick gewählter Handle: Für ihn nicht gleich wieder suchen
  let picked: string | null = null;

  const excluded = $derived(new Set(exclude));

  $effect(() => {
    const q = value.trim().replace(/^@/, '');
    // Gilt nur, solange der gewählte Handle unverändert im Feld steht
    if (q !== picked) picked = null;
    if (q.length < 2 || picked !== null) {
      suggestions = [];
      return;
    }
    // Eine Antwort auf eine ÜBERHOLTE Eingabe verwerfen: Sonst klappte die
    // Liste nach dem Auswählen (Feld inzwischen geleert) von selbst wieder auf.
    let cancelled = false;
    // Entprellen: jede Taste eine Abfrage wäre bei einer Kanalliste teuer.
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/v1/mentions/suggest?q=${encodeURIComponent(q)}`);
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as { items: Suggestion[] };
        if (cancelled) return;
        suggestions = body.items.filter(
          (item) => item.kind === 'channel' && !excluded.has(item.handle),
        );
        // Nur solange das Feld den Fokus hat — sonst schlösse sie niemand mehr
        open = suggestions.length > 0 && document.activeElement === inputEl;
      } catch {
        /* Instanz kurz nicht erreichbar */
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  function pick(item: Suggestion) {
    picked = item.handle;
    value = item.handle;
    open = false;
    suggestions = [];
    onPick?.(item.handle);
  }
</script>

<div class="relative min-w-0 flex-1">
  <input
    bind:this={inputEl}
    bind:value
    {placeholder}
    autocomplete="off"
    onfocus={() => (open = suggestions.length > 0)}
    onblur={() => setTimeout(() => (open = false), 150)}
    class={inputClass}
  />
  {#if open && suggestions.length > 0}
    <!-- Der Klick auf einen Vorschlag käme nach dem blur nicht mehr an —
         deshalb die kurze Verzögerung beim Schließen statt eines Klick-Fängers. -->
    <div
      class="border-line bg-surface-2 absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border shadow-xl"
    >
      {#each suggestions as item (item.handle)}
        <button
          type="button"
          onclick={() => pick(item)}
          class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
        >
          {#if item.avatarUrl}
            <img
              src={resolveUrl(item.avatarUrl)}
              alt=""
              class="h-6 w-6 shrink-0 rounded-full object-cover"
            />
          {:else}
            <span
              class="from-accent flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-[10px] font-bold text-white"
            >
              {item.name.slice(0, 1).toUpperCase()}
            </span>
          {/if}
          <span class="min-w-0 flex-1 truncate">{item.name}</span>
          <span class="shrink-0 text-xs text-zinc-500">@{item.handle}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>
