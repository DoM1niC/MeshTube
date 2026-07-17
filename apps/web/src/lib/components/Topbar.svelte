<script lang="ts">
  import { goto, invalidateAll } from '$app/navigation';
  import { fade, fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import SearchBox from '$lib/components/SearchBox.svelte';
  import { initTheme, theme, toggleTheme } from '$lib/theme.svelte';
  import type { PublicUser } from '@meshtube/shared';

  let { user, onOpenDrawer }: { user: PublicUser | null; onOpenDrawer: () => void } = $props();

  // Theme-State aus der <html>-Klasse übernehmen (Inline-Script in app.html setzt sie)
  $effect(() => {
    initTheme();
  });

  let menuOpen = $state(false);
  let menuContainer: HTMLDivElement | undefined = $state();

  // Swipe-down-Zustand des mobilen Bottom-Sheets
  let sheetDragging = $state(false);
  let sheetDeltaY = $state(0);
  let sheetStartY = 0;

  function toggleMenu() {
    menuOpen = !menuOpen;
    if (menuOpen) sheetDeltaY = 0;
  }

  // Klick außerhalb des Menüs (oder Escape) schließt es.
  // Das mobile Bottom-Sheet liegt außerhalb von menuContainer → per data-Attribut ausnehmen.
  function onDocumentClick(event: MouseEvent) {
    if (!menuOpen) return;
    const target = event.target as Node;
    if (menuContainer?.contains(target)) return;
    if (target instanceof Element && target.closest('[data-user-sheet]')) return;
    menuOpen = false;
  }
  function onDocumentKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') menuOpen = false;
  }

  // Bottom-Sheet per Wisch nach unten schließen (Pointer-Capture auf der Griff-Zone)
  function onSheetPointerDown(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (event.button !== 0) return;
    sheetDragging = true;
    sheetStartY = event.clientY;
    sheetDeltaY = 0;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onSheetPointerMove(event: PointerEvent) {
    if (!sheetDragging) return;
    sheetDeltaY = Math.max(0, event.clientY - sheetStartY);
  }
  function onSheetPointerEnd() {
    if (!sheetDragging) return;
    sheetDragging = false;
    if (sheetDeltaY > 80) {
      // sheetDeltaY bewusst nicht zurücksetzen: die Out-Transition startet an der
      // aktuellen Position; beim nächsten Öffnen setzt toggleMenu() zurück.
      menuOpen = false;
    } else {
      sheetDeltaY = 0; // federt per transition-transform zurück
    }
  }

  async function logout() {
    menuOpen = false;
    await fetch('/api/v1/auth/logout', { method: 'POST' });
    await invalidateAll();
    await goto('/');
  }
</script>

<svelte:document onclick={onDocumentClick} onkeydown={onDocumentKeydown} />

{#snippet menuItems(u: PublicUser)}
  <div class="border-line border-b px-3 py-2">
    <p class="truncate font-semibold">{u.displayName}</p>
    <p class="truncate text-xs text-zinc-400">{u.email}</p>
    {#if u.role === 'admin'}
      <span
        class="bg-accent/15 text-accent mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase"
      >
        Admin
      </span>
    {/if}
  </div>
  <nav class="border-line mt-1 border-b pb-1 text-sm">
    <a
      href="/studio"
      onclick={() => (menuOpen = false)}
      class="hover:bg-surface-3 block rounded-lg px-3 py-2"
    >
      Studio
    </a>
    <a
      href="/studio/channels"
      onclick={() => (menuOpen = false)}
      class="hover:bg-surface-3 block rounded-lg px-3 py-2"
    >
      Meine Kanäle
    </a>
    <a
      href="/playlists"
      onclick={() => (menuOpen = false)}
      class="hover:bg-surface-3 block rounded-lg px-3 py-2"
    >
      Playlists
    </a>
    <a
      href="/settings"
      onclick={() => (menuOpen = false)}
      class="hover:bg-surface-3 block rounded-lg px-3 py-2"
    >
      Einstellungen
    </a>
    {#if u.role === 'admin'}
      <a
        href="/admin"
        onclick={() => (menuOpen = false)}
        class="hover:bg-surface-3 text-accent block rounded-lg px-3 py-2"
      >
        Administration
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
    Abmelden
  </button>
{/snippet}

<header
  class="border-line bg-surface/95 fixed inset-x-0 top-0 z-40 flex h-14 items-center gap-4 border-b px-4 backdrop-blur"
>
  <div class="flex items-center gap-2">
    <button
      onclick={onOpenDrawer}
      class="hover:bg-surface-3 rounded-full p-2"
      aria-label="Menü öffnen"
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
      MeshTube
    </a>
  </div>

  <div class="mx-auto hidden w-full max-w-xl sm:block">
    <SearchBox />
  </div>

  <div class="ml-auto flex items-center gap-3 sm:ml-0">
    <a href="/search" class="hover:bg-surface-3 rounded-full p-2 sm:hidden" aria-label="Suchen">
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="11" cy="11" r="7" />
        <path stroke-linecap="round" d="m20 20-3.5-3.5" />
      </svg>
    </a>
    <button
      onclick={toggleTheme}
      class="hover:bg-surface-3 rounded-full p-2 transition-colors"
      aria-label="Design umschalten"
      title="Design umschalten"
    >
      {#if theme.current === 'dark'}
        <!-- Sonne: zum hellen Design wechseln -->
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="4" />
          <path
            stroke-linecap="round"
            d="M12 3v2m0 14v2M5.6 5.6l1.4 1.4m10 10 1.4 1.4M3 12h2m14 0h2M5.6 18.4l1.4-1.4m10-10 1.4-1.4"
          />
        </svg>
      {:else}
        <!-- Mond: zum dunklen Design wechseln -->
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M20.5 14.1A8.5 8.5 0 1 1 9.9 3.5a7 7 0 1 0 10.6 10.6z"
          />
        </svg>
      {/if}
    </button>
    {#if user}
      <a
        href="/upload"
        class="bg-surface-3 hover:bg-accent hidden items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium transition active:scale-[0.98] motion-reduce:transition-none sm:flex"
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M12 5v14M5 12h14" />
        </svg>
        Upload
      </a>
      <div class="relative" bind:this={menuContainer}>
        <button
          onclick={toggleMenu}
          class="block h-8 w-8 overflow-hidden rounded-full"
          aria-label="Nutzermenü"
        >
          {#if user.avatarUrl}
            <img src={user.avatarUrl} alt={user.displayName} class="h-full w-full object-cover" />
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
        href="/login"
        class="border-accent text-accent hover:bg-accent flex items-center gap-2 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors hover:text-white"
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="8" r="4" />
          <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
        </svg>
        Anmelden
      </a>
    {/if}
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
      aria-label="Menü schließen"
      tabindex="-1"
    ></button>
    <div
      transition:fly={{ y: '100%', duration: 200, easing: quintOut }}
      role="dialog"
      aria-modal="true"
      aria-label="Nutzermenü"
      class="border-line bg-surface-2 fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] shadow-2xl {sheetDragging
        ? ''
        : 'transition-transform duration-200'}"
      style="transform: translateY({sheetDeltaY}px)"
    >
      <!-- Griff-Zone: reine Pointer-Affordanz (Tastatur: Escape/Backdrop), daher aria-hidden -->
      <div
        class="touch-none pb-1"
        aria-hidden="true"
        onpointerdown={onSheetPointerDown}
        onpointermove={onSheetPointerMove}
        onpointerup={onSheetPointerEnd}
        onpointercancel={onSheetPointerEnd}
      >
        <div class="bg-line mx-auto mt-2 mb-1 h-1.5 w-10 rounded-full"></div>
      </div>
      <div class="p-2 pt-0">
        {@render menuItems(user)}
      </div>
    </div>
  </div>
{/if}
