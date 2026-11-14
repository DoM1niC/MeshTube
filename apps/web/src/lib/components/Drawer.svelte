<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { apiFetch } from '#lib/api.ts';
  import { appDownload, type AppDownloadInfo } from '#lib/appDownload.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { theme, toggleTheme } from '#lib/theme.svelte.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import type { InstanceConfig, PublicUser } from '@meshtube/shared';
  import { loadMyChannels, myFirstChannelHandle } from '#lib/myChannels.svelte.ts';
  import { subscriptionsVersion } from '#lib/subscriptionSignal.svelte.ts';
  import type { SubscriptionEntry } from '#lib/subscriptions.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';
  import { tv } from '#lib/tv.svelte.ts';

  let {
    open = $bindable(false),
    user,
    livestreaming = false,
    legal,
  }: {
    open?: boolean;
    user: PublicUser | null;
    livestreaming?: boolean;
    legal?: InstanceConfig['legal'];
  } = $props();

  // Zurück-Geste schließt das Drawer-Menü, statt zu navigieren
  $effect(() => {
    if (open) return registerDismiss(() => (open = false));
  });

  // Rechtliche Menüpunkte nur zeigen, wenn Text ODER Weiterleitungs-URL gesetzt
  // ist. URL gesetzt ⇒ Link zeigt direkt auf die externe Seite (neuer Tab),
  // sonst auf die interne Seite mit dem hinterlegten Text.
  const legalLinks = $derived(
    [
      { labelKey: 'drawer.imprint' as MessageKey, href: '/impressum', item: legal?.imprint },
      { labelKey: 'drawer.privacy' as MessageKey, href: '/datenschutz', item: legal?.privacy },
      { labelKey: 'drawer.terms' as MessageKey, href: '/agb', item: legal?.terms },
      { labelKey: 'drawer.contact' as MessageKey, href: '/kontakt', item: legal?.contact },
    ]
      .map((l) => {
        const url = (l.item?.url ?? '').trim();
        const text = (l.item?.text ?? '').trim();
        return {
          labelKey: l.labelKey,
          href: url || l.href,
          external: url !== '',
          configured: url !== '' || text !== '',
        };
      })
      .filter((l) => l.configured),
  );

  const allNavItems: { labelKey: MessageKey; href: string; icon: string }[] = [
    {
      labelKey: 'nav.home',
      href: '/',
      icon: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
    },
    {
      labelKey: 'nav.shorts',
      href: '/shorts',
      icon: 'M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v8l5-4z',
    },
    {
      labelKey: 'nav.live',
      href: '/live',
      icon: 'M12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9 9 0 0 0 0 13M18.5 5.5a9 9 0 0 1 0 13',
    },
    {
      labelKey: 'nav.subscriptions',
      href: '/abos',
      icon: 'M4 6h16M4 10h16M6 14h12l-6 6z',
    },
    {
      labelKey: 'nav.playlists',
      href: '/playlists',
      icon: 'M4 6h11M4 10h11M4 14h7m3 0 6 3.5L14 21z',
    },
    {
      labelKey: 'nav.watchLater',
      href: '/watch-later',
      icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
    },
    {
      labelKey: 'nav.history',
      href: '/verlauf',
      icon: 'M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
    },
  ];

  // „Live" nur zeigen, wenn Livestreaming instanzweit aktiviert ist
  const navItems = $derived(allNavItems.filter((i) => i.href !== '/live' || livestreaming));

  // App-Download für die aktuelle Plattform (nur mobiles Web, aktuell Android);
  // erst clientseitig ermittelbar (navigator).
  let appInfo = $state<AppDownloadInfo | null>(null);
  onMount(() => {
    appInfo = appDownload();
  });

  // Abos + eigener Kanal werden beim ersten Öffnen einmalig geladen
  let loaded = $state(false);
  let subscriptions = $state<SubscriptionEntry[]>([]);
  // Aus dem gemeinsamen Store (das Layout lädt ihn ohnehin) — keine zweite
  // Anfrage an /channels/mine
  const myChannelHandle = $derived(user ? myFirstChannelHandle() : null);
  let showAllSubs = $state(false);

  const visibleSubs = $derived(showAllSubs ? subscriptions : subscriptions.slice(0, 7));

  const myItems: { labelKey: MessageKey; href: string; icon: string; accent: boolean }[] = $derived(
    [
      ...(myChannelHandle
        ? [
            {
              labelKey: 'drawer.myChannel' as MessageKey,
              href: `/channel/@${myChannelHandle}`,
              icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.5-6 8-6s8 2 8 6',
              accent: false,
            },
          ]
        : []),
      {
        labelKey: 'topbar.studio' as MessageKey,
        href: '/studio',
        icon: 'M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm13 3 5-3v10l-5-3',
        accent: false,
      },
      {
        labelKey: 'topbar.myChannels' as MessageKey,
        href: '/studio/channels',
        icon: 'M4 9h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm2-3h12M8 3h8',
        accent: false,
      },
      {
        labelKey: 'topbar.settings' as MessageKey,
        href: '/settings',
        icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.5-3a7.5 7.5 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2-1.2L14.5 3h-5l-.5 2.6a7.6 7.6 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2 1.2l.5 2.6h5l.5-2.6a7.6 7.6 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.07-.4.1-.8.1-1.2z',
        accent: false,
      },
      // Fernseher (oder ein anderes Gerät) per Zahlencode anmelden/koppeln —
      // auf dem Fernseher selbst umgekehrt: den Code fürs Handy anzeigen
      tv.active
        ? {
            labelKey: 'topbar.linkPhone' as MessageKey,
            href: '/tv/link',
            icon: 'M8 2.5h8a1 1 0 0 1 1 1v17a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1v-17a1 1 0 0 1 1-1zm3 16h2',
            accent: false,
          }
        : {
            labelKey: 'topbar.connectDevice' as MessageKey,
            href: '/tv',
            icon: 'M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm4 15h8M12 17v3',
            accent: false,
          },
      ...(user?.role === 'admin' || user?.role === 'moderator'
        ? [
            {
              labelKey: (user.role === 'admin'
                ? 'topbar.administration'
                : 'topbar.moderation') as MessageKey,
              href: '/admin',
              icon: 'M12 3l8 3v5.5c0 4.4-3.2 7.9-8 9.5-4.8-1.6-8-5.1-8-9.5V6z',
              accent: true,
            },
          ]
        : []),
    ],
  );

  // Kontowechsel ohne Neuladen (Abmelden, dann anderes Konto): Abos und
  // „Mein Kanal" gehörten sonst weiter dem vorigen Konto — verwerfen, das
  // nächste Öffnen lädt neu. `$derived`, damit nur ein echter Wechsel zählt.
  const userId = $derived(user?.id ?? null);
  $effect(() => {
    void userId;
    loaded = false;
    subscriptions = [];
    showAllSubs = false;
  });

  // Abonniert/abbestellt (SubscribeButton): beim nächsten Öffnen neu laden —
  // die alte Liste bleibt bis dahin stehen, damit nichts flackert
  $effect(() => {
    void subscriptionsVersion();
    loaded = false;
  });

  $effect(() => {
    if (open && user && !loaded) {
      loaded = true;
      void loadUserData();
    }
  });

  async function loadUserData() {
    const forUser = userId;
    // Teilt sich die Anfrage mit dem Layout; hier nur als Netz, falls sie dort
    // gescheitert ist
    void loadMyChannels();
    try {
      const subsRes = await apiFetch('/api/v1/subscriptions');
      if (forUser !== userId) return; // inzwischen ein anderes Konto
      if (subsRes.ok) subscriptions = ((await subsRes.json()) as SubscriptionEntry[]) ?? [];
    } catch {
      // API nicht erreichbar → Sektionen bleiben einfach leer
    }
  }

  function close() {
    open = false;
  }

  function onDocumentKeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') close();
  }

  // Body-Scroll sperren, solange der Drawer offen ist
  $effect(() => {
    if (!open) return;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  });

  function linkClass(href: string) {
    return `flex items-center gap-5 rounded-xl px-3 py-2.5 text-sm ${
      page.url.pathname === href ? 'bg-surface-3 font-semibold' : 'hover:bg-surface-2'
    }`;
  }
