<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { untrack } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import { goto } from '$app/navigation';
  import { fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { notifySubscriptionsChanged } from '#lib/subscriptionSignal.svelte.ts';

  type NotifyLevel = 'all' | 'personalized' | 'none';

  let {
    channelId,
    isOwner = false,
    loggedIn,
    small = false,
    iconOnly = false,
    compact = false,
    onSubscribedChange,
  }: {
    channelId: string;
    isOwner?: boolean;
    loggedIn: boolean;
    /** Kompakte Variante, z. B. neben der Kanal-Zeile auf der Watch-Seite */
    small?: boolean;
    /** Bei „abonniert" nur die Glocke (kein „Abonniert"-Wort) — z. B. im Shorts-Overlay */
    iconOnly?: boolean;
    /** Auf Mobile (< sm) auf reines Glocken-Symbol schrumpfen, wenn der Platz
     *  eng wird (z. B. Kanal-Header neben dem Teilen-Button); Desktop bleibt voll. */
    compact?: boolean;
    /** z. B. für Live-Anpassung des Abonnenten-Zählers auf der Kanalseite */
    onSubscribedChange?: (subscribed: boolean) => void;
  } = $props();

  let subscribed = $state(false);
  // Erst nach dem Status-Load rendern — sonst blitzt „Abonnieren" (Default-State)
  // beim Mount/Re-Render kurz auf, bevor der echte Abo-Status da ist.
  let loaded = $state(false);
  let busy = $state(false);
  let notifyLevel = $state<NotifyLevel>('personalized');
  let menuOpen = $state(false);
  // Menü nach oben/rechtsbündig aufklappen, wenn der Platz sonst nicht reicht
  // (Shorts-Overlay unten links, kompakte Buttons am rechten Rand der Suchseite)
  let openUp = $state(false);
  let alignRight = $state(false);
  let container: HTMLDivElement | undefined = $state();
  // Eigener Kanal (vom Server gemeldet) → Button verstecken
  let ownChannel = $state(untrack(() => isOwner));

  const levels: Array<{ value: NotifyLevel; labelKey: MessageKey }> = [
    { value: 'all', labelKey: 'watch.notifyAll' },
    { value: 'personalized', labelKey: 'watch.notifyPersonalized' },
    { value: 'none', labelKey: 'watch.notifyNone' },
  ];

  // Status beim Mount (und bei Kanalwechsel auf derselben Route) laden
  $effect(() => {
    const id = channelId;
    let cancelled = false;
    ownChannel = isOwner;
    menuOpen = false;
    // Gäste: Die Antwort steht fest (nicht abonniert) — keine Anfrage je
    // Knopf, im Shorts-Feed wäre das eine je Short
    if (!loggedIn) {
      subscribed = false;
      notifyLevel = 'personalized';
      loaded = true;
      return;
    }
    void apiFetch(`/api/v1/subscriptions/status/${id}`)
      .then((res) =>
        res.ok
          ? (res.json() as Promise<{
              subscribed: boolean;
              isOwner: boolean;
              notifyLevel: NotifyLevel;
            }>)
          : null,
      )
      .then((body) => {
        if (cancelled) return;
        if (body) {
          subscribed = body.subscribed;
          ownChannel = body.isOwner;
          notifyLevel = body.notifyLevel ?? 'personalized';
        }
        loaded = true;
      })
      .catch(() => {
        if (!cancelled) loaded = true;
      });
    return () => {
      cancelled = true;
    };
  });

  // Zurück-Taste (Fernbedienung) schließt das Glocken-Menü, statt die Seite zu verlassen
  $effect(() => {
    if (menuOpen) return registerDismiss(() => (menuOpen = false));
  });

  // Klick außerhalb schließt das Menü (gleiches Muster wie in der Topbar)
  function onDocumentClick(event: MouseEvent) {
    if (!menuOpen) return;
    if (container?.contains(event.target as Node)) return;
    menuOpen = false;
  }

  function toggleMenu() {
    if (!menuOpen && container) {
      const rect = container.getBoundingClientRect();
      openUp = window.innerHeight - rect.bottom < 300;
      // w-56 = 224 px: rechtsbündig nur, wenn linksbündig rechts überlaufen würde
      alignRight = rect.left + 224 > window.innerWidth - 8;
    }
    menuOpen = !menuOpen;
  }

  async function subscribe() {
    if (!loggedIn) {
      await goto(loginHref());
      return;
    }
    if (busy) return;
    busy = true;
    // Netzfehler: `busy` muss wieder frei werden, sonst bleibt der Knopf tot
    const res = await apiFetch(`/api/v1/subscriptions/channel/${channelId}`, {
      method: 'POST',
    }).catch(() => null);
    busy = false;
    if (!res) {
      toast(t('watch.actionFailed'), 'error');
      return;
    }
    const body = (await res.json().catch(() => null)) as {
      subscribed?: boolean;
      error?: { code?: string; message?: string };
    } | null;
    if (res.ok) {
      subscribed = true;
      notifyLevel = 'personalized';
      onSubscribedChange?.(true);
      notifySubscriptionsChanged();
    } else if (body?.error?.code === 'OWN_CHANNEL') {
      ownChannel = true;
      toast(t('watch.cantSubscribeOwn'), 'info');
    } else {
      toast(body?.error?.message ?? t('watch.actionFailed'), 'error');
    }
  }

  async function setLevel(level: NotifyLevel, label: string) {
    if (busy) return;
    menuOpen = false;
    if (level === notifyLevel) return;
    busy = true;
    const res = await apiFetch(`/api/v1/subscriptions/channel/${channelId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ notifyLevel: level }),
    }).catch(() => null);
    busy = false;
    if (!res) {
      toast(t('watch.actionFailed'), 'error');
      return;
    }
    const body = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    if (res.ok) {
      notifyLevel = level;
      toast(t('watch.notificationsSet', { label }), 'success');
    } else if (body?.error?.code === 'NOT_SUBSCRIBED') {
      subscribed = false;
      toast(t('watch.notSubscribed'), 'info');
    } else {
      toast(body?.error?.message ?? t('watch.actionFailed'), 'error');
    }
  }

  async function unsubscribe() {
    menuOpen = false;
    const ok = await confirmDialog({
      title: t('watch.unsubscribeTitle'),
      message: t('watch.unsubscribeMessage'),
      confirmLabel: t('watch.unsubscribeConfirm'),
      danger: true,
    });
    if (!ok || busy) return;
    busy = true;
    const res = await apiFetch(`/api/v1/subscriptions/channel/${channelId}`, {
      method: 'DELETE',
    }).catch(() => null);
    busy = false;
    if (res?.ok) {
      subscribed = false;
      notifyLevel = 'personalized';
      onSubscribedChange?.(false);
      notifySubscriptionsChanged();
    } else {
      toast(t('watch.actionFailed'), 'error');
    }
  }
</script>

<svelte:document onclick={onDocumentClick} />

{#snippet levelIcon(level: NotifyLevel, cls: string)}
  {#if level === 'all'}
    <!-- Glocke mit Wellen: jede Veröffentlichung -->
    <svg class={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M6.5 8.5a5.5 5.5 0 0 1 11 0c0 6 2.5 7.5 2.5 7.5H4s2.5-1.5 2.5-7.5"
      />
      <path stroke-linecap="round" d="M10.4 20a1.8 1.8 0 0 0 3.2 0" />
      <path stroke-linecap="round" d="M4 2.5C2.8 3.9 2.1 5.6 2 7.5m20 0c-.1-1.9-.8-3.6-2-5" />
    </svg>
  {:else if level === 'personalized'}
    <!-- normale Glocke -->
    <svg class={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"
      />
      <path stroke-linecap="round" d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  {:else}
    <!-- durchgestrichene Glocke: stumm -->
    <svg class={cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path stroke-linecap="round" d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
      <path stroke-linecap="round" d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
      <path stroke-linecap="round" d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      <path stroke-linecap="round" d="m2 2 20 20" />
    </svg>
  {/if}
{/snippet}

{#if !ownChannel && loaded}
  <div class="relative shrink-0" bind:this={container}>
    {#if !subscribed}
      <button
        type="button"
        onclick={subscribe}
        disabled={busy}
        class="bg-accent hover:bg-accent-hover inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full font-semibold text-white transition-colors disabled:opacity-60 {small
          ? 'px-3.5 py-1.5 text-xs'
          : 'px-5 py-2 text-sm'} {compact ? 'max-sm:px-2.5' : ''}"
        aria-label={t('watch.subscribe')}
      >
        {#if compact}
          <!-- Mobile: nur Glocke, Desktop: Text -->
          {@render levelIcon('personalized', 'h-4 w-4 sm:hidden')}
        {/if}
        <span class={compact ? 'hidden sm:inline' : ''}>{t('watch.subscribe')}</span>
      </button>
    {:else}
      <!-- YT-Stil: Pille mit Glocke + Chevron öffnet das Benachrichtigungs-Menü -->
      <button
        type="button"
        onclick={toggleMenu}
        disabled={busy}
        class="bg-surface-3 hover:bg-line flex shrink-0 items-center font-semibold text-zinc-200 transition-colors disabled:opacity-60 {small
          ? 'gap-1.5 rounded-full px-3 py-1.5 text-xs'
          : 'gap-2 rounded-full px-4 py-2 text-sm'}"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
      >
        {@render levelIcon(notifyLevel, small ? 'h-3.5 w-3.5' : 'h-4 w-4')}
        <!-- iconOnly (Shorts): immer nur Glocke; kompakt (Watch-Mobile): „Abonniert" ab sm -->
        {#if !iconOnly}
          <span class={small || compact ? 'hidden sm:inline' : ''}>{t('watch.subscribed')}</span>
        {/if}
        <svg
          class="{small ? 'h-3 w-3' : 'h-3.5 w-3.5'} transition-transform {menuOpen
            ? 'rotate-180'
            : ''}"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {#if menuOpen}
        <div
          transition:fly={{ y: openUp ? 6 : -6, duration: 150, easing: quintOut }}
          class="border-line bg-surface-2 absolute z-30 w-56 rounded-xl border p-1.5 shadow-xl {alignRight
            ? 'right-0'
            : 'left-0'} {openUp ? 'bottom-full mb-2' : 'top-full mt-2'}"
          role="menu"
        >
          {#each levels as level (level.value)}
            <button
              type="button"
              role="menuitem"
              onclick={() => setLevel(level.value, t(level.labelKey))}
              class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
            >
              {@render levelIcon(level.value, 'h-4 w-4 shrink-0')}
              {t(level.labelKey)}
              {#if notifyLevel === level.value}
                <svg
                  class="text-accent-text ml-auto h-4 w-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M20 6 9 17l-5-5" />
                </svg>
              {/if}
            </button>
          {/each}
          <div class="border-line my-1 border-t"></div>
          <button
            type="button"
            role="menuitem"
            onclick={unsubscribe}
            class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
          >
            <svg
              class="h-4 w-4 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path stroke-linecap="round" d="M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="8" cy="7" r="4" />
              <path stroke-linecap="round" d="m17 8 5 5m0-5-5 5" />
            </svg>
            {t('watch.unsubscribe')}
          </button>
        </div>
      {/if}
    {/if}
  </div>
{/if}
