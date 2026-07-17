<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import BottomNav from '$lib/components/BottomNav.svelte';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import Topbar from '$lib/components/Topbar.svelte';
  import UiHost from '$lib/components/UiHost.svelte';

  let { data, children } = $props();
  let sidebarCollapsed = $state(false);
</script>

<Topbar user={data.user} onToggleSidebar={() => (sidebarCollapsed = !sidebarCollapsed)} />
<Sidebar collapsed={sidebarCollapsed} />

<main class="pt-14 pb-16 transition-[padding] sm:pb-4 {sidebarCollapsed ? 'sm:pl-20' : 'sm:pl-60'}">
  <div class="p-4 sm:p-6">
    <!-- Sanfter Einblend-Übergang bei Seitenwechsel (bewusst ohne out:, sonst Layout-Sprünge) -->
    {#key page.url.pathname}
      <div in:fade={{ duration: 150, delay: 50 }}>
        {@render children()}
      </div>
    {/key}
  </div>
</main>

<BottomNav />
<UiHost />
