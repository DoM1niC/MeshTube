<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { invalidate, refreshAll } from '$app/navigation';
  import { formatRelativeTime } from '#lib/format.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import type { AdminRunner, FailedVideo } from './+page';
  import { pageTitle } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // Kontextmenü/Bottom-Sheet je Zeile (Rechtsklick/Langdruck).
  const runnerMenuItems = (runner: AdminRunner): CommentMenuItem[] => [
    {
      key: 'toggle',
      label: runner.disabled ? t('admin.runEnable') : t('admin.runDisable'),
      icon: runner.disabled ? 'check' : 'ban',
      onSelect: () => void toggleRunner(runner),
    },
    {
      key: 'remove',
      label: t('menu.remove'),
      icon: 'delete',
      danger: true,
      onSelect: () => void deleteRunner(runner),
    },
  ];
  const failedMenuItems = (video: FailedVideo): CommentMenuItem[] => [
    { key: 'retry', label: t('menu.retry'), icon: 'retry', onSelect: () => void retryVideo(video) },
    {
      key: 'delete',
      label: t('menu.delete'),
      icon: 'delete',
      danger: true,
      onSelect: () => void deleteFailedVideo(video),
    },
  ];

  let showForm = $state(false);
  let newName = $state('');
  let creating = $state(false);
  let newRunner = $state<{ id: string; name: string; token: string } | null>(null);

  // Status alle 10 s aktualisieren — nur die Runner-Daten: refreshAll lüde
  // jedes Mal auch Konto, Instanz-Konfiguration und Admin-Statistik neu
  $effect(() => {
    return pollWhileVisible(() => void invalidate('app:admin-runners'), 10000);
  });

  async function createRunner(event: SubmitEvent) {
    event.preventDefault();
    creating = true;
    const res = await apiFetch('/api/v1/admin/runners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName }),
    }).catch(() => null);
    creating = false;
    if (res?.ok) {
      newRunner = (await res.json()) as { id: string; name: string; token: string };
      newName = '';
      showForm = false;
      toast(t('admin.runnerRegistered'), 'success');
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.runRegisterFailed'), 'error');
    }
  }

  async function copyToken() {
    if (!newRunner) return;
    await navigator.clipboard.writeText(newRunner.token);
    toast(t('admin.tokenCopied'), 'success');
  }

  async function deleteRunner(runner: AdminRunner) {
    const ok = await confirmDialog({
      title: t('admin.runRemoveTitle'),
      message: t('admin.runRemoveMessage', { name: runner.name }),
      confirmLabel: t('common.remove'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/runners/${runner.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) {
      toast(t('admin.runnerRemoved'), 'success');
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('common.removeFailed'), 'error');
    }
    await refreshAll();
  }

  // Deaktiviert = der Runner bekommt keine neuen Jobs mehr; ein laufender Job
  // wird noch fertig gestellt.
  async function toggleRunner(runner: AdminRunner) {
    const enable = runner.disabled;
    if (!enable) {
      const ok = await confirmDialog({
        title: t('admin.runDisableTitle'),
        message: t('admin.runDisableMessage', { name: runner.name }),
        confirmLabel: t('admin.runDisable'),
      });
      if (!ok) return;
    }
    const res = await apiFetch(`/api/v1/admin/runners/${runner.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: enable }),
    }).catch(() => null);
    if (res?.ok) {
      toast(enable ? t('admin.runEnabled') : t('admin.runDisabled'), 'success');
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.runChangeFailed'), 'error');
    }
    await refreshAll();
  }

  // Alle fehlgeschlagenen Verarbeitungen mit einem Klick neu einreihen.
  let retryingAll = $state(false);
  // Die geladene Liste ist auf eine Seite gedeckelt — „50+" statt einer Zahl,
  // die kleiner ist als das, was der Server tatsächlich neu einreiht.
  const failedLabel = $derived(`${data.failed.length}${data.failedHasMore ? '+' : ''}`);
  async function retryAllFailed() {
    const ok = await confirmDialog({
      title: t('admin.runRetryAllTitle'),
      message: t('admin.runRetryAllMessage', { count: failedLabel }),
      confirmLabel: t('admin.runRetryAllConfirm'),
    });
    if (!ok) return;
    retryingAll = true;
    try {
      const res = await apiFetch('/api/v1/admin/videos/retry-all-failed', { method: 'POST' });
      if (res.ok) {
        const body = (await res.json()) as { requeued: number; skipped: number };
        toast(
          body.skipped > 0
            ? t('admin.runRequeuedSkipped', { requeued: body.requeued, skipped: body.skipped })
            : t('admin.runRequeued', { requeued: body.requeued }),
          body.requeued > 0 ? 'success' : 'error',
        );
        await refreshAll();
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('admin.restartFailed'), 'error');
      }
    } catch {
      toast(t('admin.restartFailed'), 'error');
    } finally {
      retryingAll = false;
    }
  }

  // Fehlgeschlagenes Video endgültig löschen — für Importe, die dauerhaft
  // scheitern (Quelle weg, Geoblock) und die Liste nur zumüllen.
  async function deleteFailedVideo(video: FailedVideo) {
    const ok = await confirmDialog({
      title: t('studio.deleteVideoTitle'),
      message: t('admin.runDeleteVideoMessage', { title: video.title }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/videos/${video.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) {
      toast(t('studio.videoDeleted'), 'success');
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.deleteFailed'), 'error');
    }
  }

  // Alle fehlgeschlagenen auf einmal löschen (Gegenstück zu „Alle erneut starten").
  let deletingAll = $state(false);
  async function deleteAllFailed() {
    const ok = await confirmDialog({
      title: t('admin.runDeleteAllTitle'),
      message: t('admin.runDeleteAllMessage', { count: failedLabel }),
      confirmLabel: t('admin.runDeleteAll'),
      danger: true,
    });
    if (!ok) return;
    deletingAll = true;
    try {
      const res = await apiFetch('/api/v1/admin/videos/delete-all-failed', { method: 'POST' });
      if (res.ok) {
        const body = (await res.json()) as { deleted: number; skipped: number };
        toast(
          body.skipped > 0
            ? t('admin.runDeletedSkipped', { deleted: body.deleted, skipped: body.skipped })
            : t('admin.runDeletedCount', { deleted: body.deleted }),
          body.deleted > 0 ? 'success' : 'error',
        );
        await refreshAll();
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('admin.deleteFailed'), 'error');
      }
    } catch {
      toast(t('admin.deleteFailed'), 'error');
    } finally {
      deletingAll = false;
    }
  }

  async function retryVideo(video: FailedVideo) {
    const res = await apiFetch(`/api/v1/admin/videos/${video.id}/retry`, { method: 'POST' }).catch(
      () => null,
    );
    if (res?.ok) {
      toast(t('admin.jobRequeued'), 'success');
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.restartFailed'), 'error');
    }
  }

  // ── Tab „Jobs & Logs": Transcoding-Jobs samt Runner-Log nachprüfen ──────
  type JobRow = {
    id: string;
    videoId: string;
    videoTitle: string | null;
    type: string;
    status: string;
    progress: number;
    attempts: number;
    error: string | null;
    runnerId: string | null;
    createdAt: number;
    finishedAt: number | null;
    hasLog: boolean;
  };
  let activeTab = $state<'runner' | 'jobs'>('runner');
  let jobs = $state<JobRow[]>([]);
  let jobsLoaded = $state(false);
  let jobsBusy = $state(false);
  let jobStatusFilter = $state('');
  let jobsNextCursor = $state<number | null>(null);
  let jobsLoadingMore = $state(false);
  // true, sobald „Mehr laden" gedrückt wurde → Auto-Refresh pausiert (sonst
  // würde er die geladenen Seiten alle 10 s auf Seite 1 zurücksetzen).
  let jobsPaged = $state(false);
  // Monotone Anfrage-Nummer: jeder Voll-Reload (loadJobs) erhöht sie; damit
  // verwerfen wir out-of-order eintreffende Antworten (Auto-Refresh vs.
  // „Mehr laden" vs. schneller Filterwechsel) → keine Flacker-/Reset-Effekte.
  let jobsReqSeq = 0;

  const jobStatusLabel: Record<string, { label: MessageKey; class: string }> = {
    pending: { label: 'admin.runJobPending', class: 'bg-amber-500/15 text-amber-400' },
    processing: { label: 'admin.runJobProcessing', class: 'bg-blue-500/15 text-blue-400' },
    done: { label: 'admin.runJobDone', class: 'bg-emerald-500/15 text-emerald-400' },
    failed: { label: 'studio.statusFailed', class: 'bg-red-500/15 text-red-400' },
  };
  const jobStatusText = (status: string) =>
    jobStatusLabel[status] ? t(jobStatusLabel[status].label) : status;

  function tabClass(name: 'runner' | 'jobs') {
    return `px-4 py-2 text-sm font-medium ${
      activeTab === name
        ? 'border-accent text-accent-text border-b-2'
        : 'text-zinc-400 hover:text-zinc-200'
    }`;
  }

  async function fetchJobsPage(cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder
    const params = new URLSearchParams();
    if (jobStatusFilter) params.set('status', jobStatusFilter);
    if (cursor) params.set('cursor', String(cursor));
    const res = await apiFetch(`/api/v1/admin/jobs?${params.toString()}`).catch(() => null);
    if (!res?.ok) return null;
    return (await res.json()) as { items: JobRow[]; nextCursor: number | null };
  }

  // Erste Seite laden/ersetzen (Filterwechsel, „Aktualisieren", Auto-Refresh).
  async function loadJobs() {
    const seq = ++jobsReqSeq;
    jobsBusy = true;
    const page = await fetchJobsPage(null);
    // Von einem neueren Reload überholt → verwerfen (der Neuere setzt jobsBusy).
    if (seq !== jobsReqSeq) return;
    jobsBusy = false;
    if (page) {
      jobs = page.items;
      jobsNextCursor = page.nextCursor;
      jobsPaged = false;
      jobsLoaded = true;
    } else {
      toast(t('admin.jobsLoadFailed'), 'error');
    }
  }

  async function loadMoreJobs() {
    // Nicht anhängen, solange ein Voll-Reload läuft (sonst Reihenfolge-Chaos).
    if (jobsLoadingMore || jobsBusy || jobsNextCursor === null) return;
    const seq = jobsReqSeq;
    jobsLoadingMore = true;
    const page = await fetchJobsPage(jobsNextCursor);
    jobsLoadingMore = false;
    // Zwischenzeitlicher Reload → diese Seite gehört zu einer alten Liste, verwerfen.
    if (seq !== jobsReqSeq || !page) return;
    // Dedup: Offset-Pagination über die (status-abhängige) Sortierung kann einen
    // bereits gezeigten Job erneut liefern, wenn sich Status dazwischen ändern.
    // Ein doppelter Key würde den {#each}-Block (Svelte 5) zum Absturz bringen.
    const seen = new Set(jobs.map((j) => j.id));
    jobs = [...jobs, ...page.items.filter((j) => !seen.has(j.id))];
    jobsNextCursor = page.nextCursor;
    jobsPaged = true;
  }

  function selectJobs() {
    activeTab = 'jobs';
    if (!jobsLoaded) void loadJobs();
  }

  // Auto-Refresh nur solange der Jobs-Tab offen ist (sieht laufende Jobs wachsen)
  // und der Nutzer nicht durch ältere Seiten blättert. Laufende Jobs stehen dank
  // Server-Sortierung ohnehin oben auf Seite 1.
  $effect(() => {
    if (activeTab !== 'jobs') return;
    return pollWhileVisible(() => {
      if (!jobsBusy && !jobsLoadingMore && !jobsPaged) void loadJobs();
    }, 10000);
  });

  // Einzel-Job-Log-Modal
  let logOpen = $state(false);
  let logBusy = $state(false);
  let logJob = $state<{
    id: string;
    type: string;
    status: string;
    attempts: number;
    error: string | null;
    log: string | null;
  } | null>(null);

  // Hintergrund nicht mitscrollen lassen, solange das Log-Modal offen ist
  $effect(() => {
    if (!logOpen) return;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  });

  async function openJobLog(job: JobRow) {
    logOpen = true;
    logBusy = true;
    logJob = null;
    const res = await apiFetch(`/api/v1/admin/jobs/${job.id}/log`).catch(() => null);
    logBusy = false;
    if (res?.ok) logJob = await res.json();
    else {
      toast(t('admin.logLoadFailed'), 'error');
      logOpen = false;
    }
  }

  // Job manuell zurücksetzen (z. B. festhängender „Läuft"-Job) → neu einreihen.
  async function requeueJob(job: JobRow) {
    const ok = await confirmDialog({
      title: t('admin.runRequeueTitle'),
      message: t('admin.runRequeueMessage', { title: job.videoTitle ?? job.videoId }),
      confirmLabel: t('admin.runReset'),
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/jobs/${job.id}/requeue`, { method: 'POST' }).catch(
      () => null,
    );
    if (res?.ok) {
      toast(t('admin.jobReset'), 'success');
      await loadJobs();
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.runRequeueFailed'), 'error');
    }
  }

  // Rechtsklick-/Langdruck-Menü je Job-Zeile (dieselben Aktionen wie die Buttons).
  const jobMenuItems = (job: JobRow): CommentMenuItem[] => [
    { key: 'log', label: 'Log', icon: 'log', onSelect: () => void openJobLog(job) },
    {
      key: 'requeue',
      label: t('admin.runReset'),
      icon: 'retry',
      onSelect: () => void requeueJob(job),
    },
  ];
</script>

<svelte:head>
  <title>{pageTitle(t('admin.runPageTitle'))}</title>
</svelte:head>

<div class="mb-4 flex items-center justify-between">
  <p class="text-sm text-zinc-400">
    {t('admin.runIntro')}
  </p>
  <button
    onclick={() => {
      activeTab = 'runner';
      showForm = !showForm;
    }}
    class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white"
  >
    {t('admin.runRegisterButton')}
  </button>
</div>

<!-- Tabs: Runner-Verwaltung vs. Transcoding-Jobs & Logs -->
<div class="border-line mb-4 flex gap-1 border-b">
  <button onclick={() => (activeTab = 'runner')} class={tabClass('runner')}
    >{t('admin.runners')}</button
  >
  <button onclick={() => selectJobs()} class={tabClass('jobs')}>{t('admin.runJobsTab')}</button>
</div>

{#if activeTab === 'runner'}
  {#if showForm}
    <form
      onsubmit={createRunner}
      class="border-line bg-surface-2/50 mb-4 flex items-end gap-3 rounded-2xl border p-4"
    >
      <label class="block grow">
        <span class="mb-1 block text-sm text-zinc-400">{t('common.name')}</span>
        <input
          type="text"
          bind:value={newName}
          required
          maxlength="64"
          placeholder={t('admin.runNamePlaceholder')}
          class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <button
        type="submit"
        disabled={creating}
        class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {creating ? t('admin.runRegistering') : t('admin.runRegister')}
      </button>
    </form>
  {/if}

  {#if newRunner}
    <div class="mb-4 space-y-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4">
      <p class="text-sm font-semibold text-amber-400">
        {t('admin.runTokenOnce', { name: newRunner.name })}
      </p>
      <div class="flex items-center gap-2">
        <code class="bg-surface-3 block grow overflow-x-auto rounded-lg px-3 py-2 text-sm">
          {newRunner.token}
        </code>
        <button
          onclick={() => void copyToken()}
          class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-3 py-2 text-sm font-semibold text-white"
        >
          {t('common.copy')}
        </button>
      </div>
      <div>
        <p class="mb-1 text-xs text-zinc-400">{t('admin.runStartCommand')}</p>
        <code class="bg-surface-3 block overflow-x-auto rounded-lg px-3 py-2 text-xs">
          SERVER_URL=http://localhost:3000 RUNNER_TOKEN={newRunner.token} pnpm --filter @meshtube/runner
          start
        </code>
      </div>
    </div>
  {/if}

  {#if data.runners.length === 0}
    <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
      <p class="mb-2 font-medium">{t('admin.runNone')}</p>
      <p class="text-sm">{t('admin.runNoneHint')}</p>
    </div>
  {:else}
    <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
    <div class="space-y-2 md:hidden">
      {#each data.runners as runner (runner.id)}
        <div
          class="border-line bg-surface-2/40 rounded-xl border p-3"
          data-menu-toggle="context"
          use:pressMenu={{
            onOpen: (e) =>
              toggleActionMenu({
                key: runner.id,
                title: runner.name,
                items: runnerMenuItems(runner),
                x: e.x,
                y: e.y,
                variant: e.variant,
              }),
          }}
        >
          <div class="flex items-center justify-between gap-3">
            <p class="truncate text-sm font-medium">{runner.name}</p>
            {#if runner.disabled}
              <span class="inline-flex shrink-0 items-center gap-1.5 text-xs text-amber-400">
                <span class="inline-block h-2 w-2 rounded-full bg-amber-500"></span>
                {t('admin.runStatusDisabled')}
              </span>
            {:else if runner.online}
              <span class="inline-flex shrink-0 items-center gap-1.5 text-xs text-emerald-400">
                <span class="inline-block h-2 w-2 rounded-full bg-emerald-500"></span>
                Online
              </span>
            {:else}
              <span class="inline-flex shrink-0 items-center gap-1.5 text-xs text-zinc-500">
                <span class="inline-block h-2 w-2 rounded-full bg-zinc-500"></span>
                Offline
              </span>
            {/if}
          </div>
          <p class="mt-1 text-xs text-zinc-500">
            {t('admin.runLastSeen', {
              time:
                runner.lastSeenAt === null
                  ? t('admin.runNever')
                  : formatRelativeTime(runner.lastSeenAt),
            })}
          </p>
          {#if runner.currentJob}
            <p class="mt-1 text-xs text-zinc-400">
              Job:
              <code class="bg-surface-3 rounded px-1.5 py-0.5 text-xs">
                {runner.currentJob.videoId.slice(0, 8)}…
              </code>
              {runner.currentJob.progress} %
            </p>
          {/if}
          <div class="mt-2 flex justify-end">
            <RowMenuButton
              menuKey={runner.id}
              title={runner.name}
              items={() => runnerMenuItems(runner)}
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
            <th class="px-4 py-3">{t('common.name')}</th>
            <th class="px-4 py-3">{t('studio.statusLabel')}</th>
            <th class="px-4 py-3">{t('admin.runLastSeenCol')}</th>
            <th class="px-4 py-3">{t('admin.runCurrentJob')}</th>
            <th class="px-4 py-3 text-right">{t('admin.actionsCol')}</th>
          </tr>
        </thead>
        <tbody class="divide-line divide-y">
          {#each data.runners as runner (runner.id)}
            <tr
              class="hover:bg-surface-2/50"
              data-menu-toggle="context"
              use:pressMenu={{
                onOpen: (e) =>
                  toggleActionMenu({
                    key: runner.id,
                    title: runner.name,
                    items: runnerMenuItems(runner),
                    x: e.x,
                    y: e.y,
                    variant: e.variant,
                  }),
              }}
            >
              <td class="px-4 py-3 font-medium">{runner.name}</td>
              <td class="px-4 py-3">
                {#if runner.disabled}
                  <span class="inline-flex items-center gap-1.5 text-amber-400">
                    <span class="inline-block h-2 w-2 rounded-full bg-amber-500"></span>
                    {t('admin.runStatusDisabled')}
                  </span>
                {:else if runner.online}
                  <span class="inline-flex items-center gap-1.5 text-emerald-400">
                    <span class="inline-block h-2 w-2 rounded-full bg-emerald-500"></span>
                    Online
                  </span>
                {:else}
                  <span class="inline-flex items-center gap-1.5 text-zinc-500">
                    <span class="inline-block h-2 w-2 rounded-full bg-zinc-500"></span>
                    Offline
                  </span>
                {/if}
              </td>
              <td class="px-4 py-3 text-zinc-400">
                {runner.lastSeenAt === null
                  ? t('admin.runNever')
                  : formatRelativeTime(runner.lastSeenAt)}
              </td>
              <td class="px-4 py-3 text-zinc-400">
                {#if runner.currentJob}
                  <code class="bg-surface-3 rounded px-1.5 py-0.5 text-xs">
                    {runner.currentJob.videoId.slice(0, 8)}…
                  </code>
                  {runner.currentJob.progress} %
                {:else}
                  —
                {/if}
              </td>
              <td class="px-4 py-3 text-right">
                <div class="flex justify-end">
                  <RowMenuButton
                    menuKey={runner.id}
                    title={runner.name}
                    items={() => runnerMenuItems(runner)}
                  />
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  {#if data.failed.length > 0}
    <div class="mt-8">
      <div class="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="mb-1 text-lg font-semibold">{t('admin.runFailedHeading')}</h2>
          <p class="text-sm text-zinc-400">{t('admin.runFailedHint')}</p>
        </div>
        <div class="flex shrink-0 gap-2">
          <button
            onclick={() => void retryAllFailed()}
            disabled={retryingAll || deletingAll}
            class="border-line bg-surface-2 hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium transition-colors disabled:opacity-60"
          >
            {retryingAll
              ? t('admin.runRetryAllRunning')
              : t('admin.runRetryAllButton', { count: failedLabel })}
          </button>
          <button
            onclick={() => void deleteAllFailed()}
            disabled={retryingAll || deletingAll}
            class="rounded-lg border border-red-500/40 px-4 py-2 text-sm font-medium text-red-400 transition-colors hover:bg-red-500/10 disabled:opacity-60"
          >
            {deletingAll ? t('admin.runDeletingAll') : t('admin.runDeleteAll')}
          </button>
        </div>
      </div>
      <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
      <div class="space-y-2 md:hidden">
        {#each data.failed as video (video.id)}
          <div
            class="border-line bg-surface-2/40 rounded-xl border p-3"
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) =>
                toggleActionMenu({
                  key: video.id,
                  title: video.title,
                  items: failedMenuItems(video),
                  x: e.x,
                  y: e.y,
                  variant: e.variant,
                }),
            }}
          >
            <p class="line-clamp-2 text-sm font-medium">{video.title}</p>
            <p class="mt-1 text-xs text-zinc-500">
              @{video.channel.handle} · {video.importedFrom ? 'Import' : 'Upload'}{video.isShort
                ? ' · Short'
                : ''}
            </p>
            <div class="mt-2 flex justify-end">
              <RowMenuButton
                menuKey={video.id}
                title={video.title}
                items={() => failedMenuItems(video)}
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
              <th class="px-4 py-3">{t('admin.titleCol')}</th>
              <th class="px-4 py-3">{t('admin.channelCol')}</th>
              <th class="px-4 py-3">{t('admin.runTypeCol')}</th>
              <th class="px-4 py-3 text-right">{t('admin.actionsCol')}</th>
            </tr>
          </thead>
          <tbody class="divide-line divide-y">
            {#each data.failed as video (video.id)}
              <tr
                class="hover:bg-surface-2/50"
                data-menu-toggle="context"
                use:pressMenu={{
                  onOpen: (e) =>
                    toggleActionMenu({
                      key: video.id,
                      title: video.title,
                      items: failedMenuItems(video),
                      x: e.x,
                      y: e.y,
                      variant: e.variant,
                    }),
                }}
              >
                <td class="max-w-xs truncate px-4 py-3 font-medium">{video.title}</td>
                <td class="px-4 py-3 text-zinc-400">@{video.channel.handle}</td>
                <td class="px-4 py-3 text-zinc-400">
                  {video.importedFrom ? 'Import' : 'Upload'}{video.isShort ? ' · Short' : ''}
                </td>
                <td class="px-4 py-3 text-right">
                  <div class="flex justify-end">
                    <RowMenuButton
                      menuKey={video.id}
                      title={video.title}
                      items={() => failedMenuItems(video)}
                    />
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {/if}
{/if}

{#if activeTab === 'jobs'}
  <div class="mb-3 flex items-center justify-between gap-2">
    <select
      bind:value={jobStatusFilter}
      onchange={() => void loadJobs()}
      class="border-line bg-surface-2 rounded-lg border px-3 py-1.5 text-sm"
    >
      <option value="">{t('admin.runAllStatuses')}</option>
      <option value="processing">{t('admin.runJobProcessing')}</option>
      <option value="pending">{t('admin.runJobPending')}</option>
      <option value="failed">{t('studio.statusFailed')}</option>
      <option value="done">{t('admin.runJobDone')}</option>
    </select>
    <button
      onclick={() => void loadJobs()}
      disabled={jobsBusy}
      class="border-line hover:bg-surface-2 rounded-full border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
    >
      {jobsBusy ? t('admin.loading') : t('admin.runRefresh')}
    </button>
  </div>

  {#if jobs.length === 0}
    <div
      class="border-line rounded-2xl border border-dashed p-12 text-center text-sm text-zinc-400"
    >
      {jobsBusy ? t('admin.loading') : t('admin.runNoJobs')}
    </div>
  {:else}
    <!-- Mobile: Karten -->
    <div class="space-y-2 md:hidden">
      {#each jobs as job (job.id)}
        <div
          class="border-line bg-surface-2/40 rounded-xl border p-3"
          data-menu-toggle="context"
          use:pressMenu={{
            onOpen: (e) =>
              toggleActionMenu({
                key: job.id,
                title: job.videoTitle ?? job.videoId,
                items: jobMenuItems(job),
                x: e.x,
                y: e.y,
                variant: e.variant,
              }),
          }}
        >
          <div class="flex items-center justify-between gap-2">
            <span class="truncate text-sm font-medium"
              >{job.videoTitle ?? job.videoId.slice(0, 8)}</span
            >
            <span
              class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium {jobStatusLabel[
                job.status
              ]?.class ?? 'text-zinc-400'}"
            >
              {jobStatusText(job.status)}
            </span>
          </div>
          <p class="mt-1 text-xs text-zinc-500">
            {job.type} · {job.progress}% · {t('admin.runAttempt', { n: job.attempts })} · {formatRelativeTime(
              job.createdAt,
            )}
          </p>
          {#if job.error}
            <p class="mt-1 line-clamp-2 text-xs text-red-400">{job.error}</p>
          {/if}
          <div class="mt-2 flex justify-end">
            <RowMenuButton
              menuKey={job.id}
              title={job.videoTitle ?? job.videoId}
              items={() => jobMenuItems(job)}
            />
          </div>
        </div>
      {/each}
    </div>

    <!-- Desktop: Tabelle -->
    <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
      <table class="w-full min-w-[760px] text-left text-sm">
        <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
          <tr>
            <th class="px-4 py-3">{t('studio.video')}</th>
            <th class="px-4 py-3">{t('admin.runTypeCol')}</th>
            <th class="px-4 py-3">{t('studio.statusLabel')}</th>
            <th class="px-4 py-3">{t('admin.runProgressCol')}</th>
            <th class="px-4 py-3">{t('admin.runAttemptsCol')}</th>
            <th class="px-4 py-3">{t('admin.createdCol')}</th>
            <th class="px-4 py-3 text-right">{t('admin.actionsCol')}</th>
          </tr>
        </thead>
        <tbody class="divide-line divide-y">
          {#each jobs as job (job.id)}
            <tr
              class="hover:bg-surface-2/50"
              data-menu-toggle="context"
              use:pressMenu={{
                onOpen: (e) =>
                  toggleActionMenu({
                    key: job.id,
                    title: job.videoTitle ?? job.videoId,
                    items: jobMenuItems(job),
                    x: e.x,
                    y: e.y,
                    variant: e.variant,
                  }),
              }}
            >
              <td class="max-w-xs truncate px-4 py-3 font-medium">
                {job.videoTitle ?? job.videoId.slice(0, 8) + '…'}
              </td>
              <td class="px-4 py-3 text-zinc-400">{job.type}</td>
              <td class="px-4 py-3">
                <span
                  class="rounded-full px-2.5 py-1 text-xs font-medium {jobStatusLabel[job.status]
                    ?.class ?? 'text-zinc-400'}"
                >
                  {jobStatusText(job.status)}
                </span>
              </td>
              <td class="px-4 py-3 text-zinc-400">{job.progress}%</td>
              <td class="px-4 py-3 text-zinc-400">{job.attempts}</td>
              <td class="px-4 py-3 text-zinc-400">{formatRelativeTime(job.createdAt)}</td>
              <td class="px-4 py-3 text-right">
                <div class="flex justify-end">
                  <RowMenuButton
                    menuKey={job.id}
                    title={job.videoTitle ?? job.videoId}
                    items={() => jobMenuItems(job)}
                  />
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    {#if jobsNextCursor !== null}
      <div class="mt-4 flex justify-center">
        <button
          onclick={() => void loadMoreJobs()}
          disabled={jobsLoadingMore}
          class="border-line bg-surface-2 hover:bg-surface-3 rounded-lg border px-5 py-2 text-sm font-medium transition-colors disabled:opacity-60"
        >
          {jobsLoadingMore ? t('admin.loading') : t('admin.loadMore')}
        </button>
      </div>
    {/if}
  {/if}
{/if}

{#if logOpen}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget) logOpen = false;
    }}
  >
    <div
      class="border-line bg-surface-2 flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border shadow-2xl"
      role="dialog"
      aria-modal="true"
      aria-label={t('admin.runLogTitle')}
    >
      <div class="border-line flex items-center justify-between gap-3 border-b p-4">
        <h2 class="text-lg font-bold">{t('admin.runLogTitle')}</h2>
        <button
          onclick={() => (logOpen = false)}
          class="hover:bg-surface-2 shrink-0 rounded-lg p-2 text-zinc-400"
          aria-label={t('common.close')}
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div class="min-h-0 flex-1 overflow-auto p-4">
        {#if logBusy}
          <p class="py-8 text-center text-sm text-zinc-500">{t('admin.loading')}</p>
        {:else if logJob}
          <div class="mb-3 flex flex-wrap gap-2 text-xs">
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >{t('admin.runLogType', { type: logJob.type })}</span
            >
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >{t('admin.runLogStatus', { status: jobStatusText(logJob.status) })}</span
            >
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >{t('admin.runLogAttempts', { n: logJob.attempts })}</span
            >
          </div>
          {#if logJob.error}
            <div class="mb-3 rounded-lg bg-red-500/10 p-3 text-sm break-words text-red-300">
              {logJob.error}
            </div>
          {/if}
          {#if logJob.log}
            <pre
              class="bg-surface-2/60 overflow-auto rounded-lg p-3 text-xs leading-relaxed whitespace-pre-wrap text-zinc-300">{logJob.log}</pre>
          {:else}
            <p class="text-sm text-zinc-500">
              {t('admin.runNoLog')}
            </p>
          {/if}
        {/if}
      </div>
    </div>
  </div>
{/if}
