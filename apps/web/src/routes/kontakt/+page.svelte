<script lang="ts">
  import { page } from '$app/state';
  import LegalPage from '$lib/components/LegalPage.svelte';
  const content = $derived(page.data.config?.legal?.contact ?? '');
</script>

<LegalPage title="Kontakt" {content} />
