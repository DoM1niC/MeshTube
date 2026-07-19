<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { invalidateAll } from '$app/navigation';
  import { formatRelativeTime, formatViews } from '$lib/format';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  let { data } = $props();

  // Live-Übersicht periodisch aktualisieren
  $effect(() => {
    const timer = setInterval(() => void invalidateAll(), 8000);
    return () => clearInterval(timer);
  });

  async function killStream(channelId: string, name: string) {
    const ok = await confirmDialog({
      title: 'Stream beenden?',
      message: `Der laufende Stream von „${name}" wird sofort getrennt.`,
      confirmLabel: 'Beenden',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/live/${channelId}/kill`, { method: 'POST' });
    if (res.ok) toast('Stream beendet.', 'success');
    else toast('Beenden fehlgeschlagen.', 'error');
    await invalidateAll();
  }
</script>

<svelte:head>
  <title>Admin: Live — MeshTube</title>
</svelte:head>

{#if data.streams.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">Aktuell keine laufenden Streams.</p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each data.streams as stream (stream.id)}
      <div class="border-line bg-surface-2/40 rounded-xl border p-3">
        <a href="/live/@{stream.channel.handle}" class="flex items-center gap-3">
          <div class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full">
            {#if stream.channel.avatarUrl}
              <img
                src={resolveUrl(stream.channel.avatarUrl)}
                alt=""
                class="h-full w-full object-cover"
              />
            {/if}
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium">{stream.channel.name}</p>
            {#if stream.title}
              <p class="truncate text-xs text-zinc-500">{stream.title}</p>
            {/if}
          </div>
        </a>
        <p class="mt-2 text-xs text-zinc-400">
          {formatViews(stream.viewers)} Zuschauer
          {#if stream.startedAt}
            · seit {formatRelativeTime(stream.startedAt)}
          {/if}
        </p>
        <button
          onclick={() => killStream(stream.channel.id, stream.channel.name)}
          class="mt-2 text-sm font-medium text-red-400"
        >
          Beenden
        </button>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full min-w-[640px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <th class="px-4 py-3">Kanal</th>
          <th class="px-4 py-3">Titel</th>
          <th class="px-4 py-3">Zuschauer</th>
          <th class="px-4 py-3">Seit</th>
          <th class="px-4 py-3 text-right">Aktionen</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each data.streams as stream (stream.id)}
          <tr class="hover:bg-surface-2/50">
            <td class="px-4 py-3">
              <a href="/live/@{stream.channel.handle}" class="flex items-center gap-3">
                <div class="bg-surface-3 h-8 w-8 shrink-0 overflow-hidden rounded-full">
                  {#if stream.channel.avatarUrl}
                    <img
                      src={resolveUrl(stream.channel.avatarUrl)}
                      alt=""
                      class="h-full w-full object-cover"
                    />
                  {/if}
                </div>
                <span class="font-medium">{stream.channel.name}</span>
              </a>
            </td>
            <td class="px-4 py-3 text-zinc-400">{stream.title}</td>
            <td class="px-4 py-3 tabular-nums">{formatViews(stream.viewers)}</td>
            <td class="px-4 py-3 text-zinc-400">
              {stream.startedAt ? formatRelativeTime(stream.startedAt) : '—'}
            </td>
            <td class="px-4 py-3 text-right">
              <button
                onclick={() => killStream(stream.channel.id, stream.channel.name)}
                class="text-sm text-red-400 hover:underline"
              >
                Beenden
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
