<script lang="ts">
  let { data } = $props();
</script>

<svelte:head>
  <title>Admin: Audit-Log — MeshTube</title>
</svelte:head>

{#if data.entries.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">Noch keine Einträge</p>
  </div>
{:else}
  <div class="border-line overflow-x-auto rounded-xl border">
    <table class="w-full min-w-[720px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <th class="px-4 py-3">Zeitpunkt</th>
          <th class="px-4 py-3">Akteur</th>
          <th class="px-4 py-3">Aktion</th>
          <th class="px-4 py-3">Ziel</th>
          <th class="px-4 py-3">Detail</th>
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
