<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { invalidateAll } from '$app/navigation';
  import type { VideoStatus, VideoVisibility } from '@meshtube/shared';
  import { formatRelativeTime } from '$lib/format';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  let { data } = $props();

  // Solange Videos verarbeitet werden, Status alle 5 s aktualisieren
  $effect(() => {
    const active = data.videos.some((v) => v.status === 'queued' || v.status === 'processing');
    if (!active) return;
    const timer = setInterval(() => void invalidateAll(), 5000);
    return () => clearInterval(timer);
  });

  const statusLabels: Record<VideoStatus, { label: string; class: string }> = {
    uploading: { label: 'Upload läuft', class: 'bg-zinc-500/15 text-zinc-400' },
    queued: { label: 'Warteschlange', class: 'bg-amber-500/15 text-amber-400' },
    processing: { label: 'Verarbeitung', class: 'bg-blue-500/15 text-blue-400' },
    ready: { label: 'Bereit', class: 'bg-emerald-500/15 text-emerald-400' },
    failed: { label: 'Fehlgeschlagen', class: 'bg-red-500/15 text-red-400' },
  };
  const visibilityLabels: Record<VideoVisibility, string> = {
    public: 'Öffentlich',
    unlisted: 'Nicht gelistet',
    private: 'Privat',
  };

  async function deleteVideo(id: string, title: string) {
    const ok = await confirmDialog({
      title: 'Video löschen?',
      message: `„${title}" wird endgültig gelöscht — inklusive aller Dateien.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/videos/${id}`, { method: 'DELETE' });
    if (res.ok) toast('Video gelöscht.', 'success');
    else toast('Löschen fehlgeschlagen.', 'error');
    await invalidateAll();
  }
</script>

<svelte:head>
  <title>Studio — MeshTube</title>
</svelte:head>

<div class="mb-6 flex items-center justify-between">
  <h1 class="flex items-center gap-2 text-2xl font-bold">
    <svg
      class="text-accent h-6 w-6"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M4.5 6h8A1.5 1.5 0 0 1 14 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 3 16.5v-9A1.5 1.5 0 0 1 4.5 6z"
      />
      <path stroke-linecap="round" stroke-linejoin="round" d="M14 10.2 21 7v10l-7-3.2" />
    </svg>
    Studio — Meine Videos
  </h1>
  <div class="flex gap-2">
    {#if data.config?.livestreaming}
      <a
        href="/studio/live"
        class="flex items-center gap-1.5 rounded-full border border-red-500/40 px-4 py-1.5 text-sm font-medium text-red-400 hover:bg-red-500/10"
      >
        <span class="h-1.5 w-1.5 rounded-full bg-red-500"></span>
        Live gehen
      </a>
    {/if}
    <a
      href="/studio/channels"
      class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm font-medium"
    >
      Meine Kanäle
    </a>
    <a
      href="/upload"
      class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white"
    >
      + Upload
    </a>
  </div>
</div>

{#if data.videos.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="mb-2 font-medium">Noch keine Videos</p>
    <p class="text-sm">
      Lade dein erstes Video über <a href="/upload" class="text-accent underline">Upload</a> hoch.
    </p>
  </div>
{:else}
  <div class="border-line overflow-x-auto rounded-xl border">
    <table class="w-full min-w-[640px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <th class="px-4 py-3">Video</th>
          <th class="px-4 py-3">Kanal</th>
          <th class="px-4 py-3">Status</th>
          <th class="px-4 py-3">Sichtbarkeit</th>
          <th class="px-4 py-3">Erstellt</th>
          <th class="px-4 py-3 text-right">Aktionen</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each data.videos as video (video.id)}
          <tr class="hover:bg-surface-2/50">
            <td class="px-4 py-3">
              <a href="/watch/{video.id}" class="group flex items-center gap-3">
                <div class="bg-surface-3 h-10 w-[71px] shrink-0 overflow-hidden rounded">
                  {#if video.thumbnailUrl}
                    <img
                      src={resolveUrl(video.thumbnailUrl)}
                      alt=""
                      class="h-full w-full object-cover"
                    />
                  {/if}
                </div>
                <span class="line-clamp-2 max-w-64 font-medium group-hover:underline">
                  {video.title}
                </span>
              </a>
            </td>
            <td class="px-4 py-3 text-zinc-400">@{video.channel.handle}</td>
            <td class="px-4 py-3">
              <span
                class="rounded-full px-2.5 py-1 text-xs font-medium {statusLabels[video.status]
                  .class}"
              >
                {statusLabels[video.status].label}{video.status === 'processing' &&
                video.processingProgress !== undefined
                  ? ` ${video.processingProgress} %`
                  : ''}
              </span>
            </td>
            <td class="px-4 py-3 text-zinc-400">
              {visibilityLabels[video.visibility]}
              {#if video.publishedAt !== null && video.publishedAt > Date.now()}
                <span class="mt-0.5 block text-xs text-amber-400">
                  Geplant: {new Date(video.publishedAt).toLocaleString('de-DE', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                </span>
              {/if}
            </td>
            <td class="px-4 py-3 text-zinc-400">{formatRelativeTime(video.createdAt)}</td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
              <a href="/studio/videos/{video.id}" class="text-accent text-sm hover:underline">
                Bearbeiten
              </a>
              <button
                onclick={() => deleteVideo(video.id, video.title)}
                class="ml-3 text-sm text-red-400 hover:underline"
              >
                Löschen
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
