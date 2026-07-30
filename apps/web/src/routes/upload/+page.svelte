<script lang="ts">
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

  let { data } = $props();

  // Zuletzt gewählten Upload-Kanal merken (Tab-übergreifend)
  const LAST_CHANNEL_KEY = 'mt_upload_channel';

  let channels = $state<PublicChannel[]>([]);
  let selectedChannelId = $state('');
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
  let channelImporting = $state(false);
  let channelImportStarted = $state(false);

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
      channelImportStarted = true;
      toast('Kanal-Import gestartet — der Runner legt Kanal und Videos an.', 'success');
    } finally {
      channelImporting = false;
    }
  }

  async function startImport(event: SubmitEvent) {
    event.preventDefault();
    if (!selectedChannelId || !importUrl) return;
    importing = true;
    try {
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
      toast('Import eingereiht — der Runner lädt das Video herunter.', 'success');
    } finally {
      importing = false;
    }
  }

  onMount(async () => {
    if (!data.user) {
      await goto('/login');
      return;
    }
    const [res, catRes] = await Promise.all([
      apiFetch('/api/v1/channels/mine'),
      apiFetch('/api/v1/categories'),
    ]);
    if (res.ok) {
      channels = (await res.json()) as PublicChannel[];
      // Zuletzt gewählten Kanal bevorzugen (localStorage), sonst Default/erster.
      const remembered = localStorage.getItem(LAST_CHANNEL_KEY);
      const valid = remembered && channels.some((c) => c.id === remembered) ? remembered : null;
      selectedChannelId = valid ?? channels.find((c) => c.isDefault)?.id ?? channels[0]?.id ?? '';
    }
    if (catRes.ok) categories = (await catRes.json()) as VideoCategory[];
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
    if (!selectedChannelId) return;
    if (!isVideoFile(file)) {
      toast(`„${file.name}" ist keine Videodatei — erlaubt sind mp4, mkv, webm, mov.`, 'error');
      return;
    }
    // Vorabprüfung spart den abgebrochenen tus-Start; der Server erzwingt
    // dieselben Grenzen (Kontingent gilt dem Inhaber des ZIELKANALS — bei
    // fremden Kanälen als Bearbeiter entscheidet die Server-Antwort).
    if (quota) {
      if (file.size > quota.maxUploadBytes) {
        toast(`Datei zu groß — maximal ${formatBytes(quota.maxUploadBytes)} pro Upload.`, 'error');
        return;
      }
      if (quota.quotaBytes >= 0 && quota.usedBytes + file.size > quota.quotaBytes) {
        toast(
          `Speicherkontingent erschöpft: ${formatBytes(quota.usedBytes)} von ${formatBytes(quota.quotaBytes)} belegt.`,
          'error',
        );
        return;
      }
      if (quota.dailyQuotaBytes >= 0 && quota.dailyUsedBytes + file.size > quota.dailyQuotaBytes) {
        toast(
          `Tägliches Upload-Limit erreicht: ${formatBytes(quota.dailyUsedBytes)} von ${formatBytes(quota.dailyQuotaBytes)} in den letzten 24 Stunden.`,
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
        progress = Math.round((sent / total) * 100);
      },
      onSuccess: () => {
        uploadDone = true;
        void quotaUsage?.refresh();
      },
      onError: (err) => {
        error = `Upload-Fehler: ${err.message ?? err}`;
      },
    };
    if (isApp()) {
      // App-Modus: absolute Instanz-URL + Bearer-Token statt Cookie
      uploadOptions.endpoint = resolveUrl('/api/v1/upload');
      const token = getSessionToken();
      if (token) uploadOptions.headers = { Authorization: `Bearer ${token}` };
    }
    upload = new tus.Upload(file, uploadOptions);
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
    } else {
      void upload.abort();
      paused = true;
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
      <button
        type="submit"
        disabled={channelImporting}
        class="bg-accent hover:bg-accent-hover mt-4 rounded-lg px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
      >
        {channelImporting ? 'Wird gestartet …' : 'Kanal importieren'}
      </button>
      {#if channelImportStarted}
        <p class="mt-4 rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400">
          Import läuft — der neue Kanal erscheint gleich unter
          <a href="/studio/channels" class="font-semibold underline">Meine Kanäle</a>, die Videos im
          <a href="/studio" class="font-semibold underline">Studio</a>.
        </p>
      {/if}
    </form>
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
