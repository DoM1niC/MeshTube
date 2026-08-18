<script lang="ts">
  import { apiFetch } from '$lib/api';
  import { invalidateAll } from '$app/navigation';
  import { formatRelativeTime } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import type { CommentMenuItem } from '$lib/menu';
  import RowMenuButton from '$lib/components/RowMenuButton.svelte';
  import { pressMenu } from '$lib/pressMenu';
  import { confirmDialog, toast, toggleActionMenu } from '$lib/ui.svelte';
  import type { AdminRunner, FailedVideo } from './+page';
  import { instanceName } from '$lib/instance.svelte';

  let { data } = $props();

  // Kontextmenü/Bottom-Sheet je Zeile (Rechtsklick/Langdruck).
  const runnerMenuItems = (runner: AdminRunner): CommentMenuItem[] => [
    {
      key: 'toggle',
      label: runner.disabled ? 'Aktivieren' : 'Deaktivieren',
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

  // Status alle 10 s aktualisieren
  $effect(() => {
    const timer = setInterval(() => void invalidateAll(), 10000);
    return () => clearInterval(timer);
  });

  async function createRunner(event: SubmitEvent) {
    event.preventDefault();
    creating = true;
    const res = await apiFetch('/api/v1/admin/runners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName }),
    });
    creating = false;
    if (res.ok) {
      newRunner = (await res.json()) as { id: string; name: string; token: string };
      newName = '';
      showForm = false;
      toast('Runner registriert.', 'success');
      await invalidateAll();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Registrierung fehlgeschlagen.', 'error');
    }
  }

  async function copyToken() {
    if (!newRunner) return;
    await navigator.clipboard.writeText(newRunner.token);
    toast('Token kopiert.', 'success');
  }

  async function deleteRunner(runner: AdminRunner) {
    const ok = await confirmDialog({
      title: 'Runner entfernen?',
      message: `„${runner.name}" wird entfernt — der zugehörige Token wird ungültig.`,
      confirmLabel: 'Entfernen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/runners/${runner.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast('Runner entfernt.', 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Entfernen fehlgeschlagen.', 'error');
    }
    await invalidateAll();
  }

  // Deaktiviert = der Runner bekommt keine neuen Jobs mehr; ein laufender Job
  // wird noch fertig gestellt.
  async function toggleRunner(runner: AdminRunner) {
    const enable = runner.disabled;
    if (!enable) {
      const ok = await confirmDialog({
        title: 'Runner deaktivieren?',
        message: `„${runner.name}" bekommt keine neuen Jobs mehr. Ein laufender Job wird noch zu Ende gebracht.`,
        confirmLabel: 'Deaktivieren',
      });
      if (!ok) return;
    }
    const res = await apiFetch(`/api/v1/admin/runners/${runner.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: enable }),
    });
    if (res.ok) {
      toast(enable ? 'Runner aktiviert.' : 'Runner deaktiviert.', 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Änderung fehlgeschlagen.', 'error');
    }
    await invalidateAll();
  }

  // Alle fehlgeschlagenen Verarbeitungen mit einem Klick neu einreihen.
  let retryingAll = $state(false);
  // Die geladene Liste ist auf eine Seite gedeckelt — „50+" statt einer Zahl,
  // die kleiner ist als das, was der Server tatsächlich neu einreiht.
  const failedLabel = $derived(`${data.failed.length}${data.failedHasMore ? '+' : ''}`);
  async function retryAllFailed() {
    const ok = await confirmDialog({
      title: 'Alle erneut starten?',
      message: `${failedLabel} fehlgeschlagene Verarbeitung(en) werden wieder in die Warteschlange gestellt.`,
      confirmLabel: 'Alle starten',
    });
    if (!ok) return;
    retryingAll = true;
    try {
      const res = await apiFetch('/api/v1/admin/videos/retry-all-failed', { method: 'POST' });
      if (res.ok) {
        const body = (await res.json()) as { requeued: number; skipped: number };
        toast(
          body.skipped > 0
            ? `${body.requeued} neu eingereiht, ${body.skipped} übersprungen.`
            : `${body.requeued} erneut in die Warteschlange gestellt.`,
          body.requeued > 0 ? 'success' : 'error',
        );
        await invalidateAll();
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? 'Neustart fehlgeschlagen.', 'error');
      }
    } catch {
      toast('Neustart fehlgeschlagen.', 'error');
    } finally {
      retryingAll = false;
    }
  }

  // Fehlgeschlagenes Video endgültig löschen — für Importe, die dauerhaft
  // scheitern (Quelle weg, Geoblock) und die Liste nur zumüllen.
  async function deleteFailedVideo(video: FailedVideo) {
    const ok = await confirmDialog({
      title: 'Video löschen?',
      message: `„${video.title}" wird samt hochgeladener Dateien endgültig gelöscht.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/videos/${video.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast('Video gelöscht.', 'success');
      await invalidateAll();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Löschen fehlgeschlagen.', 'error');
    }
  }

  // Alle fehlgeschlagenen auf einmal löschen (Gegenstück zu „Alle erneut starten").
  let deletingAll = $state(false);
  async function deleteAllFailed() {
    const ok = await confirmDialog({
      title: 'Alle fehlgeschlagenen löschen?',
      message: `${failedLabel} fehlgeschlagene Verarbeitung(en) werden samt Dateien endgültig gelöscht. Das lässt sich nicht rückgängig machen.`,
      confirmLabel: 'Alle löschen',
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
            ? `${body.deleted} gelöscht, ${body.skipped} übersprungen.`
            : `${body.deleted} Video(s) gelöscht.`,
          body.deleted > 0 ? 'success' : 'error',
        );
        await invalidateAll();
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? 'Löschen fehlgeschlagen.', 'error');
      }
    } catch {
      toast('Löschen fehlgeschlagen.', 'error');
    } finally {
      deletingAll = false;
    }
  }

  async function retryVideo(video: FailedVideo) {
    const res = await apiFetch(`/api/v1/admin/videos/${video.id}/retry`, { method: 'POST' });
    if (res.ok) {
      toast('Erneut in die Warteschlange gestellt.', 'success');
      await invalidateAll();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Neustart fehlgeschlagen.', 'error');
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

  const jobStatusLabel: Record<string, { label: string; class: string }> = {
    pending: { label: 'Wartet', class: 'bg-amber-500/15 text-amber-400' },
    processing: { label: 'Läuft', class: 'bg-blue-500/15 text-blue-400' },
    done: { label: 'Fertig', class: 'bg-emerald-500/15 text-emerald-400' },
    failed: { label: 'Fehlgeschlagen', class: 'bg-red-500/15 text-red-400' },
  };

  function tabClass(name: 'runner' | 'jobs') {
    return `px-4 py-2 text-sm font-medium ${
      activeTab === name
        ? 'border-accent text-accent border-b-2'
        : 'text-zinc-400 hover:text-zinc-200'
    }`;
  }

  async function fetchJobsPage(cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder
    const params = new URLSearchParams();
    if (jobStatusFilter) params.set('status', jobStatusFilter);
    if (cursor) params.set('cursor', String(cursor));
    const res = await apiFetch(`/api/v1/admin/jobs?${params.toString()}`);
    if (!res.ok) return null;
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
      toast('Jobs konnten nicht geladen werden.', 'error');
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
    const timer = setInterval(() => {
      if (!jobsBusy && !jobsLoadingMore && !jobsPaged) void loadJobs();
    }, 10000);
    return () => clearInterval(timer);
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
    const res = await apiFetch(`/api/v1/admin/jobs/${job.id}/log`);
    logBusy = false;
    if (res.ok) logJob = await res.json();
    else {
      toast('Log konnte nicht geladen werden.', 'error');
      logOpen = false;
    }
  }

  // Job manuell zurücksetzen (z. B. festhängender „Läuft"-Job) → neu einreihen.
  async function requeueJob(job: JobRow) {
    const ok = await confirmDialog({
      title: 'Job zurücksetzen?',
      message: `„${job.videoTitle ?? job.videoId}" wird neu in die Warteschlange gestellt — Status, Fortschritt und Versuche werden genullt.`,
      confirmLabel: 'Zurücksetzen',
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/jobs/${job.id}/requeue`, { method: 'POST' });
    if (res.ok) {
      toast('Job zurückgesetzt — neu in der Warteschlange.', 'success');
      await loadJobs();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Zurücksetzen fehlgeschlagen.', 'error');
    }
  }

  // Rechtsklick-/Langdruck-Menü je Job-Zeile (dieselben Aktionen wie die Buttons).
  const jobMenuItems = (job: JobRow): CommentMenuItem[] => [
    { key: 'log', label: 'Log', icon: 'log', onSelect: () => void openJobLog(job) },
    {
      key: 'requeue',
      label: 'Zurücksetzen',
      icon: 'retry',
      onSelect: () => void requeueJob(job),
    },
  ];
</script>

<svelte:head>
  <title>Admin: Runner — {instanceName()}</title>
</svelte:head>

<div class="mb-4 flex items-center justify-between">
  <p class="text-sm text-zinc-400">
    Runner übernehmen die Videoverarbeitung (Transkodierung, Thumbnails).
  </p>
  <button
    onclick={() => {
      activeTab = 'runner';
      showForm = !showForm;
    }}
    class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white"
  >
    + Runner registrieren
  </button>
</div>

<!-- Tabs: Runner-Verwaltung vs. Transcoding-Jobs & Logs -->
<div class="border-line mb-4 flex gap-1 border-b">
  <button onclick={() => (activeTab = 'runner')} class={tabClass('runner')}>Runner</button>
  <button onclick={() => selectJobs()} class={tabClass('jobs')}>Jobs &amp; Logs</button>
</div>

{#if activeTab === 'runner'}
  {#if showForm}
    <form
      onsubmit={createRunner}
      class="border-line bg-surface-2/50 mb-4 flex items-end gap-3 rounded-2xl border p-4"
    >
      <label class="block grow">
        <span class="mb-1 block text-sm text-zinc-400">Name</span>
        <input
          type="text"
          bind:value={newName}
          required
          maxlength="64"
          placeholder="z. B. runner-01"
          class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <button
        type="submit"
        disabled={creating}
        class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {creating ? 'Registriert …' : 'Registrieren'}
      </button>
    </form>
  {/if}

  {#if newRunner}
    <div class="mb-4 space-y-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4">
      <p class="text-sm font-semibold text-amber-400">
        Token für „{newRunner.name}" — wird NUR EINMAL angezeigt. Jetzt kopieren und sicher
        aufbewahren!
      </p>
      <div class="flex items-center gap-2">
        <code class="bg-surface-3 block grow overflow-x-auto rounded-lg px-3 py-2 text-sm">
          {newRunner.token}
        </code>
        <button
          onclick={() => void copyToken()}
          class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-3 py-2 text-sm font-semibold text-white"
        >
          Kopieren
        </button>
      </div>
      <div>
        <p class="mb-1 text-xs text-zinc-400">Startkommando für den Runner:</p>
        <code class="bg-surface-3 block overflow-x-auto rounded-lg px-3 py-2 text-xs">
          SERVER_URL=http://localhost:3000 RUNNER_TOKEN={newRunner.token} pnpm --filter @meshtube/runner
          start
        </code>
      </div>
    </div>
  {/if}

  {#if data.runners.length === 0}
    <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
      <p class="mb-2 font-medium">Noch keine Runner</p>
      <p class="text-sm">Registriere einen Runner, damit Videos verarbeitet werden können.</p>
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
                Deaktiviert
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
            Zuletzt gesehen: {runner.lastSeenAt === null
              ? 'nie'
              : formatRelativeTime(runner.lastSeenAt)}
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
            <th class="px-4 py-3">Name</th>
            <th class="px-4 py-3">Status</th>
            <th class="px-4 py-3">Zuletzt gesehen</th>
            <th class="px-4 py-3">Aktueller Job</th>
            <th class="px-4 py-3 text-right">Aktionen</th>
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
                    Deaktiviert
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
                {runner.lastSeenAt === null ? 'nie' : formatRelativeTime(runner.lastSeenAt)}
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
          <h2 class="mb-1 text-lg font-semibold">Fehlgeschlagene Verarbeitungen</h2>
          <p class="text-sm text-zinc-400">
            Nach 3 Versuchen abgebrochen — hier lässt sich die Verarbeitung erneut anstoßen.
          </p>
        </div>
        <div class="flex shrink-0 gap-2">
          <button
            onclick={() => void retryAllFailed()}
            disabled={retryingAll || deletingAll}
            class="border-line bg-surface-2 hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium transition-colors disabled:opacity-60"
          >
            {retryingAll ? 'Startet …' : `Alle erneut starten (${failedLabel})`}
          </button>
          <button
            onclick={() => void deleteAllFailed()}
            disabled={retryingAll || deletingAll}
            class="rounded-lg border border-red-500/40 px-4 py-2 text-sm font-medium text-red-400 transition-colors hover:bg-red-500/10 disabled:opacity-60"
          >
            {deletingAll ? 'Löscht …' : 'Alle löschen'}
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
              <th class="px-4 py-3">Titel</th>
              <th class="px-4 py-3">Kanal</th>
              <th class="px-4 py-3">Typ</th>
              <th class="px-4 py-3 text-right">Aktionen</th>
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
      <option value="">Alle Status</option>
      <option value="processing">Läuft</option>
      <option value="pending">Wartet</option>
      <option value="failed">Fehlgeschlagen</option>
      <option value="done">Fertig</option>
    </select>
    <button
      onclick={() => void loadJobs()}
      disabled={jobsBusy}
      class="border-line hover:bg-surface-2 rounded-full border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
    >
      {jobsBusy ? 'Lädt …' : 'Aktualisieren'}
    </button>
  </div>

  {#if jobs.length === 0}
    <div
      class="border-line rounded-2xl border border-dashed p-12 text-center text-sm text-zinc-400"
    >
      {jobsBusy ? 'Lädt …' : 'Keine Jobs.'}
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
              {jobStatusLabel[job.status]?.label ?? job.status}
            </span>
          </div>
          <p class="mt-1 text-xs text-zinc-500">
            {job.type} · {job.progress}% · Versuch {job.attempts} · {formatRelativeTime(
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
            <th class="px-4 py-3">Video</th>
            <th class="px-4 py-3">Typ</th>
            <th class="px-4 py-3">Status</th>
            <th class="px-4 py-3">Fortschritt</th>
            <th class="px-4 py-3">Versuche</th>
            <th class="px-4 py-3">Erstellt</th>
            <th class="px-4 py-3 text-right">Aktionen</th>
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
                  {jobStatusLabel[job.status]?.label ?? job.status}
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
      aria-label="Transcoding-Log"
    >
      <div class="border-line flex items-center justify-between gap-3 border-b p-4">
        <h2 class="text-lg font-bold">Transcoding-Log</h2>
        <button
          onclick={() => (logOpen = false)}
          class="hover:bg-surface-2 shrink-0 rounded-lg p-2 text-zinc-400"
          aria-label="Schließen"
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
          <p class="py-8 text-center text-sm text-zinc-500">Lädt …</p>
        {:else if logJob}
          <div class="mb-3 flex flex-wrap gap-2 text-xs">
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >Typ: {logJob.type}</span
            >
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >Status: {logJob.status}</span
            >
            <span class="border-line rounded-full border px-2 py-0.5 text-zinc-400"
              >Versuche: {logJob.attempts}</span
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
              Kein Log erfasst — der Job lief vor dem Log-Update oder gab nichts aus.
            </p>
          {/if}
        {/if}
      </div>
    </div>
  </div>
{/if}
