<script lang="ts">
  import { fade } from 'svelte/transition';
  import { invalidateAll } from '$app/navigation';
  import LoginPrompt from '$lib/components/LoginPrompt.svelte';
  import { formatDuration, formatRelativeTime } from '$lib/format';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  let { data } = $props();

  async function removeEntry(videoId: string) {
    const res = await fetch(`/api/v1/history/${videoId}`, { method: 'DELETE' });
    if (res.ok) {
      await invalidateAll();
    } else {
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      toast(body?.error?.message ?? 'Eintrag konnte nicht entfernt werden.', 'error');
    }
  }

  async function clearAll() {
    const ok = await confirmDialog({
      title: 'Verlauf löschen?',
      message: 'Dein gesamter Wiedergabeverlauf wird unwiderruflich gelöscht.',
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await fetch('/api/v1/history', { method: 'DELETE' });
    if (res.ok) {
      toast('Verlauf gelöscht.', 'success');
      await invalidateAll();
    } else {
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      toast(body?.error?.message ?? 'Verlauf konnte nicht gelöscht werden.', 'error');
    }
  }
</script>

<svelte:head>
  <title>Verlauf — MeshTube</title>
</svelte:head>

{#if !data.loggedIn}
  <LoginPrompt
    title="Melde dich an, um deinen Verlauf zu sehen"
    message="Angesehene Videos werden hier gespeichert, sobald du angemeldet bist."
  />
{:else}
  <div class="mx-auto max-w-4xl">
    <div class="flex items-center justify-between gap-4">
      <h1 class="text-xl font-bold">Verlauf</h1>
      {#if data.history.length > 0}
        <button
          type="button"
          onclick={clearAll}
          class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm font-medium text-zinc-300 transition-colors hover:text-zinc-100"
        >
          Verlauf löschen
        </button>
      {/if}
    </div>

    {#if data.history.length === 0}
      <div class="py-16 text-center">
        <p class="font-medium">Dein Verlauf ist leer</p>
        <p class="mt-1 text-sm text-zinc-500">Angesehene Videos tauchen hier auf.</p>
      </div>
    {:else}
      <div class="mt-6 space-y-4">
        {#each data.history as entry (entry.video.id)}
          <div class="group flex items-start gap-2" out:fade={{ duration: 150 }}>
            <a href="/watch/{entry.video.id}" class="flex min-w-0 flex-1 gap-3">
              <div
                class="bg-surface-3 relative aspect-video w-40 shrink-0 overflow-hidden rounded-lg"
              >
                {#if entry.video.thumbnailUrl}
                  <img
                    src={entry.video.thumbnailUrl}
                    alt={entry.video.title}
                    loading="lazy"
                    class="h-full w-full object-cover transition-transform group-hover:scale-105"
                  />
                {:else}
                  <div
                    class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
                  >
                    <svg class="h-6 w-6 text-zinc-600" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M8 5.5v13l11-6.5z" />
                    </svg>
                  </div>
                {/if}
                {#if entry.video.durationSeconds !== null}
                  <span
                    class="absolute right-1 bottom-1 rounded bg-black/80 px-1 py-0.5 text-[10px] font-medium text-white"
                  >
                    {formatDuration(entry.video.durationSeconds)}
                  </span>
                {/if}
              </div>
              <div class="min-w-0">
                <h3 class="line-clamp-2 text-sm leading-snug font-semibold">{entry.video.title}</h3>
                <p class="mt-0.5 text-xs text-zinc-400">{entry.video.channel.name}</p>
                <p class="text-xs text-zinc-500">angesehen {formatRelativeTime(entry.watchedAt)}</p>
              </div>
            </a>
            <button
              type="button"
              onclick={() => removeEntry(entry.video.id)}
              aria-label="„{entry.video.title}“ aus dem Verlauf entfernen"
              title="Aus Verlauf entfernen"
              class="hover:bg-surface-3 shrink-0 rounded-full p-2 text-zinc-500 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-zinc-100"
            >
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/if}
