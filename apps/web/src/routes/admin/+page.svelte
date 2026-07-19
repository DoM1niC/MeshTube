<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';

  let { data } = $props();

  const cards = $derived(
    data.stats
      ? [
          { label: t('admin.users'), value: data.stats.users },
          { label: t('admin.videos'), value: data.stats.videos },
          { label: t('admin.channels'), value: data.stats.channels },
          { label: t('admin.pendingJobs'), value: data.stats.pendingJobs },
          {
            label: t('admin.runnersOnline'),
            value: `${data.stats.runnersOnline} / ${data.stats.runners}`,
          },
        ]
      : [],
  );
</script>

<svelte:head>
  <title>{t('admin.pageTitle')}</title>
</svelte:head>

<div class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
  {#each cards as card (card.label)}
    <div class="border-line bg-surface-2 rounded-2xl border p-5">
      <p class="text-2xl font-bold">{card.value}</p>
      <p class="mt-1 text-sm text-zinc-400">{card.label}</p>
    </div>
  {/each}
</div>
