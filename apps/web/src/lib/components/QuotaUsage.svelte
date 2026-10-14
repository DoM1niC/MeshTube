<script lang="ts" module>
  import { t } from '#lib/i18n/index.svelte.ts';
  // Antwort von GET /api/v1/videos/quota (-1 = unbegrenzt)
  export interface QuotaInfo {
    quotaBytes: number;
    dailyQuotaBytes: number;
    usedBytes: number;
    dailyUsedBytes: number;
    maxUploadBytes: number;
  }
</script>

<script lang="ts">
  // Kontingent-Progressbar (Studio + Upload): belegter Speicher mit Prozentwert,
  // Warnfarben ab 80 %/95 % und Tagesverbrauch. Lädt selbst; Aufrufer können die
  // Daten über bind:quota mitbenutzen (Upload-Vorabprüfung) und per
  // bind:this + refresh() aktualisieren.
  import { onMount } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import { formatBytes } from '#lib/format.ts';

  let {
    quota = $bindable(null),
    always = false,
    class: className = '',
  }: {
    quota?: QuotaInfo | null;
    /** auch bei „alles unbegrenzt + nichts belegt" anzeigen (Studio) */
    always?: boolean;
    class?: string;
  } = $props();

  export async function refresh() {
    const res = await apiFetch('/api/v1/videos/quota').catch(() => null);
    if (res?.ok) quota = (await res.json()) as QuotaInfo;
  }

  onMount(() => void refresh());

  const visible = $derived(
    quota !== null &&
      (always || quota.quotaBytes >= 0 || quota.dailyQuotaBytes >= 0 || quota.usedBytes > 0),
  );
  const limited = $derived(quota !== null && quota.quotaBytes >= 0);
  const ratio = $derived(
    quota && limited ? Math.min(1, quota.usedBytes / Math.max(1, quota.quotaBytes)) : 0,
  );
  // ab 1 Byte Verbrauch mindestens ein sichtbarer Splitter
  const barWidth = $derived(quota && quota.usedBytes > 0 ? Math.max(ratio * 100, 1.5) : 0);
</script>

{#if quota && visible}
  <div class={className}>
    <div class="mb-1 flex items-baseline justify-between gap-4 text-xs">
      <span class="text-zinc-400">
        {t('studio.quotaStorage')}
        <span class="font-medium text-zinc-200">{formatBytes(quota.usedBytes)}</span>
        {#if limited}
          {t('studio.quotaOf', { total: formatBytes(quota.quotaBytes) })}
        {/if}
      </span>
      {#if limited}
        <span
          class="font-semibold tabular-nums {ratio >= 0.95
            ? 'text-red-400'
            : ratio >= 0.8
              ? 'text-amber-400'
              : 'text-zinc-300'}"
        >
          {Math.round(ratio * 100)} %
        </span>
      {:else}
        <span class="text-zinc-500">{t('upload.unlimited')}</span>
      {/if}
    </div>
    <div class="bg-surface-3 h-2.5 overflow-hidden rounded-full">
      {#if limited}
        <div
          class="h-full rounded-full bg-gradient-to-r transition-all duration-500 {ratio >= 0.95
            ? 'from-red-600 to-red-400'
            : ratio >= 0.8
              ? 'from-amber-600 to-amber-400'
              : 'from-accent to-purple-500'}"
          style="width: {barWidth}%"
        ></div>
      {/if}
    </div>
    {#if quota.dailyQuotaBytes >= 0}
      <p class="mt-1 text-xs text-zinc-500">
        {t('studio.quotaToday')}
        <span class="text-zinc-300">{formatBytes(quota.dailyUsedBytes)}</span>
        {t('studio.quotaOf', { total: formatBytes(quota.dailyQuotaBytes) })}
      </p>
    {/if}
  </div>
{/if}
