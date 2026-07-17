<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import * as tus from 'tus-js-client';
  import type { PublicChannel, PublicVideo, VideoVisibility } from '@meshtube/shared';
  import TagInput from '$lib/components/TagInput.svelte';

  let { data } = $props();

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
  let tags = $state<string[]>([]);
  let saving = $state(false);
  let saved = $state(false);

  onMount(async () => {
    if (!data.user) {
      await goto('/login');
      return;
    }
    const res = await fetch('/api/v1/channels/mine');
    if (res.ok) {
      channels = (await res.json()) as PublicChannel[];
      selectedChannelId = channels.find((c) => c.isDefault)?.id ?? channels[0]?.id ?? '';
    }
  });

  async function startUpload(file: File) {
    if (!selectedChannelId) return;
    error = null;
    const res = await fetch('/api/v1/videos', {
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

    upload = new tus.Upload(file, {
      endpoint: '/api/v1/upload',
      metadata: { videoId: video.id, filename: file.name, filetype: file.type },
      retryDelays: [0, 1000, 3000, 5000, 10000],
      onProgress: (sent, total) => {
        progress = Math.round((sent / total) * 100);
      },
      onSuccess: () => {
        uploadDone = true;
      },
      onError: (err) => {
        error = `Upload-Fehler: ${err.message ?? err}`;
      },
    });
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
    const res = await fetch(`/api/v1/videos/${video.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, description, visibility, tags }),
    });
    saving = false;
    if (res.ok) {
      saved = true;
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      error = body?.error?.message ?? 'Speichern fehlgeschlagen.';
    }
  }
</script>

<svelte:head>
  <title>Video hochladen — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
  <h1 class="mb-6 text-2xl font-bold">Video hochladen</h1>

  {#if !video}
    <label class="mb-4 block max-w-xs">
      <span class="mb-1 block text-sm text-zinc-400">Kanal</span>
      <select
        bind:value={selectedChannelId}
        class="border-line bg-surface-2 w-full rounded-lg border px-3 py-2 text-sm outline-none"
      >
        {#each channels as channel (channel.id)}
          <option value={channel.id}>{channel.name} (@{channel.handle})</option>
        {/each}
      </select>
    </label>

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
      <input
        id="upload-file-input"
        type="file"
        accept=".mp4,.mkv,.webm,.mov,video/*"
        class="hidden"
        onchange={onFileSelected}
      />
    </div>
  {:else}
    <div class="border-line bg-surface-2 mb-6 rounded-2xl border p-5">
      <div class="mb-2 flex items-center justify-between text-sm">
        <span class="font-medium">
          {#if uploadDone}
            ✅ Upload abgeschlossen — Video wird verarbeitet
          {:else if paused}
            ⏸ Pausiert bei {progress} %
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
        <select
          bind:value={visibility}
          class="border-line bg-surface-2 w-full rounded-lg border px-3 py-2 text-sm outline-none"
        >
          <option value="public">Öffentlich</option>
          <option value="unlisted">Nicht gelistet (nur per Link)</option>
          <option value="private">Privat</option>
        </select>
      </label>

      {#if error}
        <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
      {/if}
      {#if saved}
        <p class="rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400">
          Gespeichert! Das Video erscheint, sobald das Transcoding abgeschlossen ist.
          <a href="/studio" class="font-semibold underline">Zum Studio</a>
        </p>
      {/if}

      <button
        type="submit"
        disabled={saving}
        class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
      >
        {saving ? 'Speichert …' : 'Details speichern'}
      </button>
    </form>
  {/if}

  {#if error && !video}
    <p class="mt-4 rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
  {/if}
</div>
