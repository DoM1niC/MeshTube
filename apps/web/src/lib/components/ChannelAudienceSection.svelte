<script lang="ts">
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  // Studio-Abschnitt „Sichtbarkeit": steuert, wer den Kanal + ALLE seine Inhalte
  // sieht (öffentlich / nur registrierte / privat / ausgewählter Nutzer-Kreis).
  import { apiFetch } from '#lib/api.ts';
  import AudiencePicker from '#lib/components/AudiencePicker.svelte';
  import type { ChannelAudience } from '@meshtube/shared';
  import Select from '#lib/components/Select.svelte';
  import { toast } from '#lib/ui.svelte.ts';

  let { channelId, initial }: { channelId: string; initial: ChannelAudience } = $props();

  // Folgt dem geladenen Stand; eine Auswahl überschreibt ihn bis zum nächsten
  let audience = $derived<ChannelAudience>(initial);
  let saving = $state(false);

  const options = $derived([
    { value: 'public', label: t('studio.audPublic') },
    { value: 'registered', label: t('studio.audRegistered') },
    { value: 'private', label: t('studio.audPrivate') },
    { value: 'circle', label: t('studio.visibilityCircleLong') },
  ]);
  const hints: Record<ChannelAudience, MessageKey> = {
    public: 'studio.audHintPublic',
    registered: 'studio.audHintRegistered',
    private: 'studio.audHintPrivate',
    circle: 'studio.audHintCircle',
  };

  async function onChange(next: ChannelAudience) {
    const prev = audience;
    audience = next;
    saving = true;
    const res = await apiFetch(`/api/v1/channels/${channelId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audience: next }),
    }).catch(() => null);
    // Auch bei Netzfehler freigeben und die Auswahl zurücknehmen — sonst
    // bliebe die Liste gesperrt und zeigte einen Stand, der nie gespeichert wurde
    saving = false;
    if (!res) {
      audience = prev;
      toast(t('studio.saveFailed'), 'error');
      return;
    }
    if (res.ok) {
      toast(t('studio.audienceSaved'), 'success');
    } else {
      audience = prev;
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('studio.saveFailed'), 'error');
    }
  }
</script>

<section class="border-line bg-surface-2 rounded-2xl border p-5">
  <h2 class="mb-1 flex items-center gap-2 font-semibold">
    {t('studio.visibilityLabel')}
    {#if audience !== 'public'}
      <span class="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-400">
        {t('studio.audRestricted')}
      </span>
    {/if}
  </h2>
  <p class="mb-3 text-sm text-zinc-400">
    {t('studio.audIntro')}
  </p>

  <div class="max-w-md">
    <Select
      value={audience}
      {options}
      disabled={saving}
      onChange={(v) => void onChange(v as ChannelAudience)}
    />
  </div>
  <p class="mt-2 text-xs text-zinc-500">{t(hints[audience])}</p>

  {#if audience === 'circle'}
    <div class="border-line mt-4 border-t pt-4">
      <AudiencePicker
        baseUrl={`/api/v1/channels/${channelId}/audience-members`}
        emptyHint={t('studio.circleEmptyChannel')}
      />
    </div>
  {/if}
</section>
