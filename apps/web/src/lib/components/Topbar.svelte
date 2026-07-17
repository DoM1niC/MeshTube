<script lang="ts">
  let { onToggleSidebar }: { onToggleSidebar: () => void } = $props();
</script>

<header
  class="border-line bg-surface/95 fixed inset-x-0 top-0 z-40 flex h-14 items-center gap-4 border-b px-4 backdrop-blur"
>
  <div class="flex items-center gap-2">
    <button
      onclick={onToggleSidebar}
      class="hover:bg-surface-3 hidden rounded-full p-2 sm:block"
      aria-label="Menü umschalten"
    >
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" d="M4 6h16M4 12h16M4 18h16" />
      </svg>
    </button>
    <a href="/" class="flex items-center gap-2 text-lg font-bold tracking-tight">
      <span class="bg-accent flex h-7 w-7 items-center justify-center rounded-lg">
        <svg class="h-4 w-4 text-white" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </span>
      MeshTube
    </a>
  </div>

  <search class="mx-auto hidden w-full max-w-xl sm:flex">
    <input
      type="search"
      placeholder="Suchen"
      class="border-line bg-surface-2 focus:border-accent w-full rounded-l-full border px-4 py-1.5 text-sm outline-none"
    />
    <button
      class="border-line bg-surface-3 hover:bg-line rounded-r-full border border-l-0 px-4"
      aria-label="Suchen"
    >
      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="11" cy="11" r="7" />
        <path stroke-linecap="round" d="m20 20-3.5-3.5" />
      </svg>
    </button>
  </search>

  <div class="ml-auto flex items-center gap-3 sm:ml-0">
    <button
      class="bg-surface-3 hover:bg-accent hidden items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium transition-colors sm:flex"
    >
      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" d="M12 5v14M5 12h14" />
      </svg>
      Upload
    </button>
    <div
      class="from-accent h-8 w-8 rounded-full bg-gradient-to-br to-purple-600"
      title="Nicht angemeldet — Login kommt in Phase 1"
    ></div>
  </div>
</header>
