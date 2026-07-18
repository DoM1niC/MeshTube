<script lang="ts">
  import { page } from '$app/state';
  import LegalPage from '$lib/components/LegalPage.svelte';
  const item = $derived(page.data.config?.legal?.imprint);
</script>

<LegalPage title="Impressum" text={item?.text ?? ''} url={item?.url ?? ''} />
