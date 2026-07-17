<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import BottomNav from '$lib/components/BottomNav.svelte';
  import Drawer from '$lib/components/Drawer.svelte';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import Topbar from '$lib/components/Topbar.svelte';
  import UiHost from '$lib/components/UiHost.svelte';

  let { data, children } = $props();
  let userMenuOpen = $state(false);
  let drawerOpen = $state(false);
</script>

<Topbar user={data.user} onOpenDrawer={() => (drawerOpen = true)} bind:menuOpen={userMenuOpen} />
<Sidebar />
<Drawer bind:open={drawerOpen} user={data.user} />

<main class="pt-14 pb-16 sm:pb-4 sm:pl-20">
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
