<script lang="ts">
  import { page } from '$app/state';

  let { children } = $props();

  const tabs = [
    { href: '/admin', label: 'Übersicht' },
    { href: '/admin/settings', label: 'Einstellungen' },
    { href: '/admin/users', label: 'Nutzer' },
    { href: '/admin/videos', label: 'Videos' },
    { href: '/admin/channels', label: 'Kanäle' },
    { href: '/admin/runners', label: 'Runner' },
    { href: '/admin/audit', label: 'Audit-Log' },
  ];
</script>

<div class="mx-auto max-w-6xl">
  <h1 class="mb-4 text-2xl font-bold">Administration</h1>
  <nav class="border-line mb-6 flex flex-wrap gap-4 border-b text-sm font-medium">
    {#each tabs as tab (tab.href)}
      <a
        href={tab.href}
        class="-mb-px border-b-2 pb-2 transition-colors {page.url.pathname === tab.href
          ? 'border-accent text-zinc-100'
          : 'border-transparent text-zinc-400 hover:text-zinc-100'}"
      >
        {tab.label}
      </a>
    {/each}
  </nav>
  {@render children()}
</div>
