<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import { goto } from '$app/navigation';
  import { lazyComponent } from '#lib/lazy.svelte.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import { canEditChannel } from '#lib/myChannels.svelte.ts';
  import { enqueue } from '#lib/queue.svelte.ts';
  import { cardMenuState, openSaveToPlaylist, toast, type CardMenuTarget } from '#lib/ui.svelte.ts';
  import { cast, castEnqueue, castLoad, openCastPicker } from '#lib/cast/sender.svelte.ts';
  import { tv } from '#lib/tv.svelte.ts';

  // Der Menü-Renderer steckt nicht im Start-Bundle (jede Seite hat Karten):
  // im Leerlauf vorab geladen, spätestens beim ersten Öffnen
  const menu = lazyComponent(() => import('#lib/components/CommentActionMenu.svelte'), {
    idle: true,
  });
  $effect(() => {
    if (cardMenuState.open) void menu.ensure();
  });

  // Einmal im Layout gerendert; Karten öffnen es über openCardMenu/openRemoteCardMenu.
  // Nutzt CommentActionMenu → popover (Rechtsklick/3-Punkte) bzw. Bottom-Sheet
  // (Mobile Long-Press). Ziel ist lokal ODER föderiert.

  async function watchLater(target: CardMenuTarget) {
    const res = await apiFetch('/api/v1/playlists/watch-later/videos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: target.id, kind: target.kind }),
    }).catch(() => null);
    // Netzfehler: nicht still verpuffen lassen
    if (!res) toast(t('card.actionFailed'), 'error');
    else if (res.ok) toast(t('card.watchLaterAdded'), 'success');
    else if (res.status === 401) toast(t('card.loginRequired'), 'info');
    else toast(t('card.actionFailed'), 'error');
  }

  const items = $derived.by<CommentMenuItem[]>(() => {
    const target = cardMenuState.target;
    if (!target) return [];
    const list: CommentMenuItem[] = [];
    // Eigener Inhalt: direkt in den Studio-Editor. Steht bewusst ganz oben —
    // wer sein eigenes Video im Feed sieht, will es meist genau deshalb öffnen.
    if (target.kind === 'local' && canEditChannel(target.channelId)) {
      list.push({
        key: 'edit',
        label: t('card.edit'),
        icon: 'edit',
        onSelect: () => void goto(`/studio/videos/${target.id}`),
      });
    }
    // Auf dem Fernseher abspielen: verbunden → direkt dort starten bzw. in
    // dessen Warteschlange legen (nur lokale Videos, wie die Warteschlange der
    // Watch-Seite); sonst die Auswahl öffnen — aber nur, wenn es einen gibt.
    if (!tv.active) {
      const ref = {
        kind: target.kind === 'remote' ? ('remote' as const) : ('video' as const),
        id: target.id,
      };
      const session = cast.session;
      if (session) {
        list.push({
          key: 'cast-play',
          label: t('cast.playOnTv', { name: session.name }),
          icon: 'cast',
          onSelect: () => castLoad(ref),
        });
        if (target.kind === 'local' && !target.isShort) {
          list.push({
            key: 'cast-queue',
            label: t('cast.addToTvQueue'),
            icon: 'queue',
            onSelect: () => castEnqueue(ref),
          });
        }
      } else if (cast.screens.length > 0) {
        list.push({
          key: 'cast-pick',
          label: t('cast.button'),
          icon: 'cast',
          onSelect: () => openCastPicker(ref),
        });
      }
    }
    // Shorts laufen im Swipe-Feed → keine Warteschlange / „Später ansehen"
    if (!target.isShort) {
      list.push({
        key: 'watch-later',
        label: t('card.watchLater'),
        icon: 'clock',
        onSelect: () => void watchLater(target),
      });
      // Warteschlange nur für lokale Videos (Autoplay läuft über /watch)
      if (target.queueItem) {
        const queueItem = target.queueItem;
        list.push({
          key: 'queue',
          label: t('card.addToQueue'),
          icon: 'queue',
          onSelect: () =>
            toast(enqueue(queueItem) ? t('card.queued') : t('card.alreadyQueued'), 'info'),
        });
      }
    }
    list.push({
      key: 'playlist',
      label: t('card.addToPlaylist'),
      icon: 'playlist',
      onSelect: () => openSaveToPlaylist(target.id, target.kind),
    });
    return list;
  });
</script>

{#if menu.component}
  <menu.component
    bind:open={cardMenuState.open}
    variant={cardMenuState.variant}
    x={cardMenuState.x}
    y={cardMenuState.y}
    {items}
    title={cardMenuState.target?.title ?? ''}
  />
{/if}
