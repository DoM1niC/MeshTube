<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { goto, refreshAll } from '$app/navigation';
  import { fade, fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import CastButton from '#lib/components/CastButton.svelte';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import SearchBox from '#lib/components/SearchBox.svelte';
  import { formatRelativeTime } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { lockScrollChain } from '#lib/platform.ts';
  import { resetMyChannels } from '#lib/myChannels.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { enablePush, getPushStatus } from '#lib/push.ts';
  import { initTheme, theme, toggleTheme } from '#lib/theme.svelte.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import type { PublicUser } from '@meshtube/shared';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let {
    user,
    onOpenDrawer,
    menuOpen = $bindable(false),
    livestreaming = false,
  }: {
    user: PublicUser | null;
    onOpenDrawer: () => void;
    /** bindbar — die mobile BottomNav öffnet darüber das Nutzermenü-Sheet */
    menuOpen?: boolean;
    /** Livestreaming in der Instanz aktiv (wie Drawer/BottomNav) */
    livestreaming?: boolean;
  } = $props();

  // Theme-State aus der <html>-Klasse übernehmen (Inline-Script in app.html setzt sie)
  $effect(() => {
    initTheme();
  });

  let menuContainer: HTMLDivElement | undefined = $state();

  // Eigenes Avatar-Bild fehlgeschlagen (v. a. iOS-Safari) → Initiale zeigen
  let avatarFailed = $state(false);
  $effect(() => {
    void user?.avatarUrl;
    avatarFailed = false;
  });

  // Swipe-down-Zustand des mobilen Bottom-Sheets
  let sheetDragging = $state(false);
  let sheetDeltaY = $state(0);
  let sheetStartY = 0;

  function toggleMenu() {
    menuOpen = !menuOpen;
    if (menuOpen) notifOpen = false;
  }

  // Beim Öffnen die Drag-Position zurücksetzen — egal über welchen Weg (Avatar
  // ODER BottomNav-Profil, das menuOpen direkt bindet). Sonst öffnet das Sheet
  // halb, wenn es zuvor per Swipe geschlossen wurde (sheetDeltaY bleibt stehen).
  $effect(() => {
    if (menuOpen) sheetDeltaY = 0;
  });
  $effect(() => {
    if (notifOpen) notifSheetDeltaY = 0;
  });

  // ── Benachrichtigungen (Glocke) ─────────────────────────────────────

  interface NotificationItem {
    id: string;
    type:
      | 'new-video'
      | 'comment-reply'
      | 'video-comment'
      | 'comment-mention'
      | 'live'
      | 'vod-ready'
      | 'collab-invite'
      | 'collab-accepted';
    createdAt: number;
    readAt: number | null;
    video: { id: string; title: string; thumbnailUrl: string | null; isShort?: boolean } | null;
    actor: { name: string; avatarUrl: string | null } | null;
    excerpt: string | null;
    commentId: string | null;
    channelHandle: string | null;
  }

  let notifOpen = $state(false);
  let notifContainer: HTMLDivElement | undefined = $state();
  let unread = $state(0);
  let notifItems = $state<NotificationItem[]>([]);
  let notifCursor = $state<number | null>(null);
  let notifLoading = $state(false);
  let notifLoadingMore = $state(false);

  // eigener Swipe-Zustand für das Benachrichtigungs-Sheet
  let notifSheetDragging = $state(false);
  let notifSheetDeltaY = $state(0);

  // Zurück-Geste schließt Nutzermenü bzw. Benachrichtigungs-Sheet, statt zu navigieren
  $effect(() => {
    if (menuOpen) return registerDismiss(() => (menuOpen = false));
  });
  $effect(() => {
    if (notifOpen) return registerDismiss(() => (notifOpen = false));
  });
  let notifSheetStartY = 0;

  // Ungelesen-Zähler beim Mount laden und alle 60 s aktualisieren
  $effect(() => {
    if (!user) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const res = await apiFetch('/api/v1/notifications/unread-count');
        if (!res.ok) return;
        const body = (await res.json()) as { unread: number };
        if (!cancelled) unread = body.unread;
      } catch {
        /* offline o. Ä. — nächster Tick versucht es erneut */
      }
    };
    void refresh();
    const stopPoll = pollWhileVisible(refresh, 60_000);
    // Sofort aktualisieren, wenn der Tab fokussiert wird oder der Service
    // Worker einen eingegangenen Push meldet (kein 60-s-Poll-Lag).
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    const onSwMessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type === 'meshtube-push') void refresh();
    };
    navigator.serviceWorker?.addEventListener?.('message', onSwMessage);
    return () => {
      cancelled = true;
      stopPoll();
      window.removeEventListener('focus', onFocus);
      navigator.serviceWorker?.removeEventListener?.('message', onSwMessage);
    };
  });

  function toggleNotif() {
    notifOpen = !notifOpen;
    if (notifOpen) {
      menuOpen = false;
      notifSheetDeltaY = 0;
      void loadNotifications();
      void maybeOfferPush();
    }
  }

  // Einmaliges Angebot, Push zu aktivieren, wenn es auf diesem Gerät noch nicht
  // aktiv ist. Der Merker (localStorage) sorgt dafür, dass NIE ein zweites Mal
  // gefragt wird — danach nur noch über die Einstellungen. Ausgelöst beim ersten
  // Öffnen der Glocke (der Nutzer zeigt gerade Interesse an Benachrichtigungen).
  const PUSH_PROMPTED_KEY = 'mt_push_prompted';
  async function maybeOfferPush() {
    if (!user) return;
    try {
      if (localStorage.getItem(PUSH_PROMPTED_KEY)) return;
    } catch {
      return; // ohne localStorage nicht fragen (kein „einmalig" garantierbar)
    }
    const status = await getPushStatus();
    if (!status.supported || status.active) return;
    // Erst den Merker setzen, DANN fragen — so bleibt es auch dann einmalig,
    // wenn der Nutzer den Dialog nur wegklickt.
    try {
      localStorage.setItem(PUSH_PROMPTED_KEY, '1');
    } catch {
      /* ignorieren */
    }
    const ok = await confirmDialog({
      title: t('notif.pushOfferTitle'),
      message: t('notif.pushOfferMessage'),
      confirmLabel: t('notif.pushOfferConfirm'),
    });
    if (!ok) return;
    try {
      await enablePush();
      const after = await getPushStatus();
      toast(after.active ? t('settings.pushEnabled') : t('settings.pushRequested'), 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : t('settings.pushChangeFailed'), 'error');
    }
  }

  async function loadNotifications() {
    notifLoading = true;
    try {
      const res = await apiFetch('/api/v1/notifications');
      if (res.ok) {
        const body = (await res.json()) as {
          items: NotificationItem[];
          nextCursor: number | null;
          unread: number;
        };
        notifItems = body.items;
        notifCursor = body.nextCursor;
        // Öffnen markiert NICHT mehr als gelesen — die Glocke leuchtet, bis
        // ein Eintrag angeklickt oder „Alle gelesen" gedrückt wird.
        unread = body.unread;
      }
    } catch {
      /* Panel zeigt dann den Leerzustand */
    } finally {
      notifLoading = false;
    }
  }

  async function loadMoreNotifications() {
    if (notifCursor === null || notifLoadingMore) return;
    notifLoadingMore = true;
    try {
      const res = await apiFetch(`/api/v1/notifications?cursor=${notifCursor}`);
      if (res.ok) {
        const body = (await res.json()) as {
          items: NotificationItem[];
          nextCursor: number | null;
          unread: number;
        };
        notifItems = [...notifItems, ...body.items];
        notifCursor = body.nextCursor;
      }
    } catch {
      /* „Mehr laden" bleibt einfach stehen */
    } finally {
      notifLoadingMore = false;
    }
  }

  async function openNotification(n: NotificationItem) {
    notifOpen = false;
    // Anklicken = gelesen (einzeln, optimistisch)
    if (n.readAt === null) {
      n.readAt = Date.now();
      unread = Math.max(0, unread - 1);
      void apiFetch(`/api/v1/notifications/${n.id}/read`, { method: 'POST' }).catch(() => {});
    }
    if (n.type === 'live') {
      if (n.channelHandle) await goto(`/live/@${n.channelHandle}`);
      return;
    }
    // Collab-Einladung → zur Annehmen-Seite (nicht zum Video)
    if (n.type === 'collab-invite') {
      await goto('/studio/collabs');
      return;
    }
    if (!n.video) return;
    // Kommentar-/Erwähnungs-Benachrichtigungen tragen den Zielkommentar mit → die
    // Ziel-Seite klappt ihn auf und hebt ihn hervor.
    const commentQuery = n.commentId ? `?comment=${n.commentId}` : '';
    // Shorts immer im Swipe-Feed öffnen (nie in der Watch-Seite) — egal ob
    // Neues-Short-, Kommentar- oder Erwähnungs-Benachrichtigung.
    if (n.video.isShort) {
      await goto(`/shorts/${n.video.id}${commentQuery}`);
      return;
    }
    const hash =
      n.type === 'new-video' || n.type === 'vod-ready' || n.type === 'collab-accepted'
        ? ''
        : '#kommentare';
    await goto(`/watch/${n.video.id}${commentQuery}${hash}`);
  }

  async function deleteNotif(n: NotificationItem) {
    const prev = notifItems;
    const prevUnread = unread;
    notifItems = notifItems.filter((x) => x.id !== n.id);
    if (n.readAt === null) unread = Math.max(0, unread - 1);
    const res = await apiFetch(`/api/v1/notifications/${n.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    // Rollback bei Fehler (auch offline) — samt Zähler
    if (!res?.ok) {
      notifItems = prev;
      unread = prevUnread;
    }
  }

  async function markAllNotifsRead() {
    for (const x of notifItems) if (x.readAt === null) x.readAt = Date.now();
    unread = 0;
    await apiFetch('/api/v1/notifications/read-all', { method: 'POST' }).catch(() => {});
  }

  async function deleteAllNotifs() {
    const prev = notifItems;
    const prevUnread = unread;
    const prevCursor = notifCursor;
    notifItems = [];
    unread = 0;
    notifCursor = null;
    const res = await apiFetch('/api/v1/notifications', { method: 'DELETE' }).catch(() => null);
    // Rollback bei Fehler (auch offline) — samt Zähler und „Mehr laden"
    if (!res?.ok) {
      notifItems = prev;
      unread = prevUnread;
      notifCursor = prevCursor;
    }
  }

  // Klick außerhalb des Menüs (oder Escape) schließt es.
  // Die mobilen Bottom-Sheets liegen außerhalb ihrer Container → per data-Attribut ausnehmen.
  function onDocumentClick(event: MouseEvent) {
    const target = event.target as Node;
    if (menuOpen) {
      const inMenu =
        menuContainer?.contains(target) ||
        (target instanceof Element &&
          (target.closest('[data-user-sheet]') !== null ||
            target.closest('[data-user-menu-trigger]') !== null));
      if (!inMenu) menuOpen = false;
    }
    if (notifOpen) {
      const inNotif =
        notifContainer?.contains(target) ||
        (target instanceof Element && target.closest('[data-notif-sheet]') !== null);
      if (!inNotif) notifOpen = false;
    }
  }
  function onDocumentKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      menuOpen = false;
      notifOpen = false;
    }
  }

  // Bottom-Sheet per Wisch nach unten schließen — schließt bei genug Weg (> 60 px)
  // ODER schnellem Flick nach unten (Velocity). Geschwindigkeit über die letzte
  // Pointer-Bewegung. Griff-Zone deckt Handle + Kopf ab (nicht nur die Leiste).
  let sheetLastY = 0;
  let sheetLastT = 0;
  let sheetVel = 0;
  let notifLastY = 0;
  let notifLastT = 0;
  let notifVel = 0;

  function shouldDismiss(delta: number, velocity: number): boolean {
    return delta > 60 || (velocity > 0.5 && delta > 12);
  }

  function onSheetPointerDown(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (event.button !== 0) return;
    sheetDragging = true;
    sheetStartY = event.clientY;
    sheetLastY = event.clientY;
    sheetLastT = event.timeStamp;
    sheetVel = 0;
    sheetDeltaY = 0;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onSheetPointerMove(event: PointerEvent) {
    if (!sheetDragging) return;
    const dt = event.timeStamp - sheetLastT;
    if (dt > 0) sheetVel = (event.clientY - sheetLastY) / dt; // px/ms
    sheetLastY = event.clientY;
    sheetLastT = event.timeStamp;
    sheetDeltaY = Math.max(0, event.clientY - sheetStartY);
  }
  function onSheetPointerEnd() {
    if (!sheetDragging) return;
    sheetDragging = false;
    // sheetDeltaY beim Schließen NICHT zurücksetzen: die Out-Transition startet
    // an der aktuellen Position; beim nächsten Öffnen setzt toggleMenu() zurück.
    if (shouldDismiss(sheetDeltaY, sheetVel)) menuOpen = false;
    else sheetDeltaY = 0;
  }

  // dieselbe Wisch-Mechanik für das Benachrichtigungs-Sheet
  function onNotifSheetPointerDown(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (event.button !== 0) return;
    notifSheetDragging = true;
    notifSheetStartY = event.clientY;
    notifLastY = event.clientY;
    notifLastT = event.timeStamp;
    notifVel = 0;
    notifSheetDeltaY = 0;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onNotifSheetPointerMove(event: PointerEvent) {
    if (!notifSheetDragging) return;
    const dt = event.timeStamp - notifLastT;
    if (dt > 0) notifVel = (event.clientY - notifLastY) / dt;
    notifLastY = event.clientY;
    notifLastT = event.timeStamp;
    notifSheetDeltaY = Math.max(0, event.clientY - notifSheetStartY);
  }
  function onNotifSheetPointerEnd() {
    if (!notifSheetDragging) return;
    notifSheetDragging = false;
    if (shouldDismiss(notifSheetDeltaY, notifVel)) notifOpen = false;
    else notifSheetDeltaY = 0;
  }

  async function logout() {
    menuOpen = false;
    // Netz weg: nicht still nichts tun — man hielte sich sonst für abgemeldet
    const res = await apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => null);
    if (!res) {
      toast(t('topbar.logoutFailed'), 'error');
      return;
    }
    // Die gemerkten eigenen Kanäle gehören zum abgemeldeten Konto
    resetMyChannels();
    await refreshAll();
    await goto('/');
  }
</script>

<svelte:document onclick={onDocumentClick} onkeydown={onDocumentKeydown} />

{#snippet menuItems(u: PublicUser)}
  <div class="border-line border-b px-3 py-2">
    <p class="truncate font-semibold">{u.displayName}</p>
    <p class="truncate text-xs text-zinc-400">{u.email}</p>
    {#if u.role === 'admin' || u.role === 'moderator'}
      <span
        class="bg-accent/15 text-accent-text mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase"
      >
        {u.role === 'admin' ? t('topbar.roleAdmin') : t('topbar.roleModerator')}
      </span>
    {/if}
  </div>
  <nav class="border-line mt-1 border-b pb-1 text-sm">
    <a
      href="/studio"
      onclick={() => (menuOpen = false)}
      class="hover:bg-surface-3 block rounded-lg px-3 py-2"
    >
      {t('topbar.studio')}
    </a>
    <!-- Direkt ins eigene Live-Dashboard (Key, Ingest, Stream-Steuerung). Die
         Sidebar führt auf die öffentliche Übersicht /live — hier gehört der
         kurze Weg zum EIGENEN Stream hin, wie die anderen „Mein Bereich"-Punkte. -->
    {#if livestreaming}
      <a
        href="/studio/live"
        onclick={() => (menuOpen = false)}
        class="hover:bg-surface-3 flex items-center gap-2 rounded-lg px-3 py-2"
      >
        <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500"></span>
        {t('studio.goLive')}
      </a>
    {/if}
    <a
      href="/studio/channels"
      onclick={() => (menuOpen = false)}
      class="hover:bg-surface-3 block rounded-lg px-3 py-2"
    >
      {t('topbar.myChannels')}
    </a>
    <a
      href="/playlists"
      onclick={() => (menuOpen = false)}
      class="hover:bg-surface-3 block rounded-lg px-3 py-2"
    >
      {t('nav.playlists')}
    </a>
    <a
      href="/settings"
      onclick={() => (menuOpen = false)}
      class="hover:bg-surface-3 block rounded-lg px-3 py-2"
    >
      {t('topbar.settings')}
    </a>
    <!-- Fernseher per Zahlencode anmelden/koppeln (Code vom Fernseher eingeben);
         am Fernseher selbst umgekehrt: Code fürs Handy anzeigen -->
    {#if !tv.active}
      <a
        href="/tv"
        onclick={() => (menuOpen = false)}
        class="hover:bg-surface-3 block rounded-lg px-3 py-2"
      >
        {t('topbar.connectDevice')}
      </a>
    {:else}
      <a
        href="/tv/link"
        onclick={() => (menuOpen = false)}
        class="hover:bg-surface-3 block rounded-lg px-3 py-2"
      >
        {t('topbar.linkPhone')}
      </a>
    {/if}
    {#if u.role === 'admin' || u.role === 'moderator'}
      <a
        href="/admin"
        onclick={() => (menuOpen = false)}
        class="hover:bg-surface-3 text-accent-text block rounded-lg px-3 py-2"
      >
        {u.role === 'admin' ? t('topbar.administration') : t('topbar.moderation')}
      </a>
    {/if}
  </nav>
  <button
    onclick={logout}
    class="hover:bg-surface-3 mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm"
  >
    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path stroke-linecap="round" d="M15 12H4m0 0 4-4m-4 4 4 4" />
      <path stroke-linecap="round" d="M9 4h9a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H9" />
    </svg>
    {t('topbar.signOut')}
  </button>
{/snippet}

{#snippet bellIcon(cls: string)}
  <svg class={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
    <path
      stroke-linecap="round"
      stroke-linejoin="round"
      d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"
    />
    <path stroke-linecap="round" d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </svg>
{/snippet}

{#snippet notifText(n: NotificationItem)}
  {#if n.type === 'live'}
    <span class="font-semibold">{n.actor?.name ?? t('notif.someChannel')}</span>
    {t('notif.isLiveNow')}
  {:else if n.type === 'vod-ready'}
    {t('notif.vodReady', { title: n.video?.title ?? '' })}
  {:else if n.type === 'new-video'}
    <span class="font-semibold">{n.actor?.name ?? t('notif.someChannel')}</span>
    {n.video?.isShort
      ? t('notif.newShort', { title: n.video?.title ?? '' })
      : t('notif.newVideo', { title: n.video?.title ?? '' })}
  {:else if n.type === 'collab-invite'}
    <span class="font-semibold">{n.actor?.name ?? t('notif.someChannel')}</span>
    <!-- Live-Einladungen hängen an keinem Video — mit dem Video-Text bliebe
         der Titel leer („lädt dich ein: "). -->
    {n.video ? t('notif.collabInvite', { title: n.video.title }) : t('notif.liveCollabInvite')}
  {:else if n.type === 'collab-accepted'}
    <span class="font-semibold">{n.actor?.name ?? t('notif.someChannel')}</span>
    {n.video ? t('notif.collabAccepted', { title: n.video.title }) : t('notif.liveCollabAccepted')}
  {:else if n.type === 'video-comment'}
    <span class="font-semibold">{n.actor?.name ?? t('notif.someone')}</span>
    {t('notif.videoComment', { excerpt: n.excerpt ?? '' })}
  {:else if n.type === 'comment-mention'}
    <span class="font-semibold">{n.actor?.name ?? t('notif.someone')}</span>
    {t('notif.commentMention', { excerpt: n.excerpt ?? '' })}
  {:else}
    <span class="font-semibold">{n.actor?.name ?? t('notif.someone')}</span>
    {t('notif.commentReply', { excerpt: n.excerpt ?? '' })}
  {/if}
{/snippet}

{#snippet notifList()}
  {#if notifLoading && notifItems.length === 0}
    <p class="py-10 text-center text-sm text-zinc-500">{t('common.loading')}</p>
  {:else if notifItems.length === 0}
    <div class="flex flex-col items-center gap-2 py-10 text-zinc-500">
      {@render bellIcon('h-8 w-8')}
      <p class="text-sm">{t('notif.empty')}</p>
    </div>
  {:else}
    <div class="flex flex-col gap-0.5">
      {#each notifItems as n (n.id)}
        <div class="group hover:bg-surface-3 flex items-start gap-3 rounded-lg p-2">
          <button
            type="button"
            onclick={() => openNotification(n)}
            class="flex min-w-0 flex-1 gap-3 text-left"
          >
            <!-- Ungelesen-Punkt (bleibt im offenen Panel bis zum Schließen sichtbar) -->
            <span class="mt-4 h-2 w-2 shrink-0">
              {#if n.readAt === null}
                <span class="bg-accent block h-2 w-2 rounded-full"></span>
              {/if}
            </span>
            <LiveAvatar
              avatarUrl={n.actor?.avatarUrl ?? null}
              name={n.actor?.name ?? '?'}
              pill={false}
              size="h-9 w-9"
              initialClass="text-sm"
            />
            <span class="min-w-0 flex-1">
              <span class="line-clamp-3 text-sm">{@render notifText(n)}</span>
              <span class="mt-0.5 block text-xs text-zinc-500">
                {formatRelativeTime(n.createdAt)}
              </span>
            </span>
          </button>
          {#if n.type === 'live'}
            <span
              class="flex h-6 shrink-0 items-center gap-1 self-center rounded-md bg-red-600 px-2 text-[11px] font-bold tracking-wide text-white uppercase"
            >
              <span class="h-1.5 w-1.5 rounded-full bg-white"></span>
              {t('nav.live')}
            </span>
          {:else if n.video?.thumbnailUrl}
            <img
              src={thumbUrl(n.video.thumbnailUrl)}
              alt=""
              decoding="async"
              onerror={(e) => ((e.currentTarget as HTMLImageElement).hidden = true)}
              class="bg-surface-3 h-12 w-20 shrink-0 rounded-lg object-cover"
            />
          {/if}
          <button
            type="button"
            onclick={() => deleteNotif(n)}
            class="shrink-0 self-center rounded-full p-1 text-zinc-500 transition-colors hover:text-red-400"
            aria-label={t('notif.deleteOne')}
            title={t('common.delete')}
          >
            <svg
              class="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12" /></svg
            >
          </button>
        </div>
      {/each}
      {#if notifCursor !== null}
        <button
          type="button"
          onclick={loadMoreNotifications}
          disabled={notifLoadingMore}
          class="hover:bg-surface-3 text-accent-text mt-1 w-full rounded-lg py-2 text-center text-sm font-medium disabled:opacity-60"
        >
          {notifLoadingMore ? t('common.loading') : t('notif.loadMore')}
        </button>
      {/if}
    </div>
  {/if}
{/snippet}

<header
  data-topbar
  class="border-line bg-surface/95 fixed inset-x-0 top-0 z-40 flex h-[calc(3.5rem+var(--mt-safe-top))] items-end gap-4 border-b px-4 pb-0 backdrop-blur"
>
  <div class="flex h-14 w-full items-center gap-4">
    <div class="flex items-center gap-2">
      <button
        onclick={onOpenDrawer}
        class="hover:bg-surface-3 rounded-full p-2"
        aria-label={t('topbar.openMenu')}
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      <a href="/" class="flex items-center gap-2 text-lg font-bold tracking-tight">
        <span class="bg-accent flex h-7 w-7 items-center justify-center rounded-lg">
          <svg class="h-4 w-4 text-white" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5.5v13l11-6.5z" />
          </svg>
        </span>
        {instanceName()}
      </a>
    </div>

    <div class="mx-auto hidden w-full max-w-xl sm:block">
      <SearchBox />
    </div>

    <div class="ml-auto flex items-center gap-3 sm:ml-0">
      <a
        href="/search"
        class="hover:bg-surface-3 rounded-full p-2 sm:hidden"
        aria-label={t('common.search')}
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="7" />
          <path stroke-linecap="round" d="m20 20-3.5-3.5" />
        </svg>
      </a>
      <button
        onclick={toggleTheme}
        class="hover:bg-surface-3 hidden rounded-full p-2 transition-colors sm:block"
        aria-label={t('topbar.toggleTheme')}
        title={t('topbar.toggleTheme')}
      >
        {#if theme.current === 'dark'}
          <!-- Sonne: zum hellen Design wechseln -->
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="12" cy="12" r="4" />
            <path
              stroke-linecap="round"
              d="M12 3v2m0 14v2M5.6 5.6l1.4 1.4m10 10 1.4 1.4M3 12h2m14 0h2M5.6 18.4l1.4-1.4m10-10 1.4-1.4"
            />
          </svg>
        {:else}
          <!-- Mond: zum dunklen Design wechseln -->
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M20.5 14.1A8.5 8.5 0 1 1 9.9 3.5a7 7 0 1 0 10.6 10.6z"
            />
          </svg>
        {/if}
      </button>
      {#if user}
        <!-- Auf dem Fernseher abspielen — nur, wenn es einen Fernseher gibt -->
        <CastButton place="topbar" class="hover:bg-surface-3 rounded-full p-2 transition-colors" />
        <div class="relative" bind:this={notifContainer}>
          <button
            onclick={toggleNotif}
            class="hover:bg-surface-3 relative rounded-full p-2 transition-colors"
            aria-label={t('notif.title')}
            title={t('notif.title')}
          >
            <!-- Ungelesene vorhanden → Glocke leuchtet rot -->
            {@render bellIcon(
              `h-5 w-5 transition-colors ${unread > 0 ? 'text-red-400 drop-shadow-[0_0_6px_var(--color-red-400)]' : ''}`,
            )}
            {#if unread > 0}
              <span
                class="bg-accent absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white"
              >
                {unread > 9 ? '9+' : unread}
              </span>
            {/if}
          </button>
          {#if notifOpen}
            <!-- Desktop-Dropdown (≥ sm) -->
            <div class="hidden sm:block">
              <div
                use:lockScrollChain
                data-tv-trap
                transition:fly={{ y: -6, duration: 150, easing: quintOut }}
                class="border-line bg-surface-2 absolute right-0 z-50 mt-2 max-h-[70vh] w-96 overflow-y-auto overscroll-contain rounded-xl border p-2 shadow-xl"
              >
                <div class="border-line flex items-center justify-between border-b px-2 pt-1 pb-2">
                  <span class="font-semibold">{t('notif.title')}</span>
                  <span class="flex items-center gap-3">
                    {#if unread > 0}
                      <button
                        type="button"
                        onclick={markAllNotifsRead}
                        class="hover:text-accent-text text-xs font-medium text-zinc-400 transition-colors"
                      >
                        {t('notif.markAllRead')}
                      </button>
                    {/if}
                    {#if notifItems.length > 0}
                      <button
                        type="button"
                        onclick={deleteAllNotifs}
                        class="text-xs font-medium text-zinc-400 transition-colors hover:text-red-400"
                      >
                        {t('notif.deleteAll')}
                      </button>
                    {/if}
                  </span>
                </div>
                <div class="pt-1">
                  {@render notifList()}
                </div>
              </div>
            </div>
          {/if}
        </div>
        <!-- Fernseher: kein Datei-Upload per Fernbedienung (data-tv-hide) -->
        <a
          href="/upload"
          data-tv-hide
          class="bg-surface-3 hover:bg-accent hidden items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium transition active:scale-[0.98] motion-reduce:transition-none sm:flex"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M12 5v14M5 12h14" />
          </svg>
          {t('topbar.upload')}
        </a>
        <div class="relative" bind:this={menuContainer}>
          <button
            onclick={toggleMenu}
            class="block h-8 w-8 overflow-hidden rounded-full"
            aria-label={t('topbar.userMenu')}
          >
            {#if user.avatarUrl && !avatarFailed}
              <img
                src={resolveUrl(user.avatarUrl)}
                alt={user.displayName}
                decoding="async"
                onerror={() => (avatarFailed = true)}
                class="h-full w-full object-cover"
              />
            {:else}
              <span
                class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-sm font-bold text-white"
              >
                {user.displayName.slice(0, 1).toUpperCase()}
              </span>
            {/if}
          </button>
          {#if menuOpen}
            <!-- Desktop-Dropdown (≥ sm) -->
            <div class="hidden sm:block">
              <div
                data-tv-trap
                transition:fly={{ y: -6, duration: 150, easing: quintOut }}
                class="border-line bg-surface-2 absolute right-0 z-50 mt-2 w-64 rounded-xl border p-2 shadow-xl"
              >
                {@render menuItems(user)}
              </div>
            </div>
          {/if}
        </div>
      {:else}
        <a
          href={loginHref()}
          aria-label={t('ui.signIn')}
          class="border-accent text-accent-text hover:bg-accent flex shrink-0 items-center gap-2 rounded-full border px-2.5 py-1.5 text-sm font-medium transition-colors hover:text-white sm:px-4"
        >
          <svg
            class="h-4 w-4 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="12" cy="8" r="4" />
            <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
          </svg>
          <span class="hidden sm:inline">{t('ui.signIn')}</span>
        </a>
      {/if}
    </div>
  </div>
</header>

<!-- Mobiles Bottom-Sheet (< sm) — außerhalb des Headers, weil dessen backdrop-blur
     einen Containing Block für fixed-Elemente erzeugt -->
{#if user && menuOpen}
  <div class="sm:hidden" data-user-sheet>
    <button
      transition:fade={{ duration: 150 }}
      onclick={() => (menuOpen = false)}
      class="fixed inset-0 z-[49] cursor-default bg-black/60"
      aria-label={t('ui.closeMenu')}
      tabindex="-1"
    ></button>
    <div
      transition:fly={{ y: '100%', duration: 200, easing: quintOut }}
      role="dialog"
      aria-modal="true"
      aria-label={t('topbar.userMenu')}
      class="border-line bg-surface-2 fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] shadow-2xl {sheetDragging
        ? ''
        : 'transition-transform duration-200'}"
      style="transform: translateY({sheetDeltaY}px)"
    >
      <!-- Griff-Zone: reine Pointer-Affordanz (Tastatur: Escape/Backdrop), daher aria-hidden -->
      <div
        class="touch-none cursor-grab pt-3 pb-2 active:cursor-grabbing"
        aria-hidden="true"
        onpointerdown={onSheetPointerDown}
        onpointermove={onSheetPointerMove}
        onpointerup={onSheetPointerEnd}
        onpointercancel={onSheetPointerEnd}
      >
        <div class="bg-line mx-auto h-1.5 w-12 rounded-full"></div>
      </div>
      <div class="p-2 pt-0">
        {@render menuItems(user)}
      </div>
    </div>
  </div>
{/if}

<!-- Mobiles Benachrichtigungs-Sheet (< sm) — gleiches Muster wie das Nutzermenü -->
{#if user && notifOpen}
  <div class="sm:hidden" data-notif-sheet>
    <button
      transition:fade={{ duration: 150 }}
      onclick={() => (notifOpen = false)}
      class="fixed inset-0 z-[49] cursor-default bg-black/60"
      aria-label={t('notif.close')}
      tabindex="-1"
    ></button>
    <div
      transition:fly={{ y: '100%', duration: 200, easing: quintOut }}
      role="dialog"
      aria-modal="true"
      aria-label={t('notif.title')}
      class="border-line bg-surface-2 fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] shadow-2xl {notifSheetDragging
        ? ''
        : 'transition-transform duration-200'}"
      style="transform: translateY({notifSheetDeltaY}px)"
    >
      <div
        class="touch-none cursor-grab pt-3 pb-2 active:cursor-grabbing"
        aria-hidden="true"
        onpointerdown={onNotifSheetPointerDown}
        onpointermove={onNotifSheetPointerMove}
        onpointerup={onNotifSheetPointerEnd}
        onpointercancel={onNotifSheetPointerEnd}
      >
        <div class="bg-line mx-auto h-1.5 w-12 rounded-full"></div>
      </div>
      <div class="border-line flex items-center justify-between border-b px-4 pb-2">
        <span class="font-semibold">{t('notif.title')}</span>
        <span class="flex items-center gap-4">
          {#if unread > 0}
            <button
              type="button"
              onclick={markAllNotifsRead}
              class="hover:text-accent-text text-sm font-medium text-zinc-400 transition-colors"
            >
              {t('notif.markAllRead')}
            </button>
          {/if}
          {#if notifItems.length > 0}
            <button
              type="button"
              onclick={deleteAllNotifs}
              class="text-sm font-medium text-zinc-400 transition-colors hover:text-red-400"
            >
              {t('notif.deleteAll')}
            </button>
          {/if}
        </span>
      </div>
      <div use:lockScrollChain class="max-h-[60vh] overflow-y-auto overscroll-contain p-2">
        {@render notifList()}
      </div>
    </div>
  </div>
{/if}
