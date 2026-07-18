<script lang="ts">
  import { page } from '$app/state';
  import LegalPage from '$lib/components/LegalPage.svelte';
  const content = $derived(page.data.config?.legal?.privacy ?? '');
</script>

<LegalPage title="Datenschutz" {content} />
