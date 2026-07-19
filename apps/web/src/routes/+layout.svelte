<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import { afterNavigate, goto } from '$app/navigation';
  import { getInstanceUrl, initAppBridge, isApp } from '$lib/api';
  import { resolveLocale, setLocale, storedLocale } from '$lib/i18n/index.svelte';
  import { initBackButton, initDeepLinks, initPushOpen } from '$lib/native';
  import { stabilizeSafeInsets } from '$lib/platform';
  import BottomNav from '$lib/components/BottomNav.svelte';
  import Drawer from '$lib/components/Drawer.svelte';
  import InstanceOnboarding from '$lib/components/InstanceOnboarding.svelte';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import Topbar from '$lib/components/Topbar.svelte';
  import MiniPlayer from '$lib/components/MiniPlayer.svelte';
  import { setSensitiveContext } from '$lib/sensitive.svelte';
  import UiHost from '$lib/components/UiHost.svelte';

  let { data, children } = $props();

  // Sprache: manuelle Wahl (localStorage/Cookie) hat Vorrang, sonst der vom
  // Server gestampfte <html lang> bzw. (App-Build ohne SSR: Platzhalter bleibt
  // roh) navigator.language. Fallback Englisch.
  if (typeof document !== 'undefined') {
    const domLang = document.documentElement.lang;
    setLocale(
      storedLocale() ??
        resolveLocale(domLang && !domLang.includes('%') ? domLang : navigator.language),
    );
  }

  // Richtlinie für sensible Inhalte global bereitstellen (Karten/Player lesen sie)
  $effect(() => {
    setSensitiveContext(data.user?.sensitivePrefs ?? null, data.config?.sensitiveDefaultPolicy);
  });
  let userMenuOpen = $state(false);
  let drawerOpen = $state(false);
  // Mobil scrollt <main> intern (Dokument-Scroll ist deaktiviert, damit die
  // iOS-Toolbar nicht kollabiert). SvelteKit scrollt sonst window nach oben —
  // das läuft hier ins Leere, daher setzen wir den main-Scroll bei echtem
  // Seitenwechsel (Pfadwechsel) selbst zurück. Query-only-Navigationen
  // (Feed-/Sortier-Filter, noScroll) lassen die Position unberührt.
  let mainEl: HTMLElement | undefined = $state();
  let prevPath = '';
  afterNavigate((nav) => {
    const path = nav.to?.url.pathname ?? '';
    if (mainEl && path && path !== prevPath) mainEl.scrollTop = 0;
    prevPath = path;
  });

  // Shorts mobil: immersiv wie YouTube — Topbar ausgeblendet, kein Top-Padding
  // (das Video nutzt die volle Höhe bis unter die Statusleiste); der Feed
  // bringt dafür einen eigenen Zurück-Pfeil mit. Desktop bleibt unverändert.
  const shortsImmersive = $derived(page.url.pathname.startsWith('/shorts'));

  // App ohne gespeicherte Instanz → Onboarding statt der normalen Shell.
  // Im Web/SSR ist isApp() immer false; im App-Build rendert das Layout rein
  // client-seitig (ssr=false), localStorage ist also verfügbar. Nach dem
  // Verbinden lädt das Onboarding die Seite neu — keine Reaktivität nötig.
  const needsInstance = isApp() && !getInstanceUrl();

  $effect(() => {
    // iOS-Safari (Web): verhindern, dass die BottomNav beim Scrollen springt
    // (env(safe-area-inset-bottom) oszilliert mit der Browser-Toolbar).
    if (!isApp()) stabilizeSafeInsets();
    if (isApp()) {
      initAppBridge();
      initBackButton();
      // Geteilte meshtube.eu-Links (App Links) in-App öffnen
      initDeepLinks((path) => void goto(path));
      // Tap auf Push-Benachrichtigung → zur Ziel-Seite navigieren
      initPushOpen((url) => void goto(url));
    }
  });
</script>

{#if needsInstance}
  <InstanceOnboarding />
{:else}
  <div class={shortsImmersive ? 'max-sm:hidden' : ''}>
    <Topbar
      user={data.user}
      onOpenDrawer={() => (drawerOpen = true)}
      bind:menuOpen={userMenuOpen}
    />
  </div>
  <Sidebar livestreaming={data.config?.livestreaming ?? false} />
  <Drawer
    bind:open={drawerOpen}
    user={data.user}
    livestreaming={data.config?.livestreaming ?? false}
    legal={data.config?.legal}
  />

  <main
    bind:this={mainEl}
    class="max-sm:h-full max-sm:overflow-y-auto max-sm:overscroll-contain pt-[calc(3.5rem+var(--mt-safe-top))] pb-[calc(4rem+var(--mt-safe-bottom))] sm:pb-4 sm:pl-20 {shortsImmersive
      ? 'max-sm:pt-0'
      : ''}"
  >
    <div class="p-4 sm:p-6">
      <!-- Sanfter Einblend-Übergang bei Seitenwechsel (bewusst ohne out:, sonst Layout-Sprünge) -->
      {#key page.url.pathname}
        <div in:fade={{ duration: 150, delay: 50 }}>
          {@render children()}
        </div>
      {/key}
    </div>
  </main>

  <BottomNav user={data.user} onProfile={() => (userMenuOpen = true)} />
  <MiniPlayer />
  <UiHost />
{/if}
