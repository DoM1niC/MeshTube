<script lang="ts">
  import { page } from '$app/state';
  import LegalPage from '$lib/components/LegalPage.svelte';
  import { t } from '$lib/i18n/index.svelte';
  const item = $derived(page.data.config?.legal?.contact);
</script>

<LegalPage title={t('legal.contact')} text={item?.text ?? ''} url={item?.url ?? ''} />
