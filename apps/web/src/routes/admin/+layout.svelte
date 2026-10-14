<script lang="ts">
  import { page } from '$app/state';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';

  let { children, data } = $props();

  // adminOnly-Tabs sind Verwaltung — Moderatoren sehen nur Moderation
  const tabs: { href: string; labelKey: MessageKey; adminOnly?: boolean }[] = [
    { href: '/admin', labelKey: 'admin.overview' },
    { href: '/admin/storage', labelKey: 'admin.storage', adminOnly: true },
    { href: '/admin/settings', labelKey: 'admin.settings', adminOnly: true },
    { href: '/admin/users', labelKey: 'admin.users' },
    { href: '/admin/videos', labelKey: 'admin.videos' },
    { href: '/admin/channels', labelKey: 'admin.channels' },
    { href: '/admin/categories', labelKey: 'admin.categories', adminOnly: true },
    { href: '/admin/federation', labelKey: 'admin.federation', adminOnly: true },
    { href: '/admin/reports', labelKey: 'admin.reports' },
    { href: '/admin/live', labelKey: 'nav.live' },
    { href: '/admin/emotes', labelKey: 'admin.emotes', adminOnly: true },
    { href: '/admin/runners', labelKey: 'admin.runners', adminOnly: true },
    { href: '/admin/audit', labelKey: 'admin.auditLog' },
  ];
  const isAdmin = $derived(data.user?.role === 'admin');
  const visibleTabs = $derived(tabs.filter((tab) => isAdmin || !tab.adminOnly));
</script>

<div class="mx-auto max-w-6xl">
  <h1 class="mb-4 text-2xl font-bold">
    {isAdmin ? t('admin.titleAdmin') : t('admin.titleModeration')}
  </h1>
  <nav class="border-line mb-6 flex flex-wrap gap-4 border-b text-sm font-medium">
    {#each visibleTabs as tab (tab.href)}
      <a
        href={tab.href}
        class="-mb-px flex items-center gap-1.5 border-b-2 pb-2 transition-colors {page.url
          .pathname === tab.href
          ? 'border-accent text-zinc-100'
          : 'border-transparent text-zinc-400 hover:text-zinc-100'}"
      >
        {t(tab.labelKey)}
        {#if tab.href === '/admin/reports' && data.openReports > 0}
          <span
            class="rounded-full bg-red-500/20 px-1.5 py-0.5 text-xs font-semibold text-red-400 tabular-nums"
          >
            {data.openReports}
          </span>
        {/if}
      </a>
    {/each}
  </nav>
  {@render children()}
</div>
