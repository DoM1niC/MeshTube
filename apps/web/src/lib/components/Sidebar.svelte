<script lang="ts">
  import { page } from '$app/state';

  let { collapsed }: { collapsed: boolean } = $props();

  const items = [
    {
      label: 'Start',
      href: '/',
      icon: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
      ready: true,
    },
    {
      label: 'Shorts',
      href: '/shorts',
      icon: 'M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v8l5-4z',
      ready: false,
    },
    {
      label: 'Abos',
      href: '/abos',
      icon: 'M4 6h16M4 10h16M6 14h12l-6 6z',
      ready: false,
    },
    {
      label: 'Verlauf',
      href: '/verlauf',
      icon: 'M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
      ready: false,
    },
  ];
</script>

<nav
  class="border-line bg-surface fixed top-14 bottom-0 left-0 z-30 hidden flex-col gap-1 border-r p-2 transition-[width] sm:flex {collapsed
    ? 'w-20'
    : 'w-60'}"
>
  {#each items as item (item.href)}
    {#if item.ready}
      <a
        href={item.href}
        class="flex items-center gap-5 rounded-xl px-3 py-2.5 text-sm {page.url.pathname ===
        item.href
          ? 'bg-surface-3 font-semibold'
          : 'hover:bg-surface-2'} {collapsed ? 'flex-col gap-1 text-[10px]' : ''}"
      >
        <svg
          class="h-5 w-5 shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
        </svg>
        <span>{item.label}</span>
      </a>
    {:else}
      <span
        class="flex cursor-not-allowed items-center gap-5 rounded-xl px-3 py-2.5 text-sm opacity-40 {collapsed
          ? 'flex-col gap-1 text-[10px]'
          : ''}"
        title="Kommt in einer späteren Phase"
      >
        <svg
          class="h-5 w-5 shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
        </svg>
        <span>{item.label}</span>
      </span>
    {/if}
  {/each}
</nav>
