<script lang="ts">
  // Symbol „Auf dem Fernseher abspielen": Bildschirm mit Funkwellen in der
  // Ecke; verbunden zusätzlich mit gefüllter Fläche (wie das bekannte
  // Cast-Symbol, damit es ohne Beschriftung wiedererkannt wird).
  let { connected = false, class: className = 'h-5 w-5' }: { connected?: boolean; class?: string } =
    $props();
</script>

<svg
  class={className}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d="M3 8V6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-6" />
  <path d="M3 12a7 7 0 0 1 7 7" />
  <path d="M3 16a3 3 0 0 1 3 3" />
  <path d="M3 19h.01" />
  {#if connected}
    <rect x="10" y="8.5" width="7.5" height="6" rx="0.8" fill="currentColor" stroke="none" />
  {/if}
</svg>
