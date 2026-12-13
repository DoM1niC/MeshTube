<script lang="ts">
  import { getLocale, t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { categoryName } from '#lib/categories.ts';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { onMount, untrack } from 'svelte';
  import { goto, invalidate } from '$app/navigation';
  import type {
    AiVideoSuggestion,
    SearchSuggestChannel,
    ShortPreference,
    VideoCollaborator,
    VideoVisibility,
  } from '@meshtube/shared';
  import AudiencePicker from '#lib/components/AudiencePicker.svelte';
  import DateTimePicker from '#lib/components/DateTimePicker.svelte';
  import ImageCropUpload from '#lib/components/ImageCropUpload.svelte';
  import Select from '#lib/components/Select.svelte';
  import TagInput from '#lib/components/TagInput.svelte';
  import Player from '#lib/components/Player.svelte';
  import { formatDuration, formatViews } from '#lib/format.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { shortLimitText } from '#lib/shortLimit.ts';

  let { data } = $props();

  // Formularwerte kommen EINMAL aus den geladenen Daten (Stand beim Öffnen):
  // Die Seite lädt ihre Daten neu (Fortschritt, nach dem Speichern), das darf
  // ungespeicherte Eingaben nicht überschreiben. Ein ANDERES Video ist ein
  // anderer Pfad — dann baut das Root-Layout die Seite neu auf ({#key
  // page.url.pathname}); E2E studio-wechsel.mjs hält das fest.
  const initial = untrack(() => data.video);

  // Shorts liegen unter /shorts/:id, normale Videos unter /watch/:id
  const videoPath = $derived(`/${data.video.isShort ? 'shorts' : 'watch'}/${data.video.id}`);
  const shareUrl = $derived(
    `${typeof location !== 'undefined' ? location.origin : ''}${videoPath}`,
  );
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast(t('share.linkCopied'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  }

  function toLocalInput(ts: number): string {
    return new Date(ts - new Date(ts).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  // War das Video beim Laden für die Zukunft geplant (also noch nicht veröffentlicht)?
  const wasScheduled = initial.publishedAt !== null && initial.publishedAt > Date.now();
  // Bereits veröffentlicht? Dann ist „Planen" ein nachträgliches Zurückstellen.
  const alreadyPublished = initial.publishedAt !== null && initial.publishedAt <= Date.now();

  let title = $state(initial.title);
  let description = $state(initial.description);
  let visibility = $state<VideoVisibility>(initial.visibility);
  const visibilityHints: Record<VideoVisibility, MessageKey> = {
    public: 'studio.visHintPublic',
    unlisted: 'studio.visHintUnlisted',
    private: 'studio.visHintPrivate',
    circle: 'studio.visHintCircle',
  };
  const visibilityHint = $derived(t(visibilityHints[visibility]));
  let shortPreference = $state<ShortPreference>(initial.shortPreference ?? 'auto');
  let sensitiveType = $state<'' | 'other' | 'violent' | 'sexual'>(initial.sensitiveType ?? '');
  let channelId = $state(initial.channel.id);
  // zuletzt gespeicherter Kanal (für den Verschieben-Hinweis)
  let savedChannelId = $state(initial.channel.id);
  let tags = $state<string[]>([...initial.tags]);
  let categoryId = $state<string>(initial.category?.id ?? '');
  let downloadEnabled = $state(initial.downloadEnabled);
  let scheduleEnabled = $state(wasScheduled);
  let scheduleValue = $state(wasScheduled ? toLocalInput(initial.publishedAt!) : '');
  let saving = $state(false);
  let message = $state<{ ok: boolean; text: string } | null>(null);

  // ── Kollaboration (Mit-Produzenten) ─────────────────────────────────
  let collaborators = $state<VideoCollaborator[]>([]);
  let collabHandle = $state('');
  let collabBusy = $state(false);
  // Kanal-Autovervollständigung (nach Name/Handle)
  let collabSuggestions = $state<SearchSuggestChannel[]>([]);
  let collabSuggestOpen = $state(false);
  let suggestTimer: ReturnType<typeof setTimeout> | null = null;

  function onCollabInput() {
    collabSuggestOpen = true;
    if (suggestTimer) clearTimeout(suggestTimer);
    const q = collabHandle.trim().replace(/^@/, '');
    if (q.length < 1) {
      collabSuggestions = [];
      return;
    }
    suggestTimer = setTimeout(async () => {
      const res = await apiFetch(`/api/v1/search/suggest?q=${encodeURIComponent(q)}`).catch(
        () => null,
      );
      if (res?.ok) {
        const body = (await res.json()) as { channels?: SearchSuggestChannel[] };
        collabSuggestions = body.channels ?? [];
      }
    }, 220);
  }

  function pickCollab(handle: string) {
    collabHandle = handle;
    collabSuggestOpen = false;
    collabSuggestions = [];
    void inviteCollab();
  }

  async function loadCollaborators() {
    const res = await apiFetch(`/api/v1/videos/${data.video.id}/collaborators`).catch(() => null);
    if (res?.ok) collaborators = (await res.json()) as VideoCollaborator[];
  }
  onMount(loadCollaborators);

  async function inviteCollab() {
    const handle = collabHandle.trim().replace(/^@/, '');
    if (!handle || collabBusy) return;
    collabBusy = true;
    const res = await apiFetch(`/api/v1/videos/${data.video.id}/collaborators`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle }),
    }).catch(() => null);
    collabBusy = false;
    if (!res) {
      toast(t('studio.inviteFailed'), 'error');
      return;
    }
    if (res.ok) {
      collabHandle = '';
      await loadCollaborators();
      toast(t('studio.inviteSent'), 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('studio.inviteFailed'), 'error');
    }
  }

  async function removeCollab(channelId: string) {
    const res = await apiFetch(`/api/v1/videos/${data.video.id}/collaborators/${channelId}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (res?.ok) collaborators = collaborators.filter((c) => c.channel.id !== channelId);
    else toast(t('common.removeFailed'), 'error');
  }

  // publishedAt-Änderung nur senden, wenn nötig — bereits veröffentlichte Videos
  // ohne aktive Planung behalten ihr Datum (kein versehentliches Umdatieren).
  function schedulePatch(): { publishedAt?: number | null } {
    if (scheduleEnabled && scheduleValue) {
      return { publishedAt: new Date(scheduleValue).getTime() };
    }
    // Planung war aktiv und wurde deaktiviert → jetzt sofort veröffentlichen
    if (wasScheduled) return { publishedAt: Date.now() };
    return {};
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    // „Planen“ angehakt, aber kein Datum: Ohne diese Prüfung ginge kein
    // publishedAt mit und das Video erschiene sofort — entgegen dem Haken.
    // Ebenso ein Zeitpunkt in der Vergangenheit (datierte das Video zurück).
    if (scheduleEnabled && visibility === 'public') {
      const at = new Date(scheduleValue).getTime();
      if (!Number.isFinite(at) || at <= Date.now()) {
        message = {
          ok: false,
          text: t(Number.isFinite(at) ? 'studio.schedulePast' : 'studio.schedulePickDate'),
        };
        return;
      }
    }
    saving = true;
    message = null;
    // Netzfehler: ohne das bliebe `saving` stehen — der Knopf wäre gesperrt und
    // die Eingaben nur noch durch Neuladen (also gar nicht) zu retten.
    const res = await apiFetch(`/api/v1/videos/${data.video.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description,
        visibility,
        shortPreference,
        sensitiveType: sensitiveType === '' ? null : sensitiveType,
        channelId,
        tags,
        categoryId: categoryId || null,
        downloadEnabled,
        ...schedulePatch(),
      }),
    }).catch(() => null);
    saving = false;
    if (!res) {
      message = { ok: false, text: t('studio.saveFailed') };
      return;
    }
    if (res.ok) {
      const moved = channelId !== savedChannelId;
      message = {
        ok: true,
        text: moved ? t('studio.savedMoved') : t('studio.saved'),
      };
      savedChannelId = channelId;
      // Gespeicherten Stand holen: Link (/watch ↔ /shorts), Vorschaubild-Format,
      // Vorschau und Reiter folgen `data.video` — die Formularfelder nicht
      // (Stand beim Öffnen), es geht also keine Eingabe verloren
      await invalidate('app:studio-video');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      message = { ok: false, text: body?.error?.message ?? t('studio.saveFailed') };
    }
  }

  // Untertitel (WebVTT/SRT) — Liste laden, Datei hochladen, Spur entfernen
  type CaptionItem = { lang: string; label: string; url: string; autoGenerated: boolean };
  type CaptionJob = {
    lang: string;
    status: string;
    progress: number;
    kind?: 'transcribe' | 'translate';
  };
  let captions = $state<CaptionItem[]>([]);
  let captionJobs = $state<CaptionJob[]>([]);
  let captionLang = $state<string>(getLocale());
  let captionBusy = $state(false);
  let captionFileEl = $state<HTMLInputElement | undefined>();
  /** Aufräumen des laufenden Polls (null = keiner) */
  let captionPoll: (() => void) | null = null;

  async function loadCaptions() {
    const res = await apiFetch(`/api/v1/videos/${data.video.id}/captions`).catch(() => null);
    if (res?.ok) captions = ((await res.json()) as { items: CaptionItem[] }).items;
  }
  async function loadCaptionJobs() {
    const res = await apiFetch(`/api/v1/videos/${data.video.id}/captions/jobs`).catch(() => null);
    if (res?.ok) captionJobs = ((await res.json()) as { items: CaptionJob[] }).items;
  }
  // Fertige Spuren + laufende Jobs laden; solange ein Job wartet/läuft, alle 3 s
  // nachpollen (und wieder stoppen, sobald nichts mehr aktiv ist).
  // Seite verlassen: Ein Abruf, der dabei noch unterwegs ist, darf danach
  // keinen neuen Takt mehr starten — den räumte niemand mehr ab.
  let captionsGone = false;
  async function refreshCaptions() {
    try {
      await Promise.all([loadCaptions(), loadCaptionJobs()]);
    } catch {
      return; // kurz nicht erreichbar — ein laufender Takt versucht es wieder
    }
    if (captionsGone) return;
    const active = captionJobs.some((j) => j.status === 'pending' || j.status === 'processing');
    if (active && captionPoll === null) {
      captionPoll = pollWhileVisible(() => void refreshCaptions(), 3000);
    } else if (!active && captionPoll !== null) {
      captionPoll();
      captionPoll = null;
    }
  }
  onMount(() => {
    void refreshCaptions();
    return () => {
      captionsGone = true;
      captionPoll?.();
      captionPoll = null;
    };
  });

  // ── KI-Server: Spur übersetzen, Metadaten vorschlagen ───────────────
  const LANG_RE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/;
  const targetLang = $derived(captionLang.trim().toLowerCase());

  async function translateCaption(from: string) {
    const res = await apiFetch(`/api/v1/videos/${data.video.id}/captions/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: targetLang }),
    }).catch(() => null);
    if (res?.ok) {
      toast(t('studio.captionTranslateStarted'), 'success');
      await refreshCaptions();
    } else {
      const body = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      toast(body?.error?.message ?? t('studio.translationFailed'), 'error');
    }
  }

  let suggestion = $state<AiVideoSuggestion | null>(null);
  let suggestBusy = $state(false);

  function chapterStamp(seconds: number): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    const h = Math.floor(seconds / 3600);
    const m = Math.floor(seconds / 60) % 60;
    return h > 0 ? `${h}:${pad(m)}:${pad(seconds % 60)}` : `${m}:${pad(seconds % 60)}`;
  }
  const chapterLines = $derived(
    (suggestion?.chapters ?? []).map((c) => `${chapterStamp(c.seconds)} ${c.title}`).join('\n'),
  );

  async function loadSuggestion() {
    if (suggestBusy) return;
    suggestBusy = true;
    try {
      const res = await apiFetch(`/api/v1/videos/${data.video.id}/ai/suggest`, { method: 'POST' });
      if (res.ok) {
        suggestion = (await res.json()) as AiVideoSuggestion;
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('studio.aiSuggestFailed'), 'error');
      }
    } catch {
      toast(t('studio.aiSuggestFailed'), 'error');
    } finally {
      suggestBusy = false;
    }
  }

  // Übernehmen füllt nur die Formularfelder — gespeichert wird mit „Speichern“
  function applyChapters() {
    if (!chapterLines) return;
    description =
      `${description.trimEnd()}${description.trim() ? '\n\n' : ''}${chapterLines}`.slice(0, 5000);
  }
  function applyAll() {
    if (!suggestion) return;
    if (suggestion.title) title = suggestion.title;
    if (suggestion.description) description = suggestion.description;
    if (suggestion.tags.length > 0) tags = [...suggestion.tags];
    applyChapters();
    suggestion = null;
  }

  const captionJobLabel = (status: string): string =>
    status === 'processing'
      ? t('studio.captionGenerating')
      : status === 'failed'
        ? ''
        : t('studio.captionQueued');

  async function uploadCaption(file: File) {
    const lang = captionLang.trim().toLowerCase();
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(lang)) {
      toast(t('studio.captionLangInvalid'), 'error');
      return;
    }
    captionBusy = true;
    try {
      const res = await apiFetch(`/api/v1/videos/${data.video.id}/captions/${lang}`, {
        method: 'PUT',
        headers: { 'content-type': 'text/plain' },
        body: await file.text(),
      });
      if (res.ok) {
        toast(t('studio.captionSaved'), 'success');
        await loadCaptions();
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('studio.uploadFailed'), 'error');
      }
    } catch {
      toast(t('studio.uploadFailed'), 'error');
    } finally {
      captionBusy = false;
      if (captionFileEl) captionFileEl.value = '';
    }
  }

  let autoBusy = $state(false);
  async function autoCaption(langArg?: string) {
    const lang = (langArg ?? captionLang).trim().toLowerCase();
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(lang)) {
      toast(t('studio.captionLangInvalid'), 'error');
      return;
    }
    autoBusy = true;
    try {
      const res = await apiFetch(`/api/v1/videos/${data.video.id}/captions/auto`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lang }),
      });
      if (res.ok) {
        toast(t('studio.transcriptionStarted'), 'success');
        await refreshCaptions();
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('studio.transcriptionStartFailed'), 'error');
      }
    } catch {
      toast(t('studio.transcriptionStartFailed'), 'error');
    } finally {
      autoBusy = false;
    }
  }

  async function removeCaption(caption: CaptionItem) {
    const ok = await confirmDialog({
      title: t('studio.captionRemoveTitle'),
      message: t('studio.captionRemoveMessage', { label: caption.label }),
      confirmLabel: t('common.remove'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/videos/${data.video.id}/captions/${caption.lang}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (res?.ok) captions = captions.filter((c) => c.lang !== caption.lang);
    else toast(t('common.removeFailed'), 'error');
  }

  async function deleteVideo() {
    const ok = await confirmDialog({
      title: t('studio.deleteVideoTitle'),
      message: t('studio.deleteVideoMessage', { title: data.video.title }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/videos/${data.video.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    // Nur bei Erfolg weg von der Seite — sonst gingen mit der Fehlermeldung
    // auch noch die ungespeicherten Eingaben verloren
    if (!res?.ok) {
      toast(t('studio.deleteFailed'), 'error');
      return;
    }
    toast(t('studio.videoDeleted'), 'success');
    await goto('/studio');
  }
</script>

<svelte:head>
  <title>{pageTitle(t('studio.editVideoPageTitle'))}</title>
</svelte:head>

<div class="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
  <div class="min-w-0">
    <div class="mb-6">
      <span class="mb-1 block text-sm text-zinc-400">
        {t('studio.thumbnailLabel', { ratio: data.video.isShort ? '9:16' : '16:9' })}
      </span>
      <ImageCropUpload
        endpoint="/api/v1/videos/{data.video.id}/thumbnail"
        aspect={data.video.isShort ? 9 / 16 : 16 / 9}
        shape={data.video.isShort ? 'portrait' : 'banner'}
        label={t('studio.changeThumbnail')}
        currentUrl={data.video.thumbnailUrl}
      />
    </div>

    <div class="mb-6">
      <span class="mb-1 block text-sm text-zinc-400">{t('studio.captions')}</span>
      {#if captions.length > 0}
        <ul class="mb-2 space-y-1">
          {#each captions as caption (caption.lang)}
            <li
              class="border-line bg-surface-2/40 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm"
            >
              <span class="font-medium">{caption.label}</span>
              <span class="text-xs text-zinc-500 uppercase">{caption.lang}</span>
              {#if caption.autoGenerated}
                <span class="bg-surface-3 rounded px-1.5 py-0.5 text-[10px] text-zinc-400">
                  {t('studio.captionAuto')}
                </span>
              {/if}
              <span class="ml-auto"></span>
              {#if data.config?.ai && LANG_RE.test(targetLang) && targetLang !== caption.lang}
                <button
                  type="button"
                  onclick={() => translateCaption(caption.lang)}
                  title={t('studio.captionTranslateTo')}
                  class="text-xs text-zinc-300 hover:underline"
                >
                  {t('studio.captionTranslate')} → <span class="uppercase">{targetLang}</span>
                </button>
              {/if}
              <button
                type="button"
                onclick={() => removeCaption(caption)}
                class="text-xs text-red-400 hover:underline"
              >
                {t('common.remove')}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      {#if captionJobs.length > 0}
        <ul class="mb-2 space-y-1">
          {#each captionJobs as job (`${job.kind ?? 'transcribe'}:${job.lang}`)}
            <li
              class="border-line bg-surface-2/40 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm"
            >
              <span class="text-xs text-zinc-500 uppercase">{job.lang}</span>
              {#if job.status === 'failed'}
                {#if job.kind === 'translate'}
                  <span class="text-red-400">{t('studio.translationFailed')}</span>
                {:else}
                  <span class="text-red-400">{t('studio.transcriptionFailed')}</span>
                  <button
                    type="button"
                    onclick={() => autoCaption(job.lang)}
                    class="ml-auto text-xs text-zinc-300 hover:underline"
                  >
                    {t('menu.retry')}
                  </button>
                {/if}
              {:else}
                <span class="text-zinc-400">
                  {job.kind === 'translate'
                    ? t('studio.captionTranslating')
                    : captionJobLabel(job.status)}
                </span>
                {#if job.status === 'processing'}
                  <div class="bg-surface-3 ml-auto h-1.5 w-28 overflow-hidden rounded-full">
                    <div
                      class="bg-accent h-full rounded-full transition-[width] duration-500"
                      style="width: {job.progress}%"
                    ></div>
                  </div>
                  <span class="w-9 text-right text-xs text-zinc-500 tabular-nums">
                    {job.progress}%
                  </span>
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
      <div class="flex flex-wrap items-center gap-2">
        <input
          type="text"
          bind:value={captionLang}
          maxlength="12"
          aria-label={t('studio.langCode')}
          placeholder={getLocale()}
          class="border-line bg-surface-2 focus:border-accent w-20 rounded-lg border px-3 py-2 text-sm outline-none"
        />
        <input
          type="file"
          hidden
          accept=".vtt,.srt,text/vtt"
          bind:this={captionFileEl}
          onchange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (file) void uploadCaption(file);
          }}
        />
        <button
          type="button"
          onclick={() => captionFileEl?.click()}
          disabled={captionBusy}
          class="border-line bg-surface-2 hover:bg-surface-3 rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
        >
          {captionBusy ? t('studio.captionUploading') : t('studio.captionUpload')}
        </button>
        {#if data.video.status === 'ready'}
          <button
            type="button"
            onclick={() => autoCaption()}
            disabled={autoBusy}
            class="border-line bg-surface-2 hover:bg-surface-3 rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
          >
            {autoBusy ? t('studio.captionAutoStarting') : t('studio.captionAutoGenerate')}
          </button>
        {/if}
      </div>
      <p class="mt-1 text-xs text-zinc-500">
        {t('studio.captionHint')}
      </p>
    </div>

    {#if data.config?.ai && captions.length > 0}
      <div class="border-line bg-surface-2/40 mb-6 rounded-xl border p-4">
        <div class="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onclick={() => void loadSuggestion()}
            disabled={suggestBusy}
            class="border-line bg-surface-2 hover:bg-surface-3 rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
          >
            {suggestBusy ? t('studio.aiSuggesting') : t('studio.aiSuggest')}
          </button>
          {#if suggestion}
            <button
              type="button"
              onclick={applyAll}
              class="bg-accent rounded-lg px-3 py-2 text-sm font-medium text-white"
            >
              {t('studio.aiApplyAll')}
            </button>
            <button
              type="button"
              onclick={() => (suggestion = null)}
              class="text-sm text-zinc-400 hover:underline"
            >
              {t('studio.aiDiscard')}
            </button>
          {/if}
        </div>
        {#if suggestion}
          {@const s = suggestion}
          <dl class="mt-4 space-y-3 text-sm" aria-label={t('studio.aiSuggestion')}>
            {#if s.title}
              <div>
                <dt class="mb-1 flex items-center gap-3 text-xs text-zinc-500">
                  {t('common.title')}
                  <button
                    type="button"
                    onclick={() => (title = s.title)}
                    class="text-accent-text hover:underline"
                  >
                    {t('studio.aiApply')}
                  </button>
                </dt>
                <dd>{s.title}</dd>
              </div>
            {/if}
            {#if s.description}
              <div>
                <dt class="mb-1 flex items-center gap-3 text-xs text-zinc-500">
                  {t('common.description')}
                  <button
                    type="button"
                    onclick={() => (description = s.description)}
                    class="text-accent-text hover:underline"
                  >
                    {t('studio.aiApply')}
                  </button>
                </dt>
                <dd class="whitespace-pre-line">{s.description}</dd>
              </div>
            {/if}
            {#if s.tags.length > 0}
              <div>
                <dt class="mb-1 flex items-center gap-3 text-xs text-zinc-500">
                  {t('studio.aiTags')}
                  <button
                    type="button"
                    onclick={() => (tags = [...s.tags])}
                    class="text-accent-text hover:underline"
                  >
                    {t('studio.aiApply')}
                  </button>
                </dt>
                <dd class="flex flex-wrap gap-1.5">
                  {#each s.tags as tag (tag)}
                    <span class="bg-surface-3 rounded-full px-2 py-0.5 text-xs">#{tag}</span>
                  {/each}
                </dd>
              </div>
            {/if}
            {#if chapterLines}
              <div>
                <dt class="mb-1 flex items-center gap-3 text-xs text-zinc-500">
                  {t('studio.aiChapters')}
                  <button
                    type="button"
                    onclick={applyChapters}
                    class="text-accent-text hover:underline"
                  >
                    {t('studio.aiChaptersAppend')}
                  </button>
                </dt>
                <dd class="whitespace-pre-line tabular-nums">{chapterLines}</dd>
              </div>
            {/if}
          </dl>
        {:else}
          <p class="mt-2 text-xs text-zinc-500">{t('studio.aiSuggestHint')}</p>
        {/if}
      </div>
    {/if}

    <form onsubmit={save} class="space-y-4">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('common.title')}</span>
        <input
          type="text"
          bind:value={title}
          required
          maxlength="120"
          class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('common.description')}</span>
        <textarea
          bind:value={description}
          rows="6"
          maxlength="5000"
          class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        ></textarea>
      </label>
      <div>
        <span class="mb-1 block text-sm text-zinc-400">{t('studio.tagsMax')}</span>
        <TagInput bind:tags />
      </div>
      <div>
        <label class="block max-w-xs">
          <span class="mb-1 block text-sm text-zinc-400">{t('studio.visibilityLabel')}</span>
          <Select
            value={visibility}
            onChange={(v) => (visibility = v as VideoVisibility)}
            options={[
              { value: 'public', label: t('studio.visibilityPublic') },
              { value: 'unlisted', label: t('studio.visibilityUnlistedLink') },
              { value: 'private', label: t('studio.visibilityPrivate') },
              { value: 'circle', label: t('studio.visibilityCircleLong') },
            ]}
          />
          <p class="mt-1 text-xs text-zinc-500">{visibilityHint}</p>
        </label>

        {#if visibility === 'circle'}
          <div class="border-line bg-surface-2/40 mt-3 rounded-xl border p-4">
            <AudiencePicker
              baseUrl={`/api/v1/videos/${data.video.id}/audience-members`}
              emptyHint={t('studio.circleEmptyVideo')}
            />
            <p class="mt-3 text-xs text-zinc-500">
              {t('studio.circleHint')}
            </p>
          </div>
        {/if}
      </div>

      <label class="block max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">{t('studio.formatLabel')}</span>
        <Select
          value={shortPreference}
          onChange={(v) => (shortPreference = v as ShortPreference)}
          options={[
            {
              value: 'auto',
              label: t('studio.formatAuto', {
                limit: shortLimitText(data.config?.shortMaxSeconds),
              }),
            },
            { value: 'short', label: 'Short' },
            { value: 'video', label: t('studio.video') },
          ]}
        />
        <p class="mt-1 text-xs text-zinc-500">
          {t('studio.currentKind', { kind: data.video.isShort ? 'Short' : t('studio.video') })}
        </p>
      </label>

      <label class="block max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">{t('studio.sensitiveLabel')}</span>
        <Select
          value={sensitiveType}
          onChange={(v) => (sensitiveType = v as '' | 'other' | 'violent' | 'sexual')}
          options={[
            { value: '', label: t('studio.sensitiveNo') },
            { value: 'other', label: t('studio.sensitiveOther') },
            { value: 'violent', label: t('studio.sensitiveViolent') },
            { value: 'sexual', label: t('studio.sensitiveSexual') },
          ]}
        />
        <p class="mt-1 text-xs text-zinc-500">
          {t('studio.sensitiveHint')}
        </p>
      </label>

      <label class="block max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">{t('common.category')}</span>
        <Select
          bind:value={categoryId}
          options={data.categories.map((category) => ({
            value: category.id,
            label: categoryName(category),
          }))}
          placeholder={t('studio.noCategory')}
        />
      </label>

      <label class="flex max-w-md items-center gap-2 text-sm">
        <input type="checkbox" bind:checked={downloadEnabled} class="accent-accent h-4 w-4" />
        {t('studio.allowDownload')}
      </label>

      <div class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('studio.coProducers')}</span>
        <p class="mb-2 text-xs text-zinc-500">{t('studio.coProducersHint')}</p>
        <div class="relative mb-2 max-w-md">
          <div class="flex gap-2">
            <input
              type="text"
              bind:value={collabHandle}
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              placeholder={t('studio.searchChannelPlaceholder')}
              oninput={onCollabInput}
              onfocus={onCollabInput}
              onblur={() => setTimeout(() => (collabSuggestOpen = false), 150)}
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  collabSuggestOpen = false;
                  void inviteCollab();
                }
              }}
              class="border-line bg-surface-2 focus:border-accent flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
            />
            <button
              type="button"
              onclick={inviteCollab}
              disabled={collabBusy || !collabHandle.trim()}
              class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {t('studio.invite')}
            </button>
          </div>
          {#if collabSuggestOpen && collabSuggestions.length > 0}
            <ul
              class="border-line bg-surface-2 absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-lg border py-1 shadow-xl"
            >
              {#each collabSuggestions as ch (ch.id)}
                <li>
                  <button
                    type="button"
                    onclick={() => pickCollab(ch.handle)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-1.5 text-left"
                  >
                    <span class="h-7 w-7 shrink-0 overflow-hidden rounded-full">
                      {#if ch.avatarUrl}
                        <img
                          src={resolveUrl(ch.avatarUrl)}
                          alt=""
                          class="h-full w-full object-cover"
                        />
                      {:else}
                        <span
                          class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
                        >
                          {ch.name.slice(0, 1).toUpperCase()}
                        </span>
                      {/if}
                    </span>
                    <span class="min-w-0">
                      <span class="block truncate text-sm font-medium">{ch.name}</span>
                      <span class="block truncate text-xs text-zinc-500">@{ch.handle}</span>
                    </span>
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
        {#if collaborators.length > 0}
          <ul class="max-w-md space-y-1.5">
            {#each collaborators as collab (collab.channel.id)}
              <li
                class="border-line bg-surface-2 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm"
              >
                <span class="min-w-0 flex-1 truncate">
                  {collab.channel.name}
                  <span class="text-zinc-500">@{collab.channel.handle}</span>
                </span>
                <span
                  class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium {collab.status ===
                  'accepted'
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-amber-500/15 text-amber-400'}"
                >
                  {collab.status === 'accepted'
                    ? t('studio.collabAcceptedBadge')
                    : t('studio.collabPending')}
                </span>
                <button
                  type="button"
                  onclick={() => removeCollab(collab.channel.id)}
                  class="shrink-0 text-zinc-400 hover:text-red-400"
                  aria-label={t('common.remove')}
                  title={t('common.remove')}
                >
                  <svg
                    viewBox="0 0 24 24"
                    class="h-4 w-4"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>

      {#if data.myChannels.length > 1}
        <label class="block max-w-xs">
          <span class="mb-1 block text-sm text-zinc-400">{t('studio.channel')}</span>
          <Select
            bind:value={channelId}
            options={data.myChannels.map((myChannel) => ({
              value: myChannel.id,
              label: `${myChannel.name} (@${myChannel.handle})`,
            }))}
          />
          {#if channelId !== savedChannelId}
            <span class="mt-1 block text-xs text-amber-400">
              {t('studio.moveOnSave')}
            </span>
          {/if}
        </label>
      {/if}

      {#if visibility === 'public'}
        <div class="border-line bg-surface-2 max-w-md rounded-xl border p-4">
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={scheduleEnabled} class="accent-accent h-4 w-4" />
            {t('studio.schedule')}
          </label>
          {#if scheduleEnabled}
            <div class="mt-3">
              <DateTimePicker bind:value={scheduleValue} />
            </div>
            {#if alreadyPublished}
              <p class="mt-2 text-xs text-amber-400">
                {t('studio.scheduleAlreadyPublished')}
              </p>
            {/if}
          {:else if wasScheduled}
            <p class="mt-2 text-xs text-zinc-500">
              {t('studio.scheduleRemoved')}
            </p>
          {/if}
        </div>
      {/if}

      {#if message}
        <p
          class="rounded-lg px-4 py-3 text-sm {message.ok
            ? 'bg-emerald-500/15 text-emerald-400'
            : 'bg-red-500/15 text-red-400'}"
        >
          {message.text}
        </p>
      {/if}

      <div class="flex flex-wrap items-center justify-between gap-2">
        <button
          type="submit"
          disabled={saving}
          class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {saving ? t('studio.saving') : t('common.save')}
        </button>
        <button
          type="button"
          onclick={deleteVideo}
          class="rounded-lg border border-red-500/40 px-4 py-2.5 text-sm font-medium text-red-400 hover:bg-red-500/10"
        >
          {t('studio.deleteVideo')}
        </button>
      </div>
    </form>
  </div>

  <!-- Rechte Spalte: Vorschau + Eckdaten (YT-Studio-Stil) -->
  <aside class="order-first space-y-4 lg:order-none lg:sticky lg:top-4 lg:self-start">
    <div class="border-line bg-surface-2 overflow-hidden rounded-2xl border">
      {#if data.video.status === 'ready' && data.video.hlsUrl}
        <div class={data.video.isShort ? 'mx-auto w-full max-w-[280px]' : ''}>
          <Player
            src={resolveUrl(data.video.hlsUrl)}
            poster={resolveUrl(data.video.thumbnailUrl)}
            showTheaterButton={false}
            portrait={data.video.isShort}
            compact
            mediaSession={false}
          />
        </div>
      {:else}
        <div
          class="bg-surface-3 flex aspect-video items-center justify-center text-sm text-zinc-400"
        >
          {data.video.status === 'failed' ? t('studio.processingFailed') : t('studio.processing')}
        </div>
      {/if}
      <div class="space-y-3 p-4 text-sm">
        <div>
          <p class="text-xs text-zinc-500">{t('studio.videoLink')}</p>
          <div class="flex min-w-0 items-center gap-2">
            <a
              href={videoPath}
              class="text-accent-text min-w-0 truncate hover:underline"
              target="_blank"
              rel="noopener"
            >
              {shareUrl}
            </a>
            <button
              type="button"
              onclick={copyLink}
              class="hover:bg-surface-3 shrink-0 rounded-md p-1.5 text-zinc-400 hover:text-zinc-100"
              aria-label={t('studio.copyLink')}
            >
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path d="M5 15V5a2 2 0 0 1 2-2h10" />
              </svg>
            </button>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <p class="text-xs text-zinc-500">{t('studio.statusLabel')}</p>
            <p class="font-medium">
              {data.video.status === 'ready'
                ? t('studio.statusDone')
                : data.video.status === 'failed'
                  ? t('studio.statusFailed')
                  : t('studio.statusInProcessing')}
            </p>
          </div>
          <div>
            <p class="text-xs text-zinc-500">{t('studio.formatLabel')}</p>
            <p class="font-medium">{data.video.isShort ? 'Short' : t('studio.video')}</p>
          </div>
          <div>
            <p class="text-xs text-zinc-500">{t('studio.duration')}</p>
            <p class="font-medium">
              {data.video.durationSeconds === null
                ? '—'
                : formatDuration(data.video.durationSeconds)}
            </p>
          </div>
          <div>
            <p class="text-xs text-zinc-500">{t('studio.views')}</p>
            <p class="font-medium">{formatViews(data.video.views)}</p>
          </div>
        </div>
      </div>
    </div>
  </aside>
</div>
