<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { apiFetch } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { onMount, tick, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { PublicChannel, PublicVideo, VideoCategory } from '@meshtube/shared';
  import QuotaUsage, { type QuotaInfo } from '#lib/components/QuotaUsage.svelte';
  import Select from '#lib/components/Select.svelte';
  import { formatBytes } from '#lib/format.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { shortLimitText } from '#lib/shortLimit.ts';
  import {
    MAX_PARALLEL_UPLOADS,
    addUploads,
    clearFinishedUploads,
    ensureUploadOwner,
    isBusy,
    isDirty,
    needsSave,
    overallProgress,
    pauseUpload,
    removeUpload,
    resumeUpload,
    saveAllUploads,
    uploads,
    type UploadEntry,
  } from '#lib/uploadQueue.svelte.ts';
  import UploadDetailsForm from './UploadDetailsForm.svelte';

  let { data } = $props();

  // Zuletzt gewählten Upload-Kanal merken (Tab-übergreifend)
  const LAST_CHANNEL_KEY = 'mt_upload_channel';

  let channels = $state<PublicChannel[]>([]);
  let selectedChannelId = $state('');
  // Die Kanäle kommen erst per Abfrage (onMount). Eine Datei, die in dieser
  // ersten Sekunde abgelegt wird, und ein früh abgeschickter Import warten
  // darauf — vorher wurden sie still verworfen.
  let resolveChannels: () => void = () => {};
  const channelsReady = new Promise<void>((resolve) => (resolveChannels = resolve));
  let channelsFailed = $state(false);
  /** Dateien, die auf die Kanalliste warten (vor dem ersten Laden abgelegt) */
  let pendingFiles = $state<File[]>([]);
  let dragOver = $state(false);
  let categories = $state<VideoCategory[]>([]);

  // Speicherkontingent — Anzeige über QuotaUsage, Daten via bind:quota
  // zusätzlich für die Vorabprüfung vor dem tus-Start
  let quota = $state<QuotaInfo | null>(null);
  let quotaUsage: QuotaUsage | undefined = $state();

  // Import-Tabs
  let mode = $state<'file' | 'import' | 'channel'>('file');
  let importUrl = $state('');
  let importing = $state(false);
  let importedVideo = $state<PublicVideo | null>(null);

  // Kanal-Import
  let channelUrl = $state('');
  let channelMaxVideos = $state(20);
  let channelUnlimited = $state(false);
  let channelKeepInSync = $state(false);
  // Was geholt wird: alles, nur Langvideos oder nur Shorts. Bei YouTube greift
  // der Runner dafür den passenden Kanal-Reiter ab.
  let channelContentKind = $state<'all' | 'videos' | 'shorts'>('all');
  let channelImporting = $state(false);

  // Laufende/abgeschlossene Kanal-Importe. Ohne diese Liste erfährt niemand,
  // was aus einem Import wurde: Der Start quittiert nur „angenommen", alles
  // Weitere passiert im Runner — scheitert es dort (Limit, yt-dlp, kein
  // Runner online), sah der Nutzer bisher nur, dass kein Kanal auftaucht.
  type ChannelImportJob = {
    id: string;
    sourceUrl: string;
    status: 'pending' | 'processing' | 'done' | 'failed';
    contentKind: 'all' | 'videos' | 'shorts';
    error: string | null;
    videosTotal: number | null;
    videosQueued: number | null;
    createdAt: number;
    channel: { id: string; handle: string; name: string } | null;
  };
  let channelImports = $state<ChannelImportJob[]>([]);
  let channelImportsLoaded = $state(false);

  async function loadChannelImports() {
    try {
      const res = await apiFetch('/api/v1/channels/import/mine');
      if (!res.ok) return;
      channelImports = (await res.json()) as ChannelImportJob[];
      channelImportsLoaded = true;
    } catch {
      /* kurz nicht erreichbar — der Takt versucht es wieder */
    }
  }

  // Solange ein Import offen ist, alle 5 s nachfassen (nur im Kanal-Tab, damit
  // die Seite nicht dauerhaft pollt) und enden, sobald nichts mehr läuft.
  // Als Takt statt als Kette über `channelImports`: Die Kette riss bei der
  // ersten fehlgeschlagenen Abfrage ab (nichts zugewiesen → Effekt lief nie
  // wieder), und der Fortschritt blieb bis zum Neuladen stehen.
  $effect(() => {
    if (mode !== 'channel' || !data.user) return;
    const open = channelImports.some((j) => j.status === 'pending' || j.status === 'processing');
    if (channelImportsLoaded && !open) return;
    if (!channelImportsLoaded) void loadChannelImports();
    return pollWhileVisible(() => void loadChannelImports(), 5000);
  });

  async function startChannelImport(event: SubmitEvent) {
    event.preventDefault();
    if (!channelUrl || channelImporting) return;
    channelImporting = true;
    try {
      const res = await apiFetch('/api/v1/channels/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: channelUrl,
          maxVideos: channelUnlimited ? 0 : Number(channelMaxVideos),
          keepInSync: channelKeepInSync,
          contentKind: channelContentKind,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('upload.channelImportFailed'), 'error');
        return;
      }
      channelUrl = '';
      toast(t('upload.channelImportStarted'), 'success');
      void loadChannelImports();
    } catch {
      toast(t('upload.channelImportFailed'), 'error');
    } finally {
      channelImporting = false;
    }
  }

  /** Ohne Zielkanal geht nichts — aber nie ohne Meldung. */
  function noChannelToast() {
    toast(t(channelsFailed ? 'upload.channelsLoadFailed' : 'upload.noChannel'), 'error');
  }

  async function startImport(event: SubmitEvent) {
    event.preventDefault();
    if (!importUrl || importing) return;
    importing = true;
    try {
      await channelsReady;
      if (!selectedChannelId) {
        noChannelToast();
        return;
      }
      const res = await apiFetch('/api/v1/videos/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: selectedChannelId, url: importUrl }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('upload.importFailed'), 'error');
        return;
      }
      importedVideo = (await res.json()) as PublicVideo;
      importUrl = '';
      toast(t('upload.importQueued'), 'success');
    } catch {
      toast(t('upload.importFailed'), 'error');
    } finally {
      importing = false;
    }
  }

  onMount(async () => {
    if (!data.user) {
      await goto(loginHref());
      return;
    }
    ensureUploadOwner(data.user.id);
    void apiFetch('/api/v1/categories')
      .then(async (catRes) => {
        if (catRes.ok) categories = (await catRes.json()) as VideoCategory[];
      })
      .catch(() => {});
    try {
      const res = await apiFetch('/api/v1/channels/mine');
      if (res.ok) {
        channels = (await res.json()) as PublicChannel[];
        // Zuletzt gewählten Kanal bevorzugen (localStorage), sonst Default/erster.
        const remembered = localStorage.getItem(LAST_CHANNEL_KEY);
        const valid = remembered && channels.some((c) => c.id === remembered) ? remembered : null;
        selectedChannelId = valid ?? channels.find((c) => c.isDefault)?.id ?? channels[0]?.id ?? '';
      } else {
        channelsFailed = true;
      }
    } catch {
      channelsFailed = true;
    } finally {
      resolveChannels();
    }
  });

  // Direktlink mit ?import=<url> (z. B. „Teilen an MeshTube"): Import-Tab
  // öffnen und die URL eintragen — abgeschickt wird bewusst erst per Klick,
  // damit der Zielkanal noch wählbar bleibt.
  let lastHandledImport = '';
  $effect(() => {
    const shared = page.url.searchParams.get('import');
    if (!shared || shared === lastHandledImport) return;
    lastHandledImport = shared;
    mode = 'import';
    importUrl = shared;
    importedVideo = null;
  });

  // Kanalwahl merken, damit der nächste Upload direkt den zuletzt genutzten
  // Kanal vorschlägt.
  $effect(() => {
    if (selectedChannelId) localStorage.setItem(LAST_CHANNEL_KEY, selectedChannelId);
  });

  const ALLOWED_EXTENSIONS = ['mp4', 'mkv', 'webm', 'mov'];

  function isVideoFile(file: File): boolean {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    return file.type.startsWith('video/') || ALLOWED_EXTENSIONS.includes(ext);
  }

  /**
   * Dateien prüfen und einreihen. Abgelehnt wird gesammelt (eine Meldung je
   * Grund statt zwanzig Toasts). Die Kontingent-Rechnung zählt auch, was schon
   * in der Warteschlange wartet — laufende Übertragungen hat der Server beim
   * Start vorgemerkt, sie stecken in `usedBytes`. Der Server prüft beim Start
   * jeder Übertragung ohnehin selbst; das hier spart nur den Fehlstart.
   */
  async function addFiles(list: File[]) {
    if (list.length === 0) return;
    if (!selectedChannelId) {
      pendingFiles = [...pendingFiles, ...list];
      await channelsReady;
      // Mehrere Aufrufe warten gemeinsam — der erste nimmt alles mit
      list = pendingFiles;
      pendingFiles = [];
      if (list.length === 0) return;
      if (!selectedChannelId) {
        noChannelToast();
        return;
      }
    }
    const notVideo: string[] = [];
    const tooLarge: string[] = [];
    const overQuota: string[] = [];
    const overDaily: string[] = [];
    const accepted: File[] = [];
    let queued = uploads.entries
      .filter((e) => e.phase === 'preparing' || e.phase === 'waiting')
      .reduce((sum, e) => sum + e.size, 0);
    for (const file of list) {
      if (!isVideoFile(file)) {
        notVideo.push(file.name);
        continue;
      }
      if (quota) {
        if (file.size > quota.maxUploadBytes) {
          tooLarge.push(file.name);
          continue;
        }
        if (quota.quotaBytes >= 0 && quota.usedBytes + queued + file.size > quota.quotaBytes) {
          overQuota.push(file.name);
          continue;
        }
        if (
          quota.dailyQuotaBytes >= 0 &&
          quota.dailyUsedBytes + queued + file.size > quota.dailyQuotaBytes
        ) {
          overDaily.push(file.name);
          continue;
        }
      }
      queued += file.size;
      accepted.push(file);
    }
    if (notVideo.length) toast(t('upload.rejectNotVideo', { names: notVideo.join(', ') }), 'error');
    if (tooLarge.length && quota) {
      toast(
        t('upload.rejectTooLarge', {
          names: tooLarge.join(', '),
          max: formatBytes(quota.maxUploadBytes),
        }),
        'error',
      );
    }
    if (overQuota.length && quota) {
      toast(
        t('upload.rejectQuota', {
          names: overQuota.join(', '),
          used: formatBytes(quota.usedBytes),
          total: formatBytes(quota.quotaBytes),
        }),
        'error',
      );
    }
    if (overDaily.length && quota) {
      toast(
        t('upload.rejectDaily', {
          names: overDaily.join(', '),
          used: formatBytes(quota.dailyUsedBytes),
          total: formatBytes(quota.dailyQuotaBytes),
        }),
        'error',
      );
    }
    addUploads(accepted, selectedChannelId);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    dragOver = false;
    void addFiles([...(event.dataTransfer?.files ?? [])]);
  }

  function onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    void addFiles([...(input.files ?? [])]);
    // Sonst löste dieselbe Datei beim zweiten Mal kein change mehr aus
    input.value = '';
  }

  function openFilePicker() {
    document.getElementById('upload-file-input')?.click();
  }

  // ── Warteschlange ───────────────────────────────────────────────────────
  const entries = $derived(uploads.entries);
  const current = $derived(entries.find((e) => e.key === uploads.selected) ?? null);
  const doneCount = $derived(entries.filter((e) => e.phase === 'done').length);
  const busyCount = $derived(entries.filter(isBusy).length);
  const unsavedCount = $derived(entries.filter(needsSave).length);
  const finishedSaved = $derived(entries.some((e) => e.phase === 'done' && !needsSave(e)));
  const progress = $derived(overallProgress());
  let savingAll = $state(false);
  let editorEl: HTMLElement | undefined = $state();

  const channelHandle = (id: string) => channels.find((c) => c.id === id)?.handle ?? '';

  async function select(key: string) {
    uploads.selected = key;
    // Untereinander (schmal): zum Formular springen, sonst bliebe es unter der Liste
    if (window.matchMedia('(max-width: 1023px)').matches) {
      await tick();
      editorEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  async function cancelEntry(entry: UploadEntry) {
    if (entry.phase !== 'done') {
      const ok = await confirmDialog({
        title: t('upload.cancelTitle', { name: entry.fileName }),
        message: t('upload.cancelMessage'),
        confirmLabel: t('common.remove'),
        danger: true,
      });
      if (!ok) return;
    }
    await removeUpload(entry.key);
  }

  async function saveAll() {
    if (savingAll) return;
    savingAll = true;
    try {
      const { saved, failed } = await saveAllUploads();
      if (failed) toast(t('upload.saveAllPartial', { saved, failed }), 'error');
      else if (saved) toast(t('upload.saveAllDone', { count: saved }), 'success');
    } finally {
      savingAll = false;
    }
  }

  const removeLabel = (entry: UploadEntry) =>
    entry.phase === 'done' ? t('upload.removeEntry') : t('upload.cancelEntry');

  function statusText(entry: UploadEntry): string {
    switch (entry.phase) {
      case 'preparing':
        return t('upload.preparing');
      case 'waiting':
        return t('upload.waitingSlot');
      case 'uploading':
        return t('upload.uploadingProgress', { progress: entry.progress });
      case 'paused':
        return t('upload.pausedAt', { progress: entry.progress });
      case 'done':
        return t('upload.doneProcessing');
      case 'failed':
        return entry.errorKind === 'draft'
          ? (entry.errorMessage ?? t('upload.draftFailed'))
          : t('upload.uploadError', { message: entry.errorMessage ?? t('upload.unknownError') });
    }
  }

  // Kontingent-Anzeige nachziehen, wenn sich der Verbrauch ändert: Beim Start
  // einer Übertragung merkt der Server die Größe vor, nach dem Abschluss bzw.
  // Abbruch zählt die Datei bzw. nicht mehr.
  let seenRevision = untrack(() => uploads.revision);
  $effect(() => {
    const revision = uploads.revision;
    if (revision === seenRevision) return;
    seenRevision = revision;
    void quotaUsage?.refresh();
  });
</script>

<svelte:head>
  <title>{pageTitle(t('upload.title'))}</title>
</svelte:head>

<!-- Mit Warteschlange breiter: Liste und Formular stehen ab lg nebeneinander -->
<div class="mx-auto {mode === 'file' && entries.length > 0 ? 'max-w-6xl' : 'max-w-3xl'}">
  <h1 class="mb-4 text-2xl font-bold">{t('upload.title')}</h1>

  <div class="bg-surface-3 mb-5 inline-flex rounded-full p-1 text-sm font-medium">
    <button
      onclick={() => (mode = 'file')}
      class="rounded-full px-4 py-1.5 transition-colors {mode === 'file'
        ? 'bg-accent text-white'
        : 'hover:bg-surface-2'}"
    >
      {t('upload.tabFile')}
      {#if busyCount > 0 && mode !== 'file'}
        <span class="bg-accent ml-1 rounded-full px-1.5 text-xs text-white">{busyCount}</span>
      {/if}
    </button>
    <button
      onclick={() => (mode = 'import')}
      class="rounded-full px-4 py-1.5 transition-colors {mode === 'import'
        ? 'bg-accent text-white'
        : 'hover:bg-surface-2'}"
    >
      {t('upload.tabImport')}
    </button>
    <button
      onclick={() => (mode = 'channel')}
      class="rounded-full px-4 py-1.5 transition-colors {mode === 'channel'
        ? 'bg-accent text-white'
        : 'hover:bg-surface-2'}"
    >
      {t('upload.tabChannel')}
    </button>
  </div>

  {#if mode !== 'channel'}
    <label class="mb-4 block max-w-xs">
      <span class="mb-1 block text-sm text-zinc-400">{t('studio.channel')}</span>
      <Select
        bind:value={selectedChannelId}
        options={channels.map((channel) => ({
          value: channel.id,
          label: `${channel.name} (@${channel.handle})`,
        }))}
      />
    </label>
  {/if}

  <!-- Speicherkontingent (belegt/frei); Balken nur bei gesetztem Limit -->
  <QuotaUsage bind:this={quotaUsage} bind:quota class="mb-4 max-w-md" />

  {#if mode === 'channel'}
    <form onsubmit={startChannelImport} class="border-line bg-surface-2 rounded-2xl border p-5">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('upload.channelUrl')}</span>
        <input
          type="url"
          bind:value={channelUrl}
          required
          placeholder="YouTube / Instagram / Mastodon (https://host/@user) …"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <div class="mt-3">
        <span class="mb-1 block text-sm text-zinc-400">{t('upload.channelWhat')}</span>
        <div class="flex flex-wrap gap-2">
          {#each [{ value: 'all', label: t('upload.kindAll') }, { value: 'videos', label: t('upload.kindVideos') }, { value: 'shorts', label: t('upload.kindShorts') }] as option (option.value)}
            <button
              type="button"
              onclick={() => (channelContentKind = option.value as typeof channelContentKind)}
              class="rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors {channelContentKind ===
              option.value
                ? 'border-accent bg-accent/15 text-accent-text'
                : 'border-line hover:bg-surface-3'}"
            >
              {option.label}
            </button>
          {/each}
        </div>
      </div>
      <div class="mt-3 max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">{t('upload.maxVideos')}</span>
        <div class="flex items-center gap-3">
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={channelUnlimited} class="accent-accent h-4 w-4" />
            {t('upload.unlimited')}
          </label>
          {#if !channelUnlimited}
            <input
              type="number"
              bind:value={channelMaxVideos}
              min="1"
              class="border-line bg-surface focus:border-accent w-28 rounded-lg border px-3 py-2 text-sm outline-none"
            />
          {/if}
        </div>
      </div>
      <label class="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" bind:checked={channelKeepInSync} class="accent-accent h-4 w-4" />
        {t('upload.keepInSync')}
      </label>
      <p class="mt-2 text-xs text-zinc-500">
        {t('upload.channelImportHint')}
      </p>
      {#if channelContentKind !== 'all'}
        <p class="mt-1 text-xs text-zinc-500">
          {channelContentKind === 'shorts'
            ? t('upload.kindHintShorts')
            : t('upload.kindHintVideos')}
        </p>
      {/if}
      <button
        type="submit"
        disabled={channelImporting}
        class="bg-accent hover:bg-accent-hover mt-4 rounded-lg px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
      >
        {channelImporting ? t('upload.starting') : t('upload.importChannel')}
      </button>
    </form>

    {#if channelImports.length > 0}
      <section class="border-line bg-surface-2 mt-4 rounded-2xl border p-5">
        <h2 class="text-sm font-semibold">{t('upload.yourChannelImports')}</h2>
        <ul class="mt-3 space-y-2">
          {#each channelImports as job (job.id)}
            <li class="border-line bg-surface-3/40 rounded-xl border p-3 text-sm">
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="rounded-full px-2 py-0.5 text-xs font-semibold {job.status === 'failed'
                    ? 'bg-red-500/15 text-red-400'
                    : job.status === 'done'
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-accent/15 text-accent-text'}"
                >
                  {job.status === 'pending'
                    ? t('upload.jobPending')
                    : job.status === 'processing'
                      ? t('studio.busyRunning')
                      : job.status === 'done'
                        ? t('upload.jobDone')
                        : t('studio.statusFailed')}
                </span>
                {#if job.contentKind !== 'all'}
                  <span
                    class="border-line rounded-full border px-2 py-0.5 text-xs font-medium text-zinc-400"
                  >
                    {job.contentKind === 'shorts'
                      ? t('upload.badgeShortsOnly')
                      : t('upload.badgeVideosOnly')}
                  </span>
                {/if}
                <span class="min-w-0 truncate text-zinc-400">{job.sourceUrl}</span>
              </div>
              {#if job.status === 'done'}
                <p class="mt-1.5 text-zinc-400">
                  {#if job.channel}
                    <a
                      href="/channel/@{job.channel.handle}"
                      class="text-accent-text hover:underline">{job.channel.name}</a
                    >
                    —
                  {/if}
                  {t('upload.jobQueued', {
                    queued: job.videosQueued ?? 0,
                    total: job.videosTotal ?? 0,
                  })}
                  <a href="/studio" class="font-semibold underline">Studio</a>.
                </p>
              {:else if job.status === 'failed'}
                <p class="mt-1.5 text-red-400">{job.error ?? t('upload.unknownError')}</p>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}

  {#if mode === 'import'}
    <form onsubmit={startImport} class="border-line bg-surface-2 rounded-2xl border p-5">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('upload.videoUrl')}</span>
        <input
          type="url"
          bind:value={importUrl}
          required
          placeholder="https://www.youtube.com/watch?v=… / TikTok / Instagram …"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <p class="mt-2 text-xs text-zinc-500">
        {t('upload.importHint')}
      </p>
      <button
        type="submit"
        disabled={importing}
        class="bg-accent hover:bg-accent-hover mt-4 rounded-lg px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
      >
        {importing ? t('upload.queueing') : t('upload.startImport')}
      </button>
      {#if importedVideo}
        <p class="mt-4 rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400">
          {t('upload.importRunning1')}
          <a href="/studio" class="font-semibold underline">Studio</a>{t('upload.importRunning2')}
        </p>
      {/if}
    </form>
  {/if}

  {#if mode === 'file'}
    <div
      role="button"
      tabindex="0"
      ondragover={(e) => {
        e.preventDefault();
        dragOver = true;
      }}
      ondragleave={() => (dragOver = false)}
      ondrop={onDrop}
      onclick={openFilePicker}
      onkeydown={(e) => e.key === 'Enter' && openFilePicker()}
      class="border-line flex cursor-pointer items-center justify-center gap-3 rounded-2xl border-2 border-dashed text-center transition-colors {entries.length >
      0
        ? 'p-4'
        : 'min-h-64 flex-col p-8'} {dragOver
        ? 'border-accent bg-accent/5'
        : 'hover:border-zinc-500'}"
    >
      {#if entries.length === 0}
        <div class="bg-surface-3 flex h-16 w-16 items-center justify-center rounded-full">
          <svg
            class="h-7 w-7"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M12 16V4m0 0-4 4m4-4 4 4" />
            <path stroke-linecap="round" d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
          </svg>
        </div>
        <p class="font-medium">{t('upload.dropHint')}</p>
        <p class="text-sm text-zinc-500">{t('upload.formatsHint')}</p>
        <p class="flex items-center gap-1.5 text-xs text-zinc-500">
          <svg
            class="text-accent-text h-3.5 w-3.5 shrink-0"
            viewBox="0 0 24 24"
            fill="currentColor"
          >
            <path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z" />
          </svg>
          {t('upload.autoShortHint', { limit: shortLimitText(data.config?.shortMaxSeconds) })}
        </p>
      {:else}
        <svg
          class="text-accent-text h-5 w-5 shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <path stroke-linecap="round" d="M12 5v14M5 12h14" />
        </svg>
        <span class="text-sm font-medium">{t('upload.dropMore')}</span>
      {/if}
      <input
        id="upload-file-input"
        type="file"
        multiple
        accept=".mp4,.mkv,.webm,.mov,video/*"
        class="hidden"
        onchange={onFileSelected}
      />
    </div>
    {#if pendingFiles.length > 0}
      <p class="text-accent-text mt-3 text-sm font-medium" role="status">
        {t('upload.waitingForChannel', { names: pendingFiles.map((f) => f.name).join(', ') })}
      </p>
    {/if}

    {#if entries.length > 0}
      <section class="mt-6" aria-labelledby="upload-queue-heading">
        <div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 id="upload-queue-heading" class="text-lg font-semibold">
            {t('upload.queueHeading')}
          </h2>
          <span class="text-sm text-zinc-400">
            {t('upload.queueSummary', { done: doneCount, total: entries.length })}{busyCount > 0
              ? ` · ${progress} %`
              : ''}
          </span>
          <div class="ml-auto flex flex-wrap gap-2">
            {#if finishedSaved}
              <button
                type="button"
                onclick={clearFinishedUploads}
                class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium"
              >
                {t('upload.clearFinished')}
              </button>
            {/if}
            {#if unsavedCount > 0}
              <button
                type="button"
                onclick={saveAll}
                disabled={savingAll}
                class="bg-accent hover:bg-accent-hover rounded-lg px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                {savingAll ? t('studio.saving') : t('upload.saveAll', { count: unsavedCount })}
              </button>
            {/if}
          </div>
        </div>
        <p class="mb-4 text-xs text-zinc-500">
          {t('upload.parallelHint', { max: MAX_PARALLEL_UPLOADS })}
        </p>

        <div class="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
          <ul
            class="space-y-2 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-8rem)] lg:overflow-y-auto lg:pr-1"
          >
            {#each entries as entry (entry.key)}
              {@const active = entry.key === uploads.selected}
              <li
                class="rounded-xl border p-3 transition-colors {active
                  ? 'border-accent bg-accent/5'
                  : 'border-line bg-surface-2/40 hover:bg-surface-2'}"
              >
                <div class="flex items-start gap-2">
                  <button
                    type="button"
                    onclick={() => void select(entry.key)}
                    aria-current={active ? 'true' : undefined}
                    class="min-w-0 flex-1 text-left"
                  >
                    <span class="line-clamp-2 text-sm font-medium break-words">
                      {entry.details.title || entry.fileName}
                    </span>
                    <span class="mt-0.5 block truncate text-xs text-zinc-500">
                      {entry.fileName} · {formatBytes(entry.size)}{channels.length > 1
                        ? ` · @${channelHandle(entry.channelId)}`
                        : ''}
                    </span>
                  </button>
                  <div class="-mt-1 -mr-1 flex shrink-0 items-center">
                    {#if entry.phase === 'uploading'}
                      <button
                        type="button"
                        onclick={() => pauseUpload(entry.key)}
                        aria-label={t('upload.pause')}
                        use:tooltip={t('upload.pause')}
                        class="hover:bg-surface-3 rounded-full p-1.5 text-zinc-400"
                      >
                        <svg
                          class="h-4 w-4"
                          viewBox="0 0 24 24"
                          fill="currentColor"
                          aria-hidden="true"
                        >
                          <path d="M8 5h3v14H8zM13 5h3v14h-3z" />
                        </svg>
                      </button>
                    {:else if entry.phase === 'paused' || (entry.phase === 'failed' && entry.retryable)}
                      {@const label =
                        entry.phase === 'paused' ? t('upload.resume') : t('upload.retry')}
                      <button
                        type="button"
                        onclick={() => resumeUpload(entry.key)}
                        aria-label={label}
                        use:tooltip={label}
                        class="hover:bg-surface-3 text-accent-text rounded-full p-1.5"
                      >
                        {#if entry.phase === 'paused'}
                          <svg
                            class="h-4 w-4"
                            viewBox="0 0 24 24"
                            fill="currentColor"
                            aria-hidden="true"
                          >
                            <path d="M8 5v14l11-7z" />
                          </svg>
                        {:else}
                          <svg
                            class="h-4 w-4"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            aria-hidden="true"
                          >
                            <path
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              d="M4 12a8 8 0 0 1 14-5.3M20 4v4h-4M20 12a8 8 0 0 1-14 5.3M4 20v-4h4"
                            />
                          </svg>
                        {/if}
                      </button>
                    {/if}

                    <button
                      type="button"
                      onclick={() => void cancelEntry(entry)}
                      aria-label={removeLabel(entry)}
                      use:tooltip={removeLabel(entry)}
                      class="hover:bg-surface-3 rounded-full p-1.5 text-zinc-400"
                    >
                      <svg
                        class="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        aria-hidden="true"
                      >
                        <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
                      </svg>
                    </button>
                  </div>
                </div>
                {#if entry.phase !== 'failed'}
                  <div class="bg-surface-3 mt-2 h-1.5 overflow-hidden rounded-full">
                    <div
                      class="h-full rounded-full transition-[width] {entry.phase === 'done'
                        ? 'bg-emerald-500'
                        : entry.phase === 'paused'
                          ? 'bg-zinc-500'
                          : 'bg-accent'}"
                      style="width: {entry.progress}%"
                    ></div>
                  </div>
                {/if}
                <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <span
                    class={entry.phase === 'failed'
                      ? 'text-red-400'
                      : entry.phase === 'done'
                        ? 'text-emerald-400'
                        : 'text-zinc-400'}
                  >
                    {statusText(entry)}
                  </span>
                  {#if entry.videoId}
                    {#if entry.savedJson === null}
                      <span
                        class="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-400"
                      >
                        {t('upload.badgeUnsaved')}
                      </span>
                    {:else if isDirty(entry)}
                      <span
                        class="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-400"
                      >
                        {t('upload.badgeChanged')}
                      </span>
                    {:else}
                      <span
                        class="rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-400"
                      >
                        {t('upload.badgeSaved')}
                      </span>
                    {/if}
                  {/if}
                </div>
              </li>
            {/each}
          </ul>

          <section
            bind:this={editorEl}
            class="border-line bg-surface-2/40 scroll-mt-4 rounded-2xl border p-5"
          >
            {#if current}
              <!-- Je Video neu aufbauen: Tag-Eingabe und Datumswahl haben eigenen Zustand -->
              {#key current.key}
                <UploadDetailsForm
                  entry={current}
                  {categories}
                  shortMaxSeconds={data.config?.shortMaxSeconds}
                  others={entries.length - 1}
                />
              {/key}
            {/if}
          </section>
        </div>
      </section>
    {/if}
  {/if}
</div>
