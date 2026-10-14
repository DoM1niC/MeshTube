<script lang="ts">
  // Overlay für Videokarten mit sensiblem Inhalt: legt sich über das Thumbnail
  // (Container muss `relative` sein). Richtlinie „Verschwimmen" → backdrop-blur
  // über der Vorschau, „Warnung" → nur dezentes Badge. „Verstecken" filtert der
  // Server; „Zeigen" rendert nichts.
  import { t } from '#lib/i18n/index.svelte.ts';
  import { cardView, SENSITIVE_TYPE_LABELS, type SensitiveType } from '#lib/sensitive.svelte.ts';

  let { type = null }: { type?: SensitiveType | null } = $props();

  const view = $derived(cardView(type));
  const label = $derived(type ? t(SENSITIVE_TYPE_LABELS[type]) : '');
</script>

{#if view === 'blur'}
  <div
    class="absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] bg-black/30 backdrop-blur-2xl"
  >
    <span
      class="flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs font-semibold text-white"
    >
      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M3 3l18 18M10.6 10.7a2.5 2.5 0 0 0 3.5 3.5M7.4 7.5C5.2 8.8 3.8 10.7 3 12c1.6 2.6 4.8 6 9 6 1.4 0 2.7-.4 3.9-1M10 6.2c.6-.13 1.3-.2 2-.2 4.2 0 7.4 3.4 9 6-.4.7-1 1.5-1.7 2.3"
        />
      </svg>
      {label}
    </span>
  </div>
{:else if view === 'warn'}
  <span
    class="absolute bottom-1.5 left-1.5 z-10 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300"
  >
    {label}
  </span>
{/if}
