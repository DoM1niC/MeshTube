<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import Select from '#lib/components/Select.svelte';
  import { formatDateTime } from '#lib/format.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import type { AuditEntry, AuditResponse } from './+page';

  let { data } = $props();

  let entries = $state<AuditEntry[]>(untrack(() => [...data.entries]));
  let actions = $state<string[]>(untrack(() => [...data.actions]));
  let actionFilter = $state('');
  let query = $state('');
  let busy = $state(false);

  // Lesbare Namen statt der rohen Schlüssel (video.delete → „Video gelöscht").
  const ACTION_LABELS: Record<string, MessageKey> = {
    'user.ban': 'admin.audUserBan',
    'user.unban': 'admin.audUserUnban',
    'user.delete': 'admin.audUserDelete',
    'user.role': 'admin.audUserRole',
    'user.quota': 'admin.audUserQuota',
    'channel.ban': 'admin.audChannelBan',
    'channel.unban': 'admin.audChannelUnban',
    'channel.delete': 'admin.audChannelDelete',
    'channel.transfer': 'admin.audChannelTransfer',
    'video.delete': 'admin.audVideoDelete',
    'video.move': 'admin.audVideoMove',
    'video.retry': 'admin.audVideoRetry',
    'video.retryAllFailed': 'admin.audVideoRetryAll',
    'video.deleteAllFailed': 'admin.audVideoDeleteAll',
    'job.requeue': 'admin.audJobRequeue',
    'runner.create': 'admin.audRunnerCreate',
    'runner.delete': 'admin.audRunnerDelete',
    'runner.enable': 'admin.audRunnerEnable',
    'runner.disable': 'admin.audRunnerDisable',
    'category.create': 'admin.audCategoryCreate',
    'category.update': 'admin.audCategoryUpdate',
    'category.delete': 'admin.audCategoryDelete',
    'emote.upsert': 'admin.audEmoteUpsert',
    'emote.delete': 'admin.audEmoteDelete',
    'live.kill': 'admin.audLiveKill',
    'settings.update': 'admin.audSettingsUpdate',
    'report.resolved': 'admin.audReportResolved',
    'report.dismissed': 'admin.audReportDismissed',
  };
  const TARGET_LABELS: Record<string, MessageKey> = {
    user: 'admin.audTargetUser',
    channel: 'admin.audTargetChannel',
    video: 'admin.audTargetVideo',
    runner: 'admin.audTargetRunner',
    category: 'admin.audTargetCategory',
    emote: 'admin.audTargetEmote',
    report: 'admin.audTargetReport',
  };

  const actionLabel = (action: string) =>
    ACTION_LABELS[action] ? t(ACTION_LABELS[action]) : action;
  const targetLabel = (type: string) => (TARGET_LABELS[type] ? t(TARGET_LABELS[type]) : type);

  // Farbton nach Wirkung: destruktiv rot, aufbauend grün, Rest neutral.
  function actionTone(action: string): string {
    if (action.endsWith('.delete') || action.endsWith('.ban') || action === 'live.kill') {
      return 'bg-red-500/15 text-red-400';
    }
    if (
      action.endsWith('.create') ||
      action.endsWith('.upsert') ||
      action.endsWith('.unban') ||
      action === 'report.resolved'
    ) {
      return 'bg-emerald-500/15 text-emerald-400';
    }
    return 'bg-surface-3 text-zinc-300';
  }

  // Zähler gegen veraltete Antworten (ältere Suche überholt die neuere)
  let reloadSeq = 0;
  async function reload() {
    const seq = ++reloadSeq;
    busy = true;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder
    const params = new URLSearchParams();
    if (actionFilter) params.set('action', actionFilter);
    const q = query.trim();
    if (q) params.set('q', q);
    const res = await apiFetch(`/api/v1/admin/audit?${params.toString()}`).catch(() => null);
    if (seq !== reloadSeq) return;
    busy = false;
    if (!res?.ok) return;
    const body = (await res.json()) as AuditResponse;
    entries = body.entries;
    actions = body.actions;
  }

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void reload(), 300);
  }

  const hasFilter = $derived(actionFilter !== '' || query.trim() !== '');
</script>

<svelte:head>
  <title>{pageTitle(t('admin.pageTitleAudit'))}</title>
</svelte:head>

<div class="mb-4 flex flex-wrap items-center gap-2">
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder={t('admin.audSearchPlaceholder')}
    class="border-line bg-surface-2 focus:border-accent w-full max-w-xs rounded-lg border px-3 py-2 text-sm outline-none"
  />
  <Select
    value={actionFilter}
    onChange={(v) => {
      actionFilter = v;
      void reload();
    }}
    options={[
      { value: '', label: t('admin.audAllActions') },
      ...actions.map((a) => ({ value: a, label: actionLabel(a) })),
    ]}
    class="border-line bg-surface-2 rounded-lg border px-3 py-2 text-sm"
  />
  {#if hasFilter}
    <button
      type="button"
      onclick={() => {
        actionFilter = '';
        query = '';
        void reload();
      }}
      class="text-sm text-zinc-400 hover:text-zinc-200"
    >
      {t('admin.audResetFilter')}
    </button>
  {/if}
  {#if busy}
    <span class="text-xs text-zinc-500">{t('admin.loading')}</span>
  {/if}
</div>

{#if entries.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">
      {hasFilter ? t('admin.audNoMatches') : t('admin.noEntriesYet')}
    </p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each entries as entry (entry.id)}
      <div class="border-line bg-surface-2/40 rounded-xl border p-3">
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span class="rounded-full px-2 py-0.5 text-xs font-medium {actionTone(entry.action)}">
            {actionLabel(entry.action)}
          </span>
          {#if entry.targetType}
            <span class="text-xs text-zinc-400">
              {targetLabel(entry.targetType)}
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
          {entry.actorEmail} · {formatDateTime(entry.createdAt)}
        </p>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full text-left text-sm">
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
        {#each entries as entry (entry.id)}
          <tr class="hover:bg-surface-2/50">
            <td class="px-4 py-3 whitespace-nowrap text-zinc-400">
              {formatDateTime(entry.createdAt)}
            </td>
            <td class="px-4 py-3">{entry.actorEmail}</td>
            <td class="px-4 py-3">
              <span
                class="inline-block rounded-full px-2.5 py-1 text-xs font-medium {actionTone(
                  entry.action,
                )}"
              >
                {actionLabel(entry.action)}
              </span>
            </td>
            <td class="px-4 py-3 text-zinc-400">
              {#if entry.targetType}
                {targetLabel(entry.targetType)}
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
