<script lang="ts">
  import { apiFetch } from '$lib/api';
  import { t } from '$lib/i18n/index.svelte';
  import { enqueue } from '$lib/queue.svelte';
  import { cardMenuState, closeCardMenu, openSaveToPlaylist, toast } from '$lib/ui.svelte';

  // Wird EINMAL im Layout gerendert; die Karten öffnen es über openCardMenu(x,y).
  const MENU_H = 152;
  const left = $derived(
    Math.min(cardMenuState.x, (typeof window !== 'undefined' ? window.innerWidth : 9999) - 8),
  );
  const top = $derived(
    Math.min(
      cardMenuState.y,
      (typeof window !== 'undefined' ? window.innerHeight : 9999) - MENU_H - 8,
    ),
  );

  // Beim Scrollen/Resize schließen (das Menü ist an feste Koordinaten geheftet)
  $effect(() => {
    if (!cardMenuState.open) return;
    const close = () => closeCardMenu();
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  });

  async function watchLater() {
    const video = cardMenuState.video;
    closeCardMenu();
    if (!video) return;
    const res = await apiFetch('/api/v1/playlists/watch-later/videos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: video.id }),
    });
    if (res.ok) toast(t('card.watchLaterAdded'), 'success');
    else if (res.status === 401) toast(t('card.loginRequired'), 'info');
    else toast(t('card.actionFailed'), 'error');
  }

  function addToQueue() {
    const video = cardMenuState.video;
    closeCardMenu();
    if (!video) return;
    toast(enqueue(video) ? t('card.queued') : t('card.alreadyQueued'), 'info');
  }

  function toPlaylist() {
    const video = cardMenuState.video;
    closeCardMenu();
    if (video) openSaveToPlaylist(video.id);
  }
</script>

{#if cardMenuState.open && cardMenuState.video}
  <button
    type="button"
    class="fixed inset-0 z-[65] cursor-default"
    aria-label={t('card.close')}
    onclick={closeCardMenu}
  ></button>
  <div
    class="border-line bg-surface-2 fixed z-[66] w-56 -translate-x-full rounded-xl border p-1.5 shadow-xl"
    style="left: {left}px; top: {top}px;"
  >
    {#if !cardMenuState.video.isShort}
      <!-- Shorts laufen im Swipe-Feed, nicht auf der Watch-Seite → keine
           Warteschlange / „Später ansehen" (nur Playlist ergibt Sinn). -->
      <button
        type="button"
        onclick={watchLater}
        class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
      >
        <svg class="h-4.5 w-4.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <circle cx="12" cy="12" r="9" />
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5l3 2" />
        </svg>
        {t('card.watchLater')}
      </button>
      <button
        type="button"
        onclick={addToQueue}
        class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
      >
        <svg class="h-4.5 w-4.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h11M4 12h11M4 18h7M18 13v7M21.5 16.5h-7" />
        </svg>
        {t('card.addToQueue')}
      </button>
    {/if}
    <button
      type="button"
      onclick={toPlaylist}
      class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
    >
      <svg class="h-4.5 w-4.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path stroke-linecap="round" stroke-linejoin="round" d="M4 7h12M4 12h12M4 17h7M16 15v6m3-3h-6" />
      </svg>
      {t('card.addToPlaylist')}
    </button>
  </div>
{/if}
