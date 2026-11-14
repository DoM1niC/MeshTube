<script lang="ts">
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { goto, invalidate, refreshAll } from '$app/navigation';
  import { formatRelativeTime, formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';

  let { data } = $props();

  type StreamRow = (typeof data.streams)[number];

  // Kontextmenü/Bottom-Sheet je Live-Stream (Rechtsklick/Langdruck).
  function menuItems(stream: StreamRow): CommentMenuItem[] {
    return [
      {
        key: 'open',
        label: t('menu.open'),
        icon: 'open',
        onSelect: () => void goto(`/live/@${stream.channel.handle}`),
      },
      {
        key: 'end',
        label: t('admin.end'),
        icon: 'stop',
        danger: true,
        onSelect: () => void killStream(stream.channel.id, stream.channel.name),
      },
    ];
  }

  // Live-Übersicht periodisch aktualisieren — nur die Liste: refreshAll lüde
  // alle 8 s auch Konto, Instanz-Konfiguration und Admin-Statistik neu
  $effect(() => {
    return pollWhileVisible(() => void invalidate('app:admin-live'), 8000);
  });

  async function killStream(channelId: string, name: string) {
    const ok = await confirmDialog({
      title: t('admin.killStreamTitle'),
      message: t('admin.killStreamMessage', { name }),
      confirmLabel: t('admin.end'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/live/${channelId}/kill`, { method: 'POST' }).catch(
      () => null,
    );
    if (res?.ok) toast(t('admin.streamEnded'), 'success');
    else toast(t('admin.endFailed'), 'error');
    await refreshAll();
  }
</script>

<svelte:head>
  <title>{pageTitle(t('admin.pageTitleLive'))}</title>
</svelte:head>

{#if data.streams.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">{t('admin.noActiveStreams')}</p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each data.streams as stream (stream.id)}
      <div
        class="border-line bg-surface-2/40 rounded-xl border p-3"
        data-menu-toggle="context"
        use:pressMenu={{
          onOpen: (e) =>
            toggleActionMenu({
              key: stream.id,
              title: stream.channel.name,
              items: menuItems(stream),
              x: e.x,
              y: e.y,
              variant: e.variant,
            }),
        }}
      >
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
          {t('admin.viewersCount', { n: formatViews(stream.viewers) })}
          {#if stream.startedAt}
            · {t('admin.sinceTime', { time: formatRelativeTime(stream.startedAt) })}
          {/if}
        </p>
        <div class="mt-2 flex justify-end">
          <RowMenuButton
            menuKey={stream.channel.id}
            title={stream.channel.name}
            items={() => menuItems(stream)}
          />
        </div>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full min-w-[640px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <th class="px-4 py-3">{t('admin.channelCol')}</th>
          <th class="px-4 py-3">{t('admin.titleCol')}</th>
          <th class="px-4 py-3">{t('admin.viewersCol')}</th>
          <th class="px-4 py-3">{t('admin.sinceCol')}</th>
          <th class="px-4 py-3 text-right">{t('admin.actionsCol')}</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each data.streams as stream (stream.id)}
          <tr
            class="hover:bg-surface-2/50"
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) =>
                toggleActionMenu({
                  key: stream.id,
                  title: stream.channel.name,
                  items: menuItems(stream),
                  x: e.x,
                  y: e.y,
                  variant: e.variant,
                }),
            }}
          >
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
              <div class="flex justify-end">
                <RowMenuButton
                  menuKey={stream.channel.id}
                  title={stream.channel.name}
                  items={() => menuItems(stream)}
                />
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
