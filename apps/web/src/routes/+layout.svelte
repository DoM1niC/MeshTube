<script lang="ts">
  import '../app.css';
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
    {@render children()}
  </div>
</main>

<BottomNav />
<UiHost />
