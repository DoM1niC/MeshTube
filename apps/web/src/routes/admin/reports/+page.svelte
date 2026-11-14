<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import { goto, refreshAll } from '$app/navigation';
  import { formatRelativeTime } from '#lib/format.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { reportReasonLabel } from '#lib/reports.ts';
  import { confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import type { ReportStatus } from '@meshtube/shared';
  import type { AdminReportGroup } from './+page';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let { data } = $props();

  // Kontextmenü/Bottom-Sheet je Meldungsgruppe (Rechtsklick/Langdruck).
  function menuItems(group: AdminReportGroup): CommentMenuItem[] {
    const list: CommentMenuItem[] = [
      {
        key: 'open',
        label: t('menu.open'),
        icon: 'open',
        onSelect: () => void goto(`/watch/${group.video.id}`),
      },
    ];
    if (group.openCount > 0) {
      list.push(
        {
          key: 'resolve',
          label: t('menu.resolve'),
          icon: 'check',
          onSelect: () => void resolveGroup(group, 'resolved'),
        },
        {
          key: 'dismiss',
          label: t('menu.dismiss'),
          icon: 'dismiss',
          onSelect: () => void resolveGroup(group, 'dismissed'),
        },
        {
          key: 'delete',
          label: t('menu.deleteVideo'),
          icon: 'delete',
          danger: true,
          onSelect: () => void deleteVideo(group),
        },
      );
    }
    return list;
  }

  let statusFilter = $state<ReportStatus>('open');
  // Client-seitig nachgeladene Gruppen bei Filterwechsel; initial = Load-Daten
  let overrideGroups = $state<AdminReportGroup[] | null>(null);
  const groups = $derived(overrideGroups ?? data.groups);

  const statusTabs: { value: ReportStatus; label: MessageKey }[] = [
    { value: 'open', label: 'admin.repTabOpen' },
    { value: 'resolved', label: 'admin.repTabResolved' },
    { value: 'dismissed', label: 'admin.repTabDismissed' },
  ];

  async function loadStatus(status: ReportStatus) {
    statusFilter = status;
    const res = await apiFetch(`/api/v1/admin/reports?status=${status}`).catch(() => null);
    // Inzwischen ein anderer Reiter gewählt: Antwort gehört nicht mehr dazu
    if (statusFilter !== status) return;
    overrideGroups = res?.ok ? ((await res.json()) as AdminReportGroup[]) : [];
  }

  // res === null: Netzfehler — dann gilt der Ersatztext
  async function apiMessage(res: Response | null, fallback: string): Promise<string> {
    const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? fallback;
  }

  async function resolveGroup(group: AdminReportGroup, status: 'resolved' | 'dismissed') {
    const res = await apiFetch(`/api/v1/admin/reports/video/${group.video.id}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }).catch(() => null);
    if (res?.ok) {
      toast(status === 'resolved' ? t('admin.repResolved') : t('admin.repDismissed'), 'success');
      await refreshAll();
      await loadStatus(statusFilter);
    } else {
      toast(await apiMessage(res, t('admin.actionFailed')), 'error');
    }
  }

  async function deleteVideo(group: AdminReportGroup) {
    const ok = await confirmDialog({
      title: t('studio.deleteVideoTitle'),
      message: t('admin.repDeleteMessage', { title: group.video.title }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/videos/${group.video.id}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (res?.ok) {
      toast(t('studio.videoDeleted'), 'success');
      await refreshAll();
      await loadStatus(statusFilter);
    } else {
      toast(await apiMessage(res, t('admin.deleteFailed')), 'error');
    }
  }
</script>

<svelte:head>
  <title>{pageTitle(t('admin.repPageTitle'))}</title>
</svelte:head>

<div class="mb-4 flex flex-wrap gap-2">
  {#each statusTabs as tab (tab.value)}
    <button
      type="button"
      onclick={() => loadStatus(tab.value)}
      class="rounded-full px-4 py-1.5 text-sm font-medium transition-colors {statusFilter ===
      tab.value
        ? 'bg-accent text-white'
        : 'bg-surface-2 hover:bg-surface-3 text-zinc-400'}"
    >
      {t(tab.label)}
    </button>
  {/each}
</div>

{#if groups.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">
      {statusFilter === 'open' ? t('admin.repNoneOpen') : t('admin.repNone')}
    </p>
    {#if statusFilter === 'open'}
      <p class="mt-1 text-sm text-zinc-500">{t('admin.repAllQuiet')}</p>
    {/if}
  </div>
{:else}
  <div class="space-y-4">
    {#each groups as group (group.video.id)}
      <div
        class="border-line bg-surface-2 overflow-hidden rounded-xl border"
        data-menu-toggle="context"
        use:pressMenu={{
          onOpen: (e) =>
            toggleActionMenu({
              key: group.video.id,
              title: group.video.title,
              items: menuItems(group),
              x: e.x,
              y: e.y,
              variant: e.variant,
            }),
        }}
      >
        <div class="flex flex-wrap items-start gap-4 p-4">
          <a
            href="/watch/{group.video.id}"
            target="_blank"
            rel="noopener"
            class="bg-surface-3 relative block h-[68px] w-[120px] shrink-0 overflow-hidden rounded-lg"
          >
            {#if group.video.thumbnailUrl}
              <img
                src={thumbUrl(group.video.thumbnailUrl)}
                alt=""
                class="h-full w-full object-cover"
              />
            {/if}
            {#if group.video.isShort}
              <span
                class="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-white"
              >
                Short
              </span>
            {/if}
          </a>

          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <a
                href="/watch/{group.video.id}"
                target="_blank"
                rel="noopener"
                class="line-clamp-1 font-semibold hover:underline"
              >
                {group.video.title}
              </a>
              {#if group.openCount > 0}
                <span
                  class="shrink-0 rounded-full bg-red-500/20 px-2 py-0.5 text-xs font-semibold text-red-400 tabular-nums"
                >
                  {t('admin.repOpenCount', { n: group.openCount })}
                </span>
              {/if}
            </div>
            <a
              href="/channel/@{group.video.channel.handle}"
              class="text-sm text-zinc-400 hover:underline"
            >
              {group.video.channel.name} · @{group.video.channel.handle}
            </a>

            <ul class="mt-3 space-y-2">
              {#each group.reports as report (report.id)}
                <li class="border-line bg-surface rounded-lg border px-3 py-2 text-sm">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-medium">{reportReasonLabel(report.reason)}</span>
                    <span class="text-xs text-zinc-500"
                      >· {formatRelativeTime(report.createdAt)}</span
                    >
                    {#if report.status !== 'open'}
                      <span class="text-xs text-zinc-500">
                        · {report.status === 'resolved'
                          ? t('admin.repStatusResolved')
                          : t('admin.repStatusDismissed')}
                      </span>
                    {/if}
                  </div>
                  {#if report.detail}
                    <p class="mt-1 whitespace-pre-wrap text-zinc-300">{report.detail}</p>
                  {/if}
                  {#if report.reporterEmail}
                    <p class="mt-1 text-xs text-zinc-500">
                      {t('admin.repReporter', { email: report.reporterEmail })}
                    </p>
                  {/if}
                </li>
              {/each}
            </ul>
          </div>
        </div>

        {#if group.openCount > 0}
          <div class="border-line flex flex-wrap justify-end gap-2 border-t px-4 py-3">
            <button
              type="button"
              onclick={() => resolveGroup(group, 'dismissed')}
              class="hover:bg-surface-3 rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:text-zinc-100"
            >
              {t('admin.repDismiss')}
            </button>
            <button
              type="button"
              onclick={() => resolveGroup(group, 'resolved')}
              class="bg-surface-3 hover:bg-line rounded-lg px-3 py-1.5 text-sm font-medium transition-colors"
            >
              {t('admin.repMarkResolved')}
            </button>
            <button
              type="button"
              onclick={() => deleteVideo(group)}
              class="rounded-lg border border-red-500/40 px-3 py-1.5 text-sm font-medium text-red-400 transition-colors hover:bg-red-500/10"
            >
              {t('studio.deleteVideo')}
            </button>
          </div>
        {/if}
      </div>
    {/each}
  </div>
{/if}
