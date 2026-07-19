<script lang="ts">
  // Eingabefeld für Speicherkontingente (PeerTube-Stil): formatiert Bytes
  // menschenlesbar, akzeptiert „5 GB"/„500 MB"/„1,5 T" (Zahl ohne Einheit = GB)
  // und hat einen ∞-Button für „unbegrenzt" (-1). Speichert bei Enter/Blur.
  import { formatBytes, parseBytes } from '$lib/format';
  import { tooltip } from '$lib/tooltip';
  import { toast } from '$lib/ui.svelte';

  let {
    value,
    onchange,
    disabled = false,
    label = 'Kontingent',
  }: {
    value: number;
    /** neues Kontingent in Bytes (-1 = unbegrenzt); nur bei echter Änderung */
    onchange: (next: number) => void;
    disabled?: boolean;
    label?: string;
  } = $props();

  // Schreibbares $derived: extern geänderter Wert zieht die Anzeige nach,
  // Tippen überschreibt lokal bis zum Commit
  let text = $derived(formatBytes(value));

  function commit() {
    const parsed = parseBytes(text);
    if (parsed === null) {
      toast('Ungültige Größe — z. B. „5 GB", „500 MB" oder „∞".', 'error');
      text = formatBytes(value);
      return;
    }
    if (parsed !== value) onchange(parsed);
    else text = formatBytes(value);
  }
</script>

<span class="inline-flex items-stretch">
  <input
    type="text"
    bind:value={text}
    {disabled}
    onblur={commit}
    onkeydown={(e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        (e.currentTarget as HTMLInputElement).blur();
      } else if (e.key === 'Escape') {
        text = formatBytes(value);
        (e.currentTarget as HTMLInputElement).blur();
      }
    }}
    aria-label={label}
    class="border-line bg-surface-2 focus:border-accent w-24 rounded-l-md border px-2 py-1 text-right text-xs tabular-nums outline-none disabled:opacity-50"
  />
  <button
    type="button"
    {disabled}
    onclick={() => {
      if (value !== -1) onchange(-1);
    }}
    use:tooltip={'Unbegrenzt'}
    aria-label="{label}: unbegrenzt"
    class="border-line rounded-r-md border border-l-0 px-1.5 text-xs transition-colors disabled:opacity-50 {value ===
    -1
      ? 'bg-accent/20 text-accent'
      : 'bg-surface-3 hover:bg-line text-zinc-400'}"
  >
    ∞
  </button>
</span>
