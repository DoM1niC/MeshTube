<script lang="ts">
  // Mobile Bottom-Navigation (< sm) — Platzhalter, Einträge werden mit den Phasen aktiv
</script>

<nav
  class="border-line bg-surface/95 fixed inset-x-0 bottom-0 z-40 flex h-14 items-center justify-around border-t backdrop-blur sm:hidden"
>
  <a href="/" class="flex flex-col items-center gap-0.5 text-[10px]">
    <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"
      />
    </svg>
    Start
  </a>
  <span class="flex flex-col items-center gap-0.5 text-[10px] opacity-40">
    <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v8l5-4z"
      />
    </svg>
    Shorts
  </span>
  <span class="flex flex-col items-center gap-0.5 text-[10px] opacity-40">
    <svg class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <circle cx="12" cy="12" r="9" />
      <path stroke-linecap="round" d="M12 8v8M8 12h8" />
    </svg>
    Upload
  </span>
  <span class="flex flex-col items-center gap-0.5 text-[10px] opacity-40">
    <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <circle cx="12" cy="8" r="4" />
      <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
    </svg>
    Profil
  </span>
</nav>
