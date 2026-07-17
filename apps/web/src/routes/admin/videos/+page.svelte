<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { invalidateAll } from '$app/navigation';
  import type { VideoStatus, VideoVisibility } from '@meshtube/shared';
  import { formatRelativeTime } from '$lib/format';
  import MoveVideoDialog from '$lib/components/MoveVideoDialog.svelte';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import type { AdminVideo, AdminVideoList } from './+page';

  let { data } = $props();

  let statusFilter = $state('');
  let query = $state('');
  let filterResults = $state<AdminVideo[] | null>(null);
  const videos = $derived(filterResults ?? data.videos.items);

  // „Verschieben"-Modal
  let moveOpen = $state(false);
  let moveVideo = $state<{ id: string; title: string; channelId: string } | null>(null);

  function openMove(video: AdminVideo) {
    moveVideo = { id: video.id, title: video.title, channelId: video.channel.id };
    moveOpen = true;
  }

  async function afterMove() {
    await invalidateAll();
    await runFilter();
  }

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

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void runFilter(), 300);
  }

  async function runFilter() {
    const params: string[] = [];
    if (statusFilter) params.push(`status=${encodeURIComponent(statusFilter)}`);
    const q = query.trim();
    if (q) params.push(`q=${encodeURIComponent(q)}`);
    if (params.length === 0) {
      filterResults = null;
      return;
    }
    const res = await apiFetch(`/api/v1/admin/videos?${params.join('&')}`);
    if (res.ok) filterResults = ((await res.json()) as AdminVideoList).items;
  }

  async function deleteVideo(video: AdminVideo) {
    const ok = await confirmDialog({
      title: 'Video löschen?',
      message: `„${video.title}" wird endgültig gelöscht — inklusive aller Dateien.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/videos/${video.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast('Video gelöscht.', 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Löschen fehlgeschlagen.', 'error');
    }
    await invalidateAll();
    await runFilter();
  }
</script>

<svelte:head>
  <title>Admin: Videos — MeshTube</title>
</svelte:head>

<div class="mb-4 flex flex-wrap gap-3">
  <select
    bind:value={statusFilter}
    onchange={() => void runFilter()}
    class="border-line bg-surface-2 focus:border-accent rounded-lg border px-3 py-2 text-sm outline-none"
  >
    <option value="">Alle Status</option>
    <option value="queued">Warteschlange</option>
    <option value="processing">Verarbeitung</option>
    <option value="ready">Bereit</option>
    <option value="failed">Fehlgeschlagen</option>
  </select>
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder="Videos suchen …"
    class="border-line bg-surface-2 focus:border-accent w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none"
  />
</div>

{#if videos.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">Keine Videos gefunden</p>
  </div>
{:else}
  <div class="border-line overflow-x-auto rounded-xl border">
    <table class="w-full min-w-[840px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <th class="px-4 py-3">Video</th>
          <th class="px-4 py-3">Kanal</th>
          <th class="px-4 py-3">Status</th>
          <th class="px-4 py-3">Sichtbarkeit</th>
          <th class="px-4 py-3">Quelle</th>
          <th class="px-4 py-3">Erstellt</th>
          <th class="px-4 py-3 text-right">Aktionen</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each videos as video (video.id)}
          <tr class="hover:bg-surface-2/50">
            <td class="px-4 py-3">
              <div class="flex items-center gap-3">
                <div class="bg-surface-3 h-10 w-[71px] shrink-0 overflow-hidden rounded">
                  {#if video.thumbnailUrl}
                    <img
                      src={resolveUrl(video.thumbnailUrl)}
                      alt=""
                      class="h-full w-full object-cover"
                    />
                  {/if}
                </div>
                <a
                  href="/watch/{video.id}"
                  class="line-clamp-2 max-w-64 font-medium hover:underline"
                >
                  {video.title}
                </a>
              </div>
            </td>
            <td class="px-4 py-3">
              <a href="/channel/@{video.channel.handle}" class="text-zinc-400 hover:underline">
                @{video.channel.handle}
              </a>
            </td>
            <td class="px-4 py-3">
              <span
                class="rounded-full px-2.5 py-1 text-xs font-medium {statusLabels[video.status]
                  .class}"
              >
                {statusLabels[video.status].label}
              </span>
            </td>
            <td class="px-4 py-3 text-zinc-400">{visibilityLabels[video.visibility]}</td>
            <td class="px-4 py-3">
              {#if video.importedFrom}
                <span
                  class="rounded-full bg-purple-500/15 px-2.5 py-1 text-xs font-medium text-purple-400"
                  title={video.importedFrom}
                >
                  Import
                </span>
              {:else}
                <span class="text-zinc-500">—</span>
              {/if}
            </td>
            <td class="px-4 py-3 text-zinc-400">{formatRelativeTime(video.createdAt)}</td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
              <button
                onclick={() => openMove(video)}
                class="mr-3 text-sm text-zinc-300 hover:underline"
              >
                Verschieben
              </button>
              <button
                onclick={() => void deleteVideo(video)}
                class="text-sm text-red-400 hover:underline"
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

<MoveVideoDialog video={moveVideo} bind:open={moveOpen} onmoved={afterMove} />
