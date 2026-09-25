<script lang="ts">
  // Symbol für „Gemeinsam ansehen" (Watch Party): zwei Personen vor einem Bildschirm.
  let { class: className = 'h-5 w-5' }: { class?: string } = $props();
</script>

<svg
  class={className}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.8"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <circle cx="9" cy="8" r="3.2" />
  <path d="M3 19.5c0-3.3 2.7-5.3 6-5.3s6 2 6 5.3" />
  <path d="M15.5 5.2a3 3 0 0 1 0 5.7" />
  <path d="M17.5 14.6c2.1.6 3.5 2.3 3.5 4.9" />
</svg>
