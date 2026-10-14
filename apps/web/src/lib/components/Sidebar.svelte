<script lang="ts">
  import { page } from '$app/state';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';

  let { livestreaming = false }: { livestreaming?: boolean } = $props();

  const allItems: { labelKey: MessageKey; href: string; icon: string; ready: boolean }[] = [
    {
      labelKey: 'nav.home',
      href: '/',
      icon: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
      ready: true,
    },
    {
      labelKey: 'nav.shorts',
      href: '/shorts',
      icon: 'M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v8l5-4z',
      ready: true,
    },
    {
      labelKey: 'nav.live',
      href: '/live',
      icon: 'M12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9 9 0 0 0 0 13M18.5 5.5a9 9 0 0 1 0 13',
      ready: true,
    },
    {
      labelKey: 'nav.subscriptions',
      href: '/abos',
      icon: 'M4 6h16M4 10h16M6 14h12l-6 6z',
      ready: true,
    },
    {
      labelKey: 'nav.playlists',
      href: '/playlists',
      icon: 'M4 6h11M4 10h11M4 14h7m3 0 6 3.5L14 21z',
      ready: true,
    },
    {
      labelKey: 'nav.history',
      href: '/verlauf',
      icon: 'M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
      ready: true,
    },
  ];

  // „Live" nur zeigen, wenn Livestreaming instanzweit aktiviert ist
  const items = $derived(allItems.filter((i) => i.href !== '/live' || livestreaming));
</script>

<!-- Immer minimale Leiste — die volle Navigation öffnet der Drawer (Hamburger in der Topbar) -->
<nav
  data-sidebar
  class="border-line bg-surface fixed top-[calc(3.5rem+var(--mt-safe-top))] bottom-0 left-0 z-30 hidden w-20 flex-col gap-1 border-r p-2 sm:flex"
>
  {#each items as item (item.href)}
    {#if item.ready}
      <a
        href={item.href}
        {...swipeFeedLink(item.href)}
        class="flex flex-col items-center gap-1 rounded-xl px-3 py-2.5 text-[10px] {page.url
          .pathname === item.href
          ? 'bg-surface-3 font-semibold'
          : 'hover:bg-surface-2'}"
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
        <span>{t(item.labelKey)}</span>
      </a>
    {:else}
      <span
        class="flex cursor-not-allowed flex-col items-center gap-1 rounded-xl px-3 py-2.5 text-[10px] opacity-40"
        title={t('nav.comingLater')}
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
        <span>{t(item.labelKey)}</span>
      </span>
    {/if}
  {/each}
</nav>
