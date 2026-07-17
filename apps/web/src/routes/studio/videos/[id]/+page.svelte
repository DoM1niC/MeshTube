<script lang="ts">
  import { apiFetch } from '$lib/api';
  import { goto } from '$app/navigation';
  import type { VideoVisibility } from '@meshtube/shared';
  import DateTimePicker from '$lib/components/DateTimePicker.svelte';
  import ImageCropUpload from '$lib/components/ImageCropUpload.svelte';
  import TagInput from '$lib/components/TagInput.svelte';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  let { data } = $props();

  function toLocalInput(ts: number): string {
    return new Date(ts - new Date(ts).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  // War das Video beim Laden für die Zukunft geplant (also noch nicht veröffentlicht)?
  const wasScheduled = data.video.publishedAt !== null && data.video.publishedAt > Date.now();
  // Bereits veröffentlicht? Dann ist „Planen" ein nachträgliches Zurückstellen.
  const alreadyPublished = data.video.publishedAt !== null && data.video.publishedAt <= Date.now();

  let title = $state(data.video.title);
  let description = $state(data.video.description);
  let visibility = $state<VideoVisibility>(data.video.visibility);
  let channelId = $state(data.video.channel.id);
  // zuletzt gespeicherter Kanal (für den Verschieben-Hinweis)
  let savedChannelId = $state(data.video.channel.id);
  let tags = $state<string[]>([...data.video.tags]);
  let categoryId = $state<string>(data.video.category?.id ?? '');
  let downloadEnabled = $state(data.video.downloadEnabled);
  let scheduleEnabled = $state(wasScheduled);
  let scheduleValue = $state(wasScheduled ? toLocalInput(data.video.publishedAt!) : '');
  let saving = $state(false);
  let message = $state<{ ok: boolean; text: string } | null>(null);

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
    saving = true;
    message = null;
    const res = await apiFetch(`/api/v1/videos/${data.video.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description,
        visibility,
        channelId,
        tags,
        categoryId: categoryId || null,
        downloadEnabled,
        ...schedulePatch(),
      }),
    });
    saving = false;
    if (res.ok) {
      const moved = channelId !== savedChannelId;
      message = {
        ok: true,
        text: moved ? 'Gespeichert — Video wurde verschoben.' : 'Gespeichert.',
      };
      savedChannelId = channelId;
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      message = { ok: false, text: body?.error?.message ?? 'Speichern fehlgeschlagen.' };
    }
  }

  async function deleteVideo() {
    const ok = await confirmDialog({
      title: 'Video löschen?',
      message: `„${data.video.title}" wird endgültig gelöscht — inklusive aller Dateien.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/videos/${data.video.id}`, { method: 'DELETE' });
    if (res.ok) toast('Video gelöscht.', 'success');
    else toast('Löschen fehlgeschlagen.', 'error');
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

    <label class="block max-w-xs">
      <span class="mb-1 block text-sm text-zinc-400">Kategorie</span>
      <select
        bind:value={categoryId}
        class="border-line bg-surface-2 w-full rounded-lg border px-3 py-2 text-sm outline-none"
      >
        <option value="">Ohne Kategorie</option>
        {#each data.categories as category (category.id)}
          <option value={category.id}>{category.name}</option>
        {/each}
      </select>
    </label>

    <label class="flex max-w-md items-center gap-2 text-sm">
      <input type="checkbox" bind:checked={downloadEnabled} class="accent-accent h-4 w-4" />
      Download erlauben
    </label>

    {#if data.myChannels.length > 1}
      <label class="block max-w-xs">
        <span class="mb-1 block text-sm text-zinc-400">Kanal</span>
        <select
          bind:value={channelId}
          class="border-line bg-surface-2 w-full rounded-lg border px-3 py-2 text-sm outline-none"
        >
          {#each data.myChannels as myChannel (myChannel.id)}
            <option value={myChannel.id}>{myChannel.name} (@{myChannel.handle})</option>
          {/each}
        </select>
        {#if channelId !== savedChannelId}
          <span class="mt-1 block text-xs text-amber-400">
            Beim Speichern wird das Video auf diesen Kanal verschoben.
          </span>
        {/if}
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
          {#if alreadyPublished}
            <p class="mt-2 text-xs text-amber-400">
              Das Video ist bereits veröffentlicht. Mit einem Zeitpunkt in der Zukunft wird es bis
              dahin wieder verborgen (wie privat).
            </p>
          {/if}
        {:else if wasScheduled}
          <p class="mt-2 text-xs text-zinc-500">
            Planung entfernt — beim Speichern wird das Video sofort veröffentlicht.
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
