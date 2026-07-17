<script lang="ts">
  let { data } = $props();

  const cards = $derived(
    data.stats
      ? [
          { label: 'Nutzer', value: data.stats.users },
          { label: 'Videos', value: data.stats.videos },
          { label: 'Kanäle', value: data.stats.channels },
          { label: 'Jobs in Warteschlange', value: data.stats.pendingJobs },
          {
            label: 'Runner online',
            value: `${data.stats.runnersOnline} / ${data.stats.runners}`,
          },
        ]
      : [],
  );
</script>

<svelte:head>
  <title>Admin — MeshTube</title>
</svelte:head>

<div class="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
  {#each cards as card (card.label)}
    <div class="border-line bg-surface-2 rounded-2xl border p-5">
      <p class="text-2xl font-bold">{card.value}</p>
      <p class="mt-1 text-sm text-zinc-400">{card.label}</p>
    </div>
  {/each}
</div>
