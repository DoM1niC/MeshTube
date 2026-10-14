<script lang="ts">
  import { page } from '$app/state';
  import LegalPage from '#lib/components/LegalPage.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  const item = $derived(page.data.config?.legal?.imprint);
</script>

<LegalPage title={t('legal.imprint')} text={item?.text ?? ''} url={item?.url ?? ''} />