</script>

<svelte:document onkeydown={onDocumentKeydown} />

{#if open}
  <div
    transition:fade={{ duration: 150 }}
    onclick={close}
    class="fixed inset-0 z-50 bg-black/60"
    aria-hidden="true"
  ></div>
  <div
    transition:fly={{ x: -288, duration: 200, easing: quintOut }}
    role="dialog"
    aria-modal="true"
    aria-label={t('drawer.navigation')}
    class="border-line bg-surface fixed top-0 bottom-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r px-3 pt-[calc(0.75rem+var(--mt-safe-top))] pb-[calc(0.75rem+var(--mt-safe-bottom))] pl-[calc(0.75rem+var(--mt-safe-left))]"
  >
    <!-- Kopfzeile: Hamburger + Logo wie in der Topbar -->
    <div class="mb-2 flex items-center gap-2">
      <button
        onclick={close}
        class="hover:bg-surface-3 rounded-full p-2"
        aria-label={t('ui.closeMenu')}
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      <a href="/" onclick={close} class="flex items-center gap-2 text-lg font-bold tracking-tight">
        <span class="bg-accent flex h-7 w-7 items-center justify-center rounded-lg">
          <svg class="h-4 w-4 text-white" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5.5v13l11-6.5z" />
          </svg>
        </span>
        {instanceName()}
      </a>
    </div>

    <!-- Hauptnavigation -->
    <nav class="flex flex-col gap-0.5">
      {#each navItems as item (item.href)}
        <a
          href={item.href}
          {...swipeFeedLink(item.href)}
          onclick={close}
          class={linkClass(item.href)}
        >
          <svg
            class="h-5 w-5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
          </svg>
          <span>{t(item.labelKey)}</span>
        </a>
      {/each}

      <!-- Design-Umschalter — nur mobil (ab sm sitzt er in der Topbar) -->
      <button
        onclick={toggleTheme}
        class="hover:bg-surface-3 flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-zinc-300 sm:hidden"
      >
        {#if theme.current === 'dark'}
          <svg
            class="h-5 w-5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <circle cx="12" cy="12" r="4" />
            <path
              stroke-linecap="round"
              d="M12 3v2m0 14v2M5.6 5.6l1.4 1.4m10 10 1.4 1.4M3 12h2m14 0h2M5.6 18.4l1.4-1.4m10-10 1.4-1.4"
            />
          </svg>
          <span>{t('drawer.lightTheme')}</span>
        {:else}
          <svg
            class="h-5 w-5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"
            />
          </svg>
          <span>{t('drawer.darkTheme')}</span>
        {/if}
      </button>

      <!-- App-Hinweis: Download der nativen App (aktuell nur Android, nur Web) -->
      {#if appInfo}
        <a
          href={appInfo.url}
          rel="noopener"
          onclick={close}
          class="text-accent-text hover:bg-surface-3 flex items-center gap-5 rounded-xl px-3 py-2.5 text-sm font-medium"
        >
          <svg
            class="h-5 w-5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <rect x="7" y="3" width="10" height="18" rx="2" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M11 18h2" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 7v5m0 0 2-2m-2 2-2-2" />
          </svg>
          <span>{t('drawer.androidApp')}</span>
        </a>
      {/if}
    </nav>

    <hr class="border-line my-2" />

    {#if user}
      <!-- Abonnierte Kanäle -->
      <div class="flex flex-col gap-0.5">
        <a
          href="/abos"
          onclick={close}
          class="hover:bg-surface-2 flex items-center gap-1 rounded-xl px-3 py-2 text-sm font-semibold"
        >
          {t('nav.subscriptions')}
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="m9 6 6 6-6 6" />
          </svg>
        </a>
        {#if loaded && subscriptions.length === 0}
          <p class="px-3 py-1 text-xs text-zinc-500">{t('drawer.noSubscriptions')}</p>
        {/if}
        {#each visibleSubs as entry (entry.id)}
          {#if entry.channel}
            <a
              href="/channel/@{entry.channel.handle}"
              onclick={close}
              class="hover:bg-surface-2 flex items-center gap-3 rounded-xl px-3 py-2 text-sm"
            >
              <LiveAvatar
                avatarUrl={entry.channel.avatarUrl}
                name={entry.channel.name}
                live={entry.channel.live}
                size="h-6 w-6"
                initialClass="text-[10px]"
                pill={false}
              />
              <span class="truncate">{entry.channel.name}</span>
            </a>
          {:else if entry.remote}
            <a
              href="/remote-channel/{entry.remote.id}"
              onclick={close}
              class="hover:bg-surface-2 flex items-center gap-3 rounded-xl px-3 py-2 text-sm"
            >
              <LiveAvatar
                avatarUrl={entry.remote.avatarUrl}
                name={entry.remote.name || entry.remote.handle}
                pill={false}
                size="h-6 w-6"
                initialClass="text-[10px]"
              />
              <span class="flex min-w-0 flex-col">
                <span class="truncate leading-tight"
                  >{entry.remote.name || entry.remote.handle}</span
                >
                <span class="truncate text-[10px] text-zinc-500">{entry.remote.domain}</span>
              </span>
            </a>
          {/if}
        {/each}
        {#if subscriptions.length > 7}
          <button
            onclick={() => (showAllSubs = !showAllSubs)}
            class="hover:bg-surface-2 flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm"
          >
            <span class="flex h-6 w-6 shrink-0 items-center justify-center">
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                {#if showAllSubs}
                  <path stroke-linecap="round" stroke-linejoin="round" d="m6 15 6-6 6 6" />
                {:else}
                  <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
                {/if}
              </svg>
            </span>
            {showAllSubs ? t('drawer.showLess') : t('drawer.showMore')}
          </button>
        {/if}
      </div>

      <hr class="border-line my-2" />

      <!-- Eigener Bereich -->
      <div class="flex flex-col gap-0.5">
        <p class="px-3 py-2 text-sm font-semibold">{t('drawer.myArea')}</p>
        {#each myItems as item (item.href)}
          <a
            href={item.href}
            onclick={close}
            class="{linkClass(item.href)} {item.accent ? 'text-accent-text' : ''}"
          >
            <svg
              class="h-5 w-5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
            </svg>
            <span>{t(item.labelKey)}</span>
          </a>
        {/each}
      </div>
    {:else}
      <!-- Gast-Hinweis -->
      <div class="p-3">
        <p class="text-sm text-zinc-400">
          {t('drawer.guestHint')}
        </p>
        <a
          href={loginHref()}
          onclick={close}
          class="border-accent text-accent-text hover:bg-accent mt-3 inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors hover:text-white"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="12" cy="8" r="4" />
            <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
          </svg>
          {t('ui.signIn')}
        </a>
        <!-- Fernseher ohne Anmeldung: Handys können ihn trotzdem steuern (Code) -->
        {#if tv.active}
          <a
            href="/tv/link"
            onclick={close}
            class="hover:bg-surface-3 mt-3 flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium"
          >
            <svg
              class="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <rect x="7" y="2.5" width="10" height="19" rx="2" />
              <path stroke-linecap="round" d="M11 18.5h2" />
            </svg>
            {t('topbar.linkPhone')}
          </a>
        {/if}
      </div>
    {/if}

    {#if legalLinks.length > 0}
      <hr class="border-line my-2" />
      <div class="flex flex-wrap gap-x-3 gap-y-1 px-3 py-3 text-xs text-zinc-500">
        {#each legalLinks as link (link.labelKey)}
          {#if link.external}
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              onclick={close}
              class="hover:text-zinc-300 hover:underline"
            >
              {t(link.labelKey)}
            </a>
          {:else}
            <a href={link.href} onclick={close} class="hover:text-zinc-300 hover:underline">
              {t(link.labelKey)}
            </a>
          {/if}
        {/each}
      </div>
    {/if}

    <!-- Quellcode-Link + Signatur -->
    <hr class="border-line my-2" />
    <div class="px-3 py-3 text-xs text-zinc-500">
      <a
        href="https://git.3dns.eu/dom1nic/MeshTube"
        target="_blank"
        rel="noopener noreferrer"
        onclick={close}
        class="inline-flex items-center gap-1.5 transition-colors hover:text-zinc-300 hover:underline"
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path
            d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.36 1.09 2.94.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.69-4.57 4.94.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2z"
          />
        </svg>
        {t('drawer.sourceCode')}
      </a>
      <p class="mt-2">Created with ❤️ aus Pirna — DoM!niC</p>
    </div>
  </div>
{/if}
