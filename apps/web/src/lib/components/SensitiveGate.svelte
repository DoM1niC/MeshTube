<script lang="ts">
  // Warnschirm vor der Wiedergabe sensibler Videos (Richtlinien hide/blur/warn).
  // Legt sich über den Player-Bereich (Eltern-Container muss `relative` sein)
  // und blockt Interaktion, bis der Zuschauer bestätigt.
  import { SENSITIVE_TYPE_LABELS, type SensitiveType } from '$lib/sensitive.svelte';

  let {
    type,
    onConfirm,
  }: {
    type: SensitiveType;
    onConfirm: () => void;
  } = $props();
</script>

<div
  class="absolute inset-0 z-30 flex items-center justify-center rounded-[inherit] bg-black/80 backdrop-blur-2xl"
>
  <div class="max-w-sm px-6 text-center text-white">
    <svg
      class="mx-auto h-10 w-10 text-amber-400"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"
      />
    </svg>
    <p class="mt-3 font-semibold">{SENSITIVE_TYPE_LABELS[type]}</p>
    <p class="mt-1 text-sm text-zinc-300">
      Dieses Video wurde als sensibel markiert und kann verstörende oder nicht
      jugendfreie Inhalte enthalten.
    </p>
    <button
      type="button"
      onclick={onConfirm}
      class="bg-accent hover:bg-accent-hover mt-4 rounded-full px-5 py-2 text-sm font-semibold text-white transition-colors"
    >
      Trotzdem ansehen
    </button>
  </div>
</div>
