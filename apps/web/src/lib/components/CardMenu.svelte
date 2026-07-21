<script lang="ts">
  import { apiFetch } from '$lib/api';
  import CommentActionMenu, {
    type CommentMenuItem,
  } from '$lib/components/CommentActionMenu.svelte';
  import { t } from '$lib/i18n/index.svelte';
  import { enqueue } from '$lib/queue.svelte';
  import { cardMenuState, openSaveToPlaylist, toast } from '$lib/ui.svelte';
  import type { PublicVideo } from '@meshtube/shared';

  // Einmal im Layout gerendert; Karten öffnen es über openCardMenu(x,y,variant).
  // Nutzt CommentActionMenu → popover (Rechtsklick/3-Punkte) bzw. Bottom-Sheet
  // (Mobile Long-Press), inkl. Viewport-Clamping + Swipe-Dismiss.

  async function watchLater(video: PublicVideo) {
    const res = await apiFetch('/api/v1/playlists/watch-later/videos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: video.id }),
    });
    if (res.ok) toast(t('card.watchLaterAdded'), 'success');
    else if (res.status === 401) toast(t('card.loginRequired'), 'info');
    else toast(t('card.actionFailed'), 'error');
  }

  function addToQueue(video: PublicVideo) {
    toast(enqueue(video) ? t('card.queued') : t('card.alreadyQueued'), 'info');
  }

  const items = $derived.by<CommentMenuItem[]>(() => {
    const v = cardMenuState.video;
    if (!v) return [];
    const list: CommentMenuItem[] = [];
    // Shorts laufen im Swipe-Feed → keine Warteschlange / „Später ansehen"
    if (!v.isShort) {
      list.push({
        key: 'watch-later',
        label: t('card.watchLater'),
        icon: 'clock',
        onSelect: () => void watchLater(v),
      });
      list.push({
        key: 'queue',
        label: t('card.addToQueue'),
        icon: 'queue',
        onSelect: () => addToQueue(v),
      });
    }
    list.push({
      key: 'playlist',
      label: t('card.addToPlaylist'),
      icon: 'playlist',
      onSelect: () => openSaveToPlaylist(v.id),
    });
    return list;
  });
</script>

<CommentActionMenu
  bind:open={cardMenuState.open}
  variant={cardMenuState.variant}
  x={cardMenuState.x}
  y={cardMenuState.y}
  {items}
  title={cardMenuState.video?.title ?? ''}
/>
