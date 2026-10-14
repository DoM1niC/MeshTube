<script lang="ts">
  import { page } from '$app/state';
  import LegalPage from '#lib/components/LegalPage.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  const item = $derived(page.data.config?.legal?.privacy);
</script>

<LegalPage title={t('legal.privacy')} text={item?.text ?? ''} url={item?.url ?? ''} />
