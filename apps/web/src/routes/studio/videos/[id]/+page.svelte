<script lang="ts">
  import { goto } from '$app/navigation';
  import type { VideoVisibility } from '@meshtube/shared';
  import ImageCropUpload from '$lib/components/ImageCropUpload.svelte';
  import TagInput from '$lib/components/TagInput.svelte';

  let { data } = $props();

  let title = $state(data.video.title);
  let description = $state(data.video.description);
  let visibility = $state<VideoVisibility>(data.video.visibility);
  let tags = $state<string[]>([...data.video.tags]);
  let saving = $state(false);
  let message = $state<{ ok: boolean; text: string } | null>(null);

  async function save(event: SubmitEvent) {
    event.preventDefault();
    saving = true;
    message = null;
    const res = await fetch(`/api/v1/videos/${data.video.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, description, visibility, tags }),
    });
    saving = false;
    if (res.ok) {
      message = { ok: true, text: 'Gespeichert.' };
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      message = { ok: false, text: body?.error?.message ?? 'Speichern fehlgeschlagen.' };
    }
  }

  async function deleteVideo() {
    if (!confirm(`„${data.video.title}" wirklich löschen?`)) return;
    await fetch(`/api/v1/videos/${data.video.id}`, { method: 'DELETE' });
    await goto('/studio');
  }
</script>

<svelte:head>
  <title>Video bearbeiten — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
  <a href="/studio" class="mb-4 inline-block text-sm text-zinc-400 hover:underline">← Studio</a>
  <h1 class="mb-6 text-2xl font-bold">Video bearbeiten</h1>

  <div class="mb-6">
    <span class="mb-1 block text-sm text-zinc-400">Thumbnail (16:9)</span>
    <ImageCropUpload
      endpoint="/api/v1/videos/{data.video.id}/thumbnail"
      aspect={16 / 9}
      shape="banner"
      label="Thumbnail ändern"
      currentUrl={data.video.thumbnailUrl}
    />
  </div>

  <form onsubmit={save} class="space-y-4">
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
        rows="6"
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

    {#if message}
      <p
        class="rounded-lg px-4 py-3 text-sm {message.ok
          ? 'bg-emerald-500/15 text-emerald-400'
          : 'bg-red-500/15 text-red-400'}"
      >
        {message.text}
      </p>
    {/if}

    <div class="flex items-center justify-between">
      <button
        type="submit"
        disabled={saving}
        class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
      >
        {saving ? 'Speichert …' : 'Speichern'}
      </button>
      <button
        type="button"
        onclick={deleteVideo}
        class="rounded-lg border border-red-500/40 px-4 py-2.5 text-sm font-medium text-red-400 hover:bg-red-500/10"
      >
        Video löschen
      </button>
    </div>
  </form>
</div>
