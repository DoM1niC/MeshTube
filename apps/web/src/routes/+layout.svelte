<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import { goto } from '$app/navigation';
  import { getInstanceUrl, initAppBridge, isApp } from '$lib/api';
  import { initBackButton, initDeepLinks, initPushOpen } from '$lib/native';
  import BottomNav from '$lib/components/BottomNav.svelte';
  import Drawer from '$lib/components/Drawer.svelte';
  import InstanceOnboarding from '$lib/components/InstanceOnboarding.svelte';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import Topbar from '$lib/components/Topbar.svelte';
  import UiHost from '$lib/components/UiHost.svelte';

  let { data, children } = $props();
  let userMenuOpen = $state(false);
  let drawerOpen = $state(false);

  // App ohne gespeicherte Instanz → Onboarding statt der normalen Shell.
  // Im Web/SSR ist isApp() immer false; im App-Build rendert das Layout rein
  // client-seitig (ssr=false), localStorage ist also verfügbar. Nach dem
  // Verbinden lädt das Onboarding die Seite neu — keine Reaktivität nötig.
  const needsInstance = isApp() && !getInstanceUrl();

  $effect(() => {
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
  <Topbar user={data.user} onOpenDrawer={() => (drawerOpen = true)} bind:menuOpen={userMenuOpen} />
  <Sidebar livestreaming={data.config?.livestreaming ?? false} />
  <Drawer
    bind:open={drawerOpen}
    user={data.user}
    livestreaming={data.config?.livestreaming ?? false}
    legal={data.config?.legal}
  />

  <main
    class="pt-[calc(3.5rem+var(--mt-safe-top))] pb-[calc(4rem+var(--mt-safe-bottom))] sm:pb-4 sm:pl-20"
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
  <UiHost />
{/if}
