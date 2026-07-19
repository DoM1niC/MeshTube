<script lang="ts">
  import { apiFetch } from '$lib/api';
  import ChannelAnalyticsView from '$lib/components/ChannelAnalyticsView.svelte';
  import Select from '$lib/components/Select.svelte';
  import type { ChannelAnalytics } from '$lib/analytics';
  import { t } from '$lib/i18n/index.svelte';

  let { data } = $props();

  let selectedId = $state(data.channels[0]?.id ?? '');
  let analytics = $state<ChannelAnalytics | null>(null);
  let loading = $state(false);

  // Statistiken des gewählten Kanals laden (kein Reaktivitätsloop: liest nur selectedId)
  $effect(() => {
    const id = selectedId;
    if (!id) {
      analytics = null;
      return;
    }
    let cancelled = false;
    loading = true;
    void apiFetch(`/api/v1/channels/${id}/analytics`)
      .then(async (res) => {
        const body = res.ok ? ((await res.json()) as ChannelAnalytics) : null;
        if (!cancelled) {
          analytics = body;
          loading = false;
        }
      })
      .catch(() => {
        if (!cancelled) loading = false;
      });
    return () => {
      cancelled = true;
    };
  });
</script>

<svelte:head>
  <title>{t('studio.analyticsPageTitle')}</title>
</svelte:head>

<div class="mb-6 flex flex-wrap items-center justify-between gap-3">
  <h1 class="flex items-center gap-2 text-2xl font-bold">
    <svg
      class="text-accent h-6 w-6"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <path stroke-linecap="round" stroke-linejoin="round" d="M4 19V5m0 14h16M8 15v-4m4 4V8m4 7v-6" />
    </svg>
    {t('studio.channelAnalyticsHeading')}
  </h1>
  <div class="flex items-center gap-2">
    <a
      href="/studio"
      class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm font-medium"
    >
      {t('studio.backToStudio')}
    </a>
    {#if data.channels.length > 1}
      <Select
        bind:value={selectedId}
        options={data.channels.map((ch) => ({ value: ch.id, label: ch.name }))}
        ariaLabel={t('studio.channel')}
      />
    {/if}
  </div>
</div>

{#if data.channels.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">{t('studio.noChannel')}</p>
  </div>
{:else}
  <ChannelAnalyticsView {analytics} {loading} />
{/if}
