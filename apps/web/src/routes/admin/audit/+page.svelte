<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';

  let { data } = $props();
</script>

<svelte:head>
  <title>{t('admin.pageTitleAudit')}</title>
</svelte:head>

{#if data.entries.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">{t('admin.noEntriesYet')}</p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each data.entries as entry (entry.id)}
      <div class="border-line bg-surface-2/40 rounded-xl border p-3">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <code class="bg-surface-3 rounded px-1.5 py-0.5 text-xs">{entry.action}</code>
          {#if entry.targetType}
            <span class="text-xs text-zinc-400">
              {entry.targetType}
              {#if entry.targetId}
                <code class="bg-surface-3 rounded px-1.5 py-0.5 text-xs">
                  {entry.targetId.slice(0, 8)}…
                </code>
              {/if}
            </span>
          {/if}
        </div>
        {#if entry.detail}
          <p class="mt-1.5 text-sm break-words text-zinc-300">{entry.detail}</p>
        {/if}
        <p class="mt-1.5 text-xs text-zinc-500">
          {entry.actorEmail} · {new Date(entry.createdAt).toLocaleString('de-DE')}
        </p>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full min-w-[720px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <th class="px-4 py-3">{t('admin.timeCol')}</th>
          <th class="px-4 py-3">{t('admin.actorCol')}</th>
          <th class="px-4 py-3">{t('admin.actionCol')}</th>
          <th class="px-4 py-3">{t('admin.targetCol')}</th>
          <th class="px-4 py-3">{t('admin.detailCol')}</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each data.entries as entry (entry.id)}
          <tr class="hover:bg-surface-2/50">
            <td class="px-4 py-3 whitespace-nowrap text-zinc-400">
              {new Date(entry.createdAt).toLocaleString('de-DE')}
            </td>
            <td class="px-4 py-3">{entry.actorEmail}</td>
            <td class="px-4 py-3">
              <code class="bg-surface-3 rounded px-1.5 py-0.5 text-xs">{entry.action}</code>
            </td>
            <td class="px-4 py-3 text-zinc-400">
              {#if entry.targetType}
                {entry.targetType}
                {#if entry.targetId}
                  <code class="bg-surface-3 rounded px-1.5 py-0.5 text-xs">
                    {entry.targetId.slice(0, 8)}…
                  </code>
                {/if}
              {:else}
                —
              {/if}
            </td>
            <td class="px-4 py-3 text-zinc-400">{entry.detail ?? '—'}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
