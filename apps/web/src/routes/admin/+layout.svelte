<script lang="ts">
  import { page } from '$app/state';

  let { children, data } = $props();

  // adminOnly-Tabs sind Verwaltung — Moderatoren sehen nur Moderation
  const tabs = [
    { href: '/admin', label: 'Übersicht' },
    { href: '/admin/analytics', label: 'Analytics', adminOnly: true },
    { href: '/admin/settings', label: 'Einstellungen', adminOnly: true },
    { href: '/admin/users', label: 'Nutzer' },
    { href: '/admin/videos', label: 'Videos' },
    { href: '/admin/channels', label: 'Kanäle' },
    { href: '/admin/categories', label: 'Kategorien', adminOnly: true },
    { href: '/admin/reports', label: 'Meldungen' },
    { href: '/admin/live', label: 'Live' },
    { href: '/admin/emotes', label: 'Emotes', adminOnly: true },
    { href: '/admin/runners', label: 'Runner', adminOnly: true },
    { href: '/admin/audit', label: 'Audit-Log' },
  ];
  const isAdmin = $derived(data.user?.role === 'admin');
  const visibleTabs = $derived(tabs.filter((tab) => isAdmin || !tab.adminOnly));
</script>

<div class="mx-auto max-w-6xl">
  <h1 class="mb-4 text-2xl font-bold">{isAdmin ? 'Administration' : 'Moderation'}</h1>
  <nav class="border-line mb-6 flex flex-wrap gap-4 border-b text-sm font-medium">
    {#each visibleTabs as tab (tab.href)}
      <a
        href={tab.href}
        class="-mb-px flex items-center gap-1.5 border-b-2 pb-2 transition-colors {page.url
          .pathname === tab.href
          ? 'border-accent text-zinc-100'
          : 'border-transparent text-zinc-400 hover:text-zinc-100'}"
      >
        {tab.label}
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
