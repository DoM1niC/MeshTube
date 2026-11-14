<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { clearQueue, queue, removeFromQueue } from '#lib/queue.svelte.ts';
  import { thumbUrl } from '#lib/thumbs.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  let open = $state(false);
  // Im (immersiven) Shorts-Feed nicht anzeigen — die Queue betrifft /watch-Videos.
  const onShorts = $derived(page.url.pathname.startsWith('/shorts'));
  const count = $derived(onShorts ? 0 : queue.items.length);

  // Zurück-Taste (Fernbedienung) klappt die Warteschlange zu, statt die Seite zu verlassen
  $effect(() => {
    if (open && count > 0) return registerDismiss(() => (open = false));
  });

  function play(id: string) {
    removeFromQueue(id);
    open = false;
    void goto(`/watch/${id}`);
  }
</script>

{#if count > 0}
  <!-- Unten links (Desktop rechts neben der Sidebar) — rechts sitzen Toasts/MiniPlayer -->
  <div class="fixed bottom-20 left-4 z-40 flex flex-col items-start sm:bottom-6 sm:left-24">
    {#if open}
      <div
        class="border-line bg-surface-2 mb-2 max-h-[60vh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border p-2 shadow-2xl"
      >
        <div class="flex items-center justify-between px-2 py-1">
          <h2 class="text-sm font-bold">{t('queue.title')} · {count}</h2>
          <button
            type="button"
            onclick={clearQueue}
            class="text-xs text-zinc-400 transition-colors hover:text-red-400"
          >
            {t('queue.clear')}
          </button>
        </div>
        {#each queue.items as item (item.id)}
          <div class="hover:bg-surface-3 flex items-center gap-2 rounded-lg p-1.5">
            <button
              type="button"
              onclick={() => play(item.id)}
              class="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <div class="bg-surface-3 h-9 w-16 shrink-0 overflow-hidden rounded">
                {#if item.thumbnailUrl}
                  <img
                    src={thumbUrl(item.thumbnailUrl)}
                    alt=""
                    class="h-full w-full object-cover"
                  />
                {/if}
              </div>
              <span class="line-clamp-2 min-w-0 text-xs">{item.title}</span>
            </button>
            <button
              type="button"
              onclick={() => removeFromQueue(item.id)}
              aria-label={t('queue.remove')}
              class="shrink-0 rounded p-1 text-zinc-500 transition-colors hover:text-red-400"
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
    <button
      type="button"
      onclick={() => (open = !open)}
      class="bg-accent hover:bg-accent-hover flex items-center gap-2 rounded-full px-4 py-3 text-sm font-semibold text-white shadow-lg"
      aria-expanded={open}
    >
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M4 6h11M4 12h11M4 18h7M15 15l5 3-5 3z"
        />
      </svg>
      {t('queue.title')}
      <span class="rounded-full bg-white/25 px-1.5 text-xs tabular-nums">{count}</span>
    </button>
  </div>
{/if}
