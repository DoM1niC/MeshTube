<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import { theme, toggleTheme } from '$lib/theme.svelte';
  import LiveAvatar from '$lib/components/LiveAvatar.svelte';
  import { page } from '$app/state';
  import { fade, fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import type { InstanceConfig, PublicChannel, PublicUser } from '@meshtube/shared';
  import type { SubscriptionEntry } from '$lib/subscriptions';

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

  // Rechtliche Menüpunkte nur zeigen, wenn Text ODER Weiterleitungs-URL gesetzt
  // ist. URL gesetzt ⇒ Link zeigt direkt auf die externe Seite (neuer Tab),
  // sonst auf die interne Seite mit dem hinterlegten Text.
  const legalLinks = $derived(
    [
      { label: 'Impressum', href: '/impressum', item: legal?.imprint },
      { label: 'Datenschutz', href: '/datenschutz', item: legal?.privacy },
      { label: 'AGB', href: '/agb', item: legal?.terms },
      { label: 'Kontakt', href: '/kontakt', item: legal?.contact },
    ]
      .map((l) => {
        const url = (l.item?.url ?? '').trim();
        const text = (l.item?.text ?? '').trim();
        return { label: l.label, href: url || l.href, external: url !== '', configured: url !== '' || text !== '' };
      })
      .filter((l) => l.configured),
  );

  const allNavItems = [
    {
      label: 'Start',
      href: '/',
      icon: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
    },
    {
      label: 'Shorts',
      href: '/shorts',
      icon: 'M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v8l5-4z',
    },
    {
      label: 'Live',
      href: '/live',
      icon: 'M12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9 9 0 0 0 0 13M18.5 5.5a9 9 0 0 1 0 13',
    },
    {
      label: 'Abos',
      href: '/abos',
      icon: 'M4 6h16M4 10h16M6 14h12l-6 6z',
    },
    {
      label: 'Playlists',
      href: '/playlists',
      icon: 'M4 6h11M4 10h11M4 14h7m3 0 6 3.5L14 21z',
    },
    {
      label: 'Verlauf',
      href: '/verlauf',
      icon: 'M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
    },
  ];

  // „Live" nur zeigen, wenn Livestreaming instanzweit aktiviert ist
  const navItems = $derived(allNavItems.filter((i) => i.href !== '/live' || livestreaming));

  // Abos + eigener Kanal werden beim ersten Öffnen einmalig geladen
  let loaded = $state(false);
  let subscriptions = $state<SubscriptionEntry[]>([]);
  let myChannel = $state<PublicChannel | null>(null);
  let showAllSubs = $state(false);

  const visibleSubs = $derived(showAllSubs ? subscriptions : subscriptions.slice(0, 7));

  const myItems = $derived([
    ...(myChannel
      ? [
          {
            label: 'Mein Kanal',
            href: `/channel/@${myChannel.handle}`,
            icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.5-6 8-6s8 2 8 6',
            accent: false,
          },
        ]
      : []),
    {
      label: 'Studio',
      href: '/studio',
      icon: 'M3 7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm13 3 5-3v10l-5-3',
      accent: false,
    },
    {
      label: 'Meine Kanäle',
      href: '/studio/channels',
      icon: 'M4 9h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm2-3h12M8 3h8',
      accent: false,
    },
    {
      label: 'Einstellungen',
      href: '/settings',
      icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.5-3a7.5 7.5 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2-1.2L14.5 3h-5l-.5 2.6a7.6 7.6 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2 1.2l.5 2.6h5l.5-2.6a7.6 7.6 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.07-.4.1-.8.1-1.2z',
      accent: false,
    },
    ...(user?.role === 'admin'
      ? [
          {
            label: 'Administration',
            href: '/admin',
            icon: 'M12 3l8 3v5.5c0 4.4-3.2 7.9-8 9.5-4.8-1.6-8-5.1-8-9.5V6z',
            accent: true,
          },
        ]
      : []),
  ]);

  $effect(() => {
    if (open && user && !loaded) {
      loaded = true;
      void loadUserData();
    }
  });

  async function loadUserData() {
    try {
      const [subsRes, channelsRes] = await Promise.all([
        apiFetch('/api/v1/subscriptions'),
        apiFetch('/api/v1/channels/mine'),
      ]);
      if (subsRes.ok) subscriptions = ((await subsRes.json()) as SubscriptionEntry[]) ?? [];
      if (channelsRes.ok) {
        const channels = ((await channelsRes.json()) as PublicChannel[]) ?? [];
        myChannel = channels[0] ?? null;
      }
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
    aria-label="Navigation"
    class="border-line bg-surface fixed top-0 bottom-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r px-3 pt-[calc(0.75rem+var(--mt-safe-top))] pb-[calc(0.75rem+var(--mt-safe-bottom))] pl-[calc(0.75rem+var(--mt-safe-left))]"
  >
    <!-- Kopfzeile: Hamburger + Logo wie in der Topbar -->
    <div class="mb-2 flex items-center gap-2">
      <button
        onclick={close}
        class="hover:bg-surface-3 rounded-full p-2"
        aria-label="Menü schließen"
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
        MeshTube
      </a>
    </div>

    <!-- Hauptnavigation -->
    <nav class="flex flex-col gap-0.5">
      {#each navItems as item (item.href)}
        <a href={item.href} onclick={close} class={linkClass(item.href)}>
          <svg
            class="h-5 w-5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
          </svg>
          <span>{item.label}</span>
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
          <span>Helles Design</span>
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
          <span>Dunkles Design</span>
        {/if}
      </button>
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
          Abos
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
          <p class="px-3 py-1 text-xs text-zinc-500">Noch keine Abos</p>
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
              href="/abos"
              onclick={close}
              class="hover:bg-surface-2 flex items-center gap-3 rounded-xl px-3 py-2 text-sm"
            >
              {#if entry.remote.avatarUrl}
                <img
                  src={resolveUrl(entry.remote.avatarUrl)}
                  alt=""
                  class="h-6 w-6 shrink-0 rounded-full object-cover"
                />
              {:else}
                <span
                  class="from-accent flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-[10px] font-bold text-white"
                >
                  {(entry.remote.name || entry.remote.handle).slice(0, 1).toUpperCase()}
                </span>
              {/if}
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
            {showAllSubs ? 'Weniger anzeigen' : 'Mehr anzeigen'}
          </button>
        {/if}
      </div>

      <hr class="border-line my-2" />

      <!-- Eigener Bereich -->
      <div class="flex flex-col gap-0.5">
        <p class="px-3 py-2 text-sm font-semibold">Mein Bereich</p>
        {#each myItems as item (item.href)}
          <a
            href={item.href}
            onclick={close}
            class="{linkClass(item.href)} {item.accent ? 'text-accent' : ''}"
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
            <span>{item.label}</span>
          </a>
        {/each}
      </div>
    {:else}
      <!-- Gast-Hinweis -->
      <div class="p-3">
        <p class="text-sm text-zinc-400">
          Melde dich an, um Kanäle zu abonnieren und Playlists zu erstellen.
        </p>
        <a
          href="/login"
          onclick={close}
          class="border-accent text-accent hover:bg-accent mt-3 inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors hover:text-white"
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
          Anmelden
        </a>
      </div>
    {/if}

    {#if legalLinks.length > 0}
      <hr class="border-line my-2" />
      <div class="flex flex-wrap gap-x-3 gap-y-1 px-3 py-3 text-xs text-zinc-500">
        {#each legalLinks as link (link.label)}
          {#if link.external}
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              onclick={close}
              class="hover:text-zinc-300 hover:underline"
            >
              {link.label}
            </a>
          {:else}
            <a href={link.href} onclick={close} class="hover:text-zinc-300 hover:underline">
              {link.label}
            </a>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
{/if}
