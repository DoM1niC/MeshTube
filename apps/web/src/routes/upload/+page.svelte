<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';
  import { apiFetch, getSessionToken, isApp, resolveUrl } from '$lib/api';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import * as tus from 'tus-js-client';
  import type {
    PublicChannel,
    PublicVideo,
    ShortPreference,
    VideoCategory,
    VideoVisibility,
  } from '@meshtube/shared';
  import DateTimePicker from '$lib/components/DateTimePicker.svelte';
  import QuotaUsage, { type QuotaInfo } from '$lib/components/QuotaUsage.svelte';
  import Select from '$lib/components/Select.svelte';
  import TagInput from '$lib/components/TagInput.svelte';
  import { formatBytes } from '$lib/format';
  import { toast } from '$lib/ui.svelte';
  import { instanceName } from '$lib/instance.svelte';
  import {
    readSharedFile,
    startUploadForeground,
    stopUploadForeground,
    updateUploadForeground,
  } from '$lib/native';
  import { takePendingSharedFile } from '$lib/sharedUpload';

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
  /** Datei, die auf die Kanalliste wartet (nur die zuletzt gewählte zählt) */
  let pendingFile = $state<File | null>(null);
  let video = $state<PublicVideo | null>(null);
  let upload: tus.Upload | null = null;
  let progress = $state(0);
  let uploadDone = $state(false);
  let paused = $state(false);
  let dragOver = $state(false);
  let error = $state<string | null>(null);

  // Metadaten-Formular
  let title = $state('');
  let description = $state('');
  let visibility = $state<VideoVisibility>('public');
  let shortPreference = $state<ShortPreference>('auto');
  // '' = nicht sensibel (Select kennt kein null)
  let sensitiveType = $state<'' | 'other' | 'violent' | 'sexual'>('');
  let tags = $state<string[]>([]);
  let categories = $state<VideoCategory[]>([]);
  let categoryId = $state('');
  let scheduleEnabled = $state(false);
  let scheduleValue = $state('');
  let saving = $state(false);
  let saved = $state(false);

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
    const res = await apiFetch('/api/v1/channels/import/mine');
    if (!res.ok) return;
    channelImports = (await res.json()) as ChannelImportJob[];
    channelImportsLoaded = true;
  }

  // Solange ein Import offen ist, alle 5 s nachfassen (nur im Kanal-Tab, damit
  // die Seite nicht dauerhaft pollt). Der Effekt kettet sich über seine eigene
  // Abhängigkeit `channelImports` weiter und endet, sobald nichts mehr läuft.
  $effect(() => {
    if (mode !== 'channel' || !data.user) return;
    const open = channelImports.some((j) => j.status === 'pending' || j.status === 'processing');
    if (channelImportsLoaded && !open) return;
    const timer = setTimeout(() => void loadChannelImports(), channelImportsLoaded ? 5000 : 0);
    return () => clearTimeout(timer);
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
        toast(body?.error?.message ?? 'Kanal-Import konnte nicht gestartet werden.', 'error');
        return;
      }
      channelUrl = '';
      toast(t('upload.channelImportStarted'), 'success');
      void loadChannelImports();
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
        toast(body?.error?.message ?? 'Import konnte nicht gestartet werden.', 'error');
        return;
      }
      importedVideo = (await res.json()) as PublicVideo;
      importUrl = '';
      toast(t('upload.importQueued'), 'success');
    } finally {
      importing = false;
    }
  }

  onMount(async () => {
    if (!data.user) {
      await goto('/login');
      return;
    }
    // Aufräumen: Stürzt die App mitten im Upload ab, überlebt die Notification
    // den Neustart. Hier läuft garantiert noch nichts — also weg damit.
    stopUploadForeground();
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

  // „Teilen an MeshTube": die App landet hier mit ?import=<url>. Import-Tab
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

  // Geteilte VIDEODATEI aus einer anderen App (Galerie, Chat, Dateimanager):
  // Das Layout hat sie im Zwischenspeicher abgelegt und hierher navigiert.
  // Losgeschickt wird NICHT automatisch — erst wenn der Zielkanal feststeht,
  // sonst landet ein Video im falschen Kanal, bevor jemand hinsehen konnte.
  let sharedFile = $state<File | null>(null);
  let sharedFileError = $state<string | null>(null);
  let sharedHandled = false;
  $effect(() => {
    if (!page.url.searchParams.get('shared') || sharedHandled) return;
    sharedHandled = true;
    const pending = takePendingSharedFile();
    if (!pending) return;
    mode = 'file';
    void readSharedFile(pending)
      .then((file) => {
        sharedFile = file;
      })
      .catch(() => {
        // Typischer Fall: Die App, die geteilt hat, hat das Leserecht auf die
        // content-URI schon wieder entzogen.
        sharedFileError = `„${pending.name}" konnte nicht gelesen werden. Teile das Video erneut oder wähle es hier direkt aus.`;
      });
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

  async function startUpload(file: File) {
    if (!isVideoFile(file)) {
      toast(t('upload.notAVideo', { name: file.name }), 'error');
      return;
    }
    if (!selectedChannelId) {
      pendingFile = file;
      await channelsReady;
      // Inzwischen eine andere Datei gewählt → die gilt, diese nicht
      if (pendingFile !== file) return;
      pendingFile = null;
      if (!selectedChannelId) {
        noChannelToast();
        return;
      }
    }
    // Vorabprüfung spart den abgebrochenen tus-Start; der Server erzwingt
    // dieselben Grenzen (Kontingent gilt dem Inhaber des ZIELKANALS — bei
    // fremden Kanälen als Bearbeiter entscheidet die Server-Antwort).
    if (quota) {
      if (file.size > quota.maxUploadBytes) {
        toast(t('upload.fileTooLarge', { max: formatBytes(quota.maxUploadBytes) }), 'error');
        return;
      }
      if (quota.quotaBytes >= 0 && quota.usedBytes + file.size > quota.quotaBytes) {
        toast(
          t('upload.quotaExhausted', {
            used: formatBytes(quota.usedBytes),
            total: formatBytes(quota.quotaBytes),
          }),
          'error',
        );
        return;
      }
      if (quota.dailyQuotaBytes >= 0 && quota.dailyUsedBytes + file.size > quota.dailyQuotaBytes) {
        toast(
          t('upload.dailyQuotaReached', {
            used: formatBytes(quota.dailyUsedBytes),
            total: formatBytes(quota.dailyQuotaBytes),
          }),
          'error',
        );
        return;
      }
    }
    error = null;
    const res = await apiFetch('/api/v1/videos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: selectedChannelId, filename: file.name }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      error = body?.error?.message ?? 'Entwurf konnte nicht angelegt werden.';
      return;
    }
    video = (await res.json()) as PublicVideo;
    title = video.title;

    const uploadOptions: tus.UploadOptions = {
      endpoint: '/api/v1/upload',
      metadata: { videoId: video.id, filename: file.name, filetype: file.type },
      retryDelays: [0, 1000, 3000, 5000, 10000],
      onProgress: (sent, total) => {
        const next = Math.round((sent / total) * 100);
        // Notification nur bei echtem Prozentwechsel nachziehen — jeder Aufruf
        // geht über die Bridge und startet den Service erneut.
        if (next !== progress) updateUploadForeground(`„${file.name}" wird hochgeladen`, next);
        progress = next;
      },
      onSuccess: () => {
        uploadDone = true;
        stopUploadForeground();
        void quotaUsage?.refresh();
      },
      onError: (err) => {
        error = `Upload-Fehler: ${err.message ?? err}`;
        stopUploadForeground();
      },
    };
    if (isApp()) {
      // App-Modus: absolute Instanz-URL + Bearer-Token statt Cookie
      uploadOptions.endpoint = resolveUrl('/api/v1/upload');
      const token = getSessionToken();
      if (token) uploadOptions.headers = { Authorization: `Bearer ${token}` };
    }
    upload = new tus.Upload(file, uploadOptions);
    // Dauer-Notification an: sonst friert Android den Prozess ein, sobald der
    // Nutzer die App verlässt oder der Bildschirm ausgeht — ein langer Upload
    // stirbt dann mitten im Lauf. Wieder aus in onSuccess/onError/cancelUpload.
    startUploadForeground(`„${file.name}" wird hochgeladen`);
    upload.start();
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    dragOver = false;
    const file = event.dataTransfer?.files?.[0];
    if (file) void startUpload(file);
  }

  function onFileSelected(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (file) void startUpload(file);
  }

  function togglePause() {
    if (!upload) return;
    if (paused) {
      upload.start();
      paused = false;
      startUploadForeground('Upload wird fortgesetzt');
    } else {
      void upload.abort();
      paused = true;
      // Pausiert läuft nichts mehr — eine Dauer-Notification stehen zu lassen,
      // wäre nur noch eine Lüge im Benachrichtigungsschatten.
      stopUploadForeground();
    }
  }

  async function saveMetadata(event: SubmitEvent) {
    event.preventDefault();
    if (!video) return;
    saving = true;
    error = null;
    const res = await apiFetch(`/api/v1/videos/${video.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description,
        visibility,
        shortPreference,
        sensitiveType: sensitiveType === '' ? null : sensitiveType,
        tags,
        categoryId: categoryId || null,
        publishedAt: scheduleEnabled && scheduleValue ? new Date(scheduleValue).getTime() : null,
      }),
    });
    saving = false;
    if (res.ok) {
      saved = true;
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      error = body?.error?.message ?? 'Speichern fehlgeschlagen.';
    }
  }

  // Nach erfolgreichem Upload zurück auf den Anfangszustand, um direkt das nächste
  // Video hochladen zu können (Kanalauswahl bleibt erhalten).
  function resetUpload() {
    upload?.abort();
    upload = null;
    video = null;
    progress = 0;
    uploadDone = false;
    paused = false;
    saved = false;
    error = null;
    title = '';
    description = '';
    visibility = 'public';
    shortPreference = 'auto';
    sensitiveType = '';
    tags = [];
    categoryId = '';
    scheduleEnabled = false;
    scheduleValue = '';
  }
</script>

<svelte:head>
  <title>Video hochladen — {instanceName()}</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
  <h1 class="mb-4 text-2xl font-bold">Video hochladen</h1>

  {#if !video}
    <div class="bg-surface-3 mb-5 inline-flex rounded-full p-1 text-sm font-medium">
      <button
        onclick={() => (mode = 'file')}
        class="rounded-full px-4 py-1.5 transition-colors {mode === 'file'
          ? 'bg-accent text-white'
          : 'hover:bg-surface-2'}"
      >
        Datei hochladen
      </button>
      <button
        onclick={() => (mode = 'import')}
        class="rounded-full px-4 py-1.5 transition-colors {mode === 'import'
          ? 'bg-accent text-white'
          : 'hover:bg-surface-2'}"
      >
        Video-URL importieren
      </button>
      <button
        onclick={() => (mode = 'channel')}
        class="rounded-full px-4 py-1.5 transition-colors {mode === 'channel'
          ? 'bg-accent text-white'
          : 'hover:bg-surface-2'}"
      >
        Ganzen Kanal importieren
      </button>
    </div>

    {#if mode !== 'channel'}
      <label class="mb-4 block max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">Kanal</span>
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
  {/if}

  {#if !video && mode === 'channel'}
    <form onsubmit={startChannelImport} class="border-line bg-surface-2 rounded-2xl border p-5">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">Kanal- oder Profil-URL</span>
        <input
          type="url"
          bind:value={channelUrl}
          required
          placeholder="YouTube / Instagram / Mastodon (https://host/@user) …"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <div class="mt-3">
        <span class="mb-1 block text-sm text-zinc-400">Was soll importiert werden?</span>
        <div class="flex flex-wrap gap-2">
          {#each [{ value: 'all', label: 'Alles' }, { value: 'videos', label: 'Nur Videos' }, { value: 'shorts', label: 'Nur Shorts' }] as option (option.value)}
            <button
              type="button"
              onclick={() => (channelContentKind = option.value as typeof channelContentKind)}
              class="rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors {channelContentKind ===
              option.value
                ? 'border-accent bg-accent/15 text-accent'
                : 'border-line hover:bg-surface-3'}"
            >
              {option.label}
            </button>
          {/each}
        </div>
      </div>
      <div class="mt-3 max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">Maximale Videoanzahl</span>
        <div class="flex items-center gap-3">
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={channelUnlimited} class="accent-accent h-4 w-4" />
            unbegrenzt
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
        Danach automatisch synchron halten (neue Videos regelmäßig nachladen)
      </label>
      <p class="mt-2 text-xs text-zinc-500">
        Kanalname, Beschreibung, Avatar und Banner werden übernommen und ein neuer Kanal angelegt;
        die neuesten Videos werden anschließend einzeln importiert. Mastodon-Profile (Video-Posts)
        werden direkt über die Mastodon-API gelesen. Mit „synchron halten" zieht der Kanal später
        automatisch neue Videos nach (Einstellungen unter Studio → Kanal → Synchronisation). Bitte
        nur Inhalte importieren, deren Rechte du besitzt.
      </p>
      {#if channelContentKind !== 'all'}
        <p class="mt-1 text-xs text-zinc-500">
          {channelContentKind === 'shorts' ? 'Nur Shorts' : 'Nur Videos'}: Bei YouTube wird der
          passende Kanal-Reiter gelesen, sonst entscheidet die Länge. Was dabei hereinkommt, wird
          auch fest als {channelContentKind === 'shorts' ? 'Short' : 'Video'} eingestuft.
        </p>
      {/if}
      <button
        type="submit"
        disabled={channelImporting}
        class="bg-accent hover:bg-accent-hover mt-4 rounded-lg px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
      >
        {channelImporting ? 'Wird gestartet …' : 'Kanal importieren'}
      </button>
    </form>

    {#if channelImports.length > 0}
      <section class="border-line bg-surface-2 mt-4 rounded-2xl border p-5">
        <h2 class="text-sm font-semibold">Deine Kanal-Importe</h2>
        <ul class="mt-3 space-y-2">
          {#each channelImports as job (job.id)}
            <li class="border-line bg-surface-3/40 rounded-xl border p-3 text-sm">
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="rounded-full px-2 py-0.5 text-xs font-semibold {job.status === 'failed'
                    ? 'bg-red-500/15 text-red-400'
                    : job.status === 'done'
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-accent/15 text-accent'}"
                >
                  {job.status === 'pending'
                    ? 'Wartet auf Runner'
                    : job.status === 'processing'
                      ? 'Läuft …'
                      : job.status === 'done'
                        ? 'Fertig'
                        : 'Fehlgeschlagen'}
                </span>
                {#if job.contentKind !== 'all'}
                  <span
                    class="border-line rounded-full border px-2 py-0.5 text-xs font-medium text-zinc-400"
                  >
                    {job.contentKind === 'shorts' ? 'nur Shorts' : 'nur Videos'}
                  </span>
                {/if}
                <span class="min-w-0 truncate text-zinc-400">{job.sourceUrl}</span>
              </div>
              {#if job.status === 'done'}
                <p class="mt-1.5 text-zinc-400">
                  {#if job.channel}
                    <a href="/channel/@{job.channel.handle}" class="text-accent hover:underline"
                      >{job.channel.name}</a
                    >
                    —
                  {/if}
                  {job.videosQueued ?? 0} von {job.videosTotal ?? 0} Videos eingereiht. Fortschritt im
                  <a href="/studio" class="font-semibold underline">Studio</a>.
                </p>
              {:else if job.status === 'failed'}
                <p class="mt-1.5 text-red-400">{job.error ?? 'Unbekannter Fehler.'}</p>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}

  {#if !video && mode === 'import'}
    <form onsubmit={startImport} class="border-line bg-surface-2 rounded-2xl border p-5">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">Video-URL</span>
        <input
          type="url"
          bind:value={importUrl}
          required
          placeholder="https://www.youtube.com/watch?v=… / TikTok / Instagram …"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <p class="mt-2 text-xs text-zinc-500">
        Der Runner lädt das Video samt Titel, Beschreibung und Tags herunter (yt-dlp) und
        verarbeitet es wie einen normalen Upload. Bitte nur Inhalte importieren, deren Rechte du
        besitzt.
      </p>
      <button
        type="submit"
        disabled={importing}
        class="bg-accent hover:bg-accent-hover mt-4 rounded-lg px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
      >
        {importing ? 'Wird eingereiht …' : 'Import starten'}
      </button>
      {#if importedVideo}
        <p class="mt-4 rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400">
          Import läuft — Status im <a href="/studio" class="font-semibold underline">Studio</a>
          verfolgen.
        </p>
      {/if}
    </form>
  {/if}

  {#if !video && mode === 'file'}
    {#if sharedFileError}
      <p class="mb-4 rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{sharedFileError}</p>
    {/if}
    {#if sharedFile}
      <!-- Geteiltes Video liegt bereit: Kanal prüfen, dann bewusst starten -->
      <div class="border-line bg-surface-2 mb-4 rounded-2xl border p-5">
        <p class="text-sm font-medium">Geteiltes Video</p>
        <p class="mt-1 truncate text-sm text-zinc-400">
          {sharedFile.name} · {formatBytes(sharedFile.size)}
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!selectedChannelId}
            onclick={() => {
              const file = sharedFile;
              sharedFile = null;
              if (file) void startUpload(file);
            }}
            class="bg-accent hover:bg-accent-hover rounded-lg px-5 py-2 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
          >
            Hochladen
          </button>
          <button
            type="button"
            onclick={() => (sharedFile = null)}
            class="border-line hover:bg-surface-3 rounded-lg border px-5 py-2 text-sm font-semibold transition-colors"
          >
            Verwerfen
          </button>
        </div>
      </div>
    {/if}
    <div
      role="button"
      tabindex="0"
      ondragover={(e) => {
        e.preventDefault();
        dragOver = true;
      }}
      ondragleave={() => (dragOver = false)}
      ondrop={onDrop}
      onclick={() => document.getElementById('upload-file-input')?.click()}
      onkeydown={(e) => e.key === 'Enter' && document.getElementById('upload-file-input')?.click()}
      class="border-line flex min-h-64 cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed p-8 text-center transition-colors {dragOver
        ? 'border-accent bg-accent/5'
        : 'hover:border-zinc-500'}"
    >
      <div class="bg-surface-3 flex h-16 w-16 items-center justify-center rounded-full">
        <svg class="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M12 16V4m0 0-4 4m4-4 4 4" />
          <path stroke-linecap="round" d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
        </svg>
      </div>
      <p class="font-medium">Datei hierher ziehen oder klicken</p>
      <p class="text-sm text-zinc-500">mp4, mkv, webm oder mov — Upload ist fortsetzbar (tus)</p>
      <p class="flex items-center gap-1.5 text-xs text-zinc-500">
        <svg class="text-accent h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor">
          <path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z" />
        </svg>
        Hochformat-Videos bis 3 Minuten werden automatisch als Short eingestuft
      </p>
      <input
        id="upload-file-input"
        type="file"
        accept=".mp4,.mkv,.webm,.mov,video/*"
        class="hidden"
        onchange={onFileSelected}
      />
    </div>
    {#if pendingFile}
      <p class="text-accent mt-3 text-sm font-medium" role="status">
        {t('upload.waitingForChannel', { name: pendingFile.name })}
      </p>
    {/if}
  {:else if video}
    <div class="border-line bg-surface-2 mb-6 rounded-2xl border p-5">
      <div class="mb-2 flex items-center justify-between text-sm">
        <span class="flex items-center gap-2 font-medium">
          {#if uploadDone}
            <svg
              class="h-4 w-4 text-emerald-400"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <circle cx="12" cy="12" r="9" />
              <path stroke-linecap="round" stroke-linejoin="round" d="m8.5 12.5 2.5 2.5 4.5-5" />
            </svg>
            Upload abgeschlossen — Video wird verarbeitet
          {:else if paused}
            <svg class="text-accent h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5h3v14H8zM13 5h3v14h-3z" />
            </svg>
            Pausiert bei {progress} %
          {:else}
            Lädt hoch … {progress} %
          {/if}
        </span>
        {#if !uploadDone}
          <button onclick={togglePause} class="text-accent text-sm font-medium hover:underline">
            {paused ? 'Fortsetzen' : 'Pausieren'}
          </button>
        {/if}
      </div>
      <div class="bg-surface-3 h-2 overflow-hidden rounded-full">
        <div
          class="bg-accent h-full rounded-full transition-[width]"
          style="width: {uploadDone ? 100 : progress}%"
        ></div>
      </div>
    </div>

    <form onsubmit={saveMetadata} class="space-y-4">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">Titel</span>
        <input
          type="text"
          bind:value={title}
          required
          maxlength="120"
          class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">Beschreibung</span>
        <textarea
          bind:value={description}
          rows="5"
          maxlength="5000"
          class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        ></textarea>
      </label>
      <div>
        <span class="mb-1 block text-sm text-zinc-400">Tags (max. 10)</span>
        <TagInput bind:tags />
      </div>
      <label class="block max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">Sichtbarkeit</span>
        <Select
          bind:value={visibility}
          options={[
            { value: 'public', label: 'Öffentlich' },
            { value: 'unlisted', label: 'Nicht gelistet (nur per Link)' },
            { value: 'private', label: 'Privat' },
          ]}
        />
        <p class="mt-1 text-xs text-zinc-500">
          Das Video bleibt privat, bis du hier zum ersten Mal speicherst.
        </p>
      </label>

      <label class="block max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">Format</span>
        <Select
          bind:value={shortPreference}
          options={[
            { value: 'auto', label: 'Automatisch (≤ 3 Min ⇒ Short)' },
            { value: 'short', label: 'Short' },
            { value: 'video', label: 'Video' },
          ]}
        />
      </label>

      <label class="block max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">Sensibler Inhalt (NSFW)</span>
        <Select
          bind:value={sensitiveType}
          options={[
            { value: '', label: 'Nein — unbedenklich' },
            { value: 'other', label: 'Ja — sensibel (allgemein)' },
            { value: 'violent', label: 'Ja — gewalttätiger Inhalt' },
            { value: 'sexual', label: 'Ja — sexuell eindeutiger Inhalt' },
          ]}
        />
        <p class="mt-1 text-xs text-zinc-500">
          Markierte Videos werden je nach Zuschauer-Einstellung verschwommen, mit Warnung oder gar
          nicht angezeigt.
        </p>
      </label>

      {#if categories.length > 0}
        <label class="block max-w-xs">
          <span class="mb-1 block text-sm text-zinc-400">Kategorie</span>
          <Select
            bind:value={categoryId}
            options={categories.map((category) => ({
              value: category.id,
              label: category.name,
            }))}
            placeholder="Ohne Kategorie"
          />
        </label>
      {/if}

      {#if visibility === 'public'}
        <div class="border-line bg-surface-2 max-w-md rounded-xl border p-4">
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={scheduleEnabled} class="accent-accent h-4 w-4" />
            Veröffentlichung planen
          </label>
          {#if scheduleEnabled}
            <div class="mt-3">
              <DateTimePicker bind:value={scheduleValue} />
            </div>
            <p class="mt-2 text-xs text-zinc-500">
              Das Video wird bis dahin wie privat behandelt und erscheint erst zum gewählten
              Zeitpunkt öffentlich.
            </p>
          {/if}
        </div>
      {/if}

      {#if error}
        <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
      {/if}
      {#if saved}
        <p class="rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400">
          Gespeichert! Das Video erscheint, sobald das Transcoding abgeschlossen ist.
          <a href="/studio" class="font-semibold underline">Zum Studio</a>
        </p>
      {/if}
      <!-- Speichern bleibt auch nach dem Erfolg verfügbar (Nachkorrekturen) -->
      <div class="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={saving}
          class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
        >
          {saving ? 'Speichert …' : saved ? 'Erneut speichern' : 'Details speichern'}
        </button>
        {#if saved}
          <button
            type="button"
            onclick={resetUpload}
            class="border-line hover:bg-surface-3 rounded-lg border px-6 py-2.5 text-sm font-semibold transition active:scale-[0.98] motion-reduce:transition-none"
          >
            + Weiteres Video hochladen
          </button>
        {/if}
      </div>
    </form>
  {/if}

  {#if error && !video}
    <p class="mt-4 rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
  {/if}
</div>
