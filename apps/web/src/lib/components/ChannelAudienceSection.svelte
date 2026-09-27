<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';
  // Studio-Abschnitt „Sichtbarkeit": steuert, wer den Kanal + ALLE seine Inhalte
  // sieht (öffentlich / nur registrierte / privat / ausgewählter Nutzer-Kreis).
  import { apiFetch } from '$lib/api';
  import AudiencePicker from '$lib/components/AudiencePicker.svelte';
  import type { ChannelAudience } from '@meshtube/shared';
  import Select from '$lib/components/Select.svelte';
  import { toast } from '$lib/ui.svelte';

  let { channelId, initial }: { channelId: string; initial: ChannelAudience } = $props();

  let audience = $state<ChannelAudience>(initial);
  let saving = $state(false);

  const options = [
    { value: 'public', label: 'Öffentlich — für alle sichtbar' },
    { value: 'registered', label: 'Nur registrierte Nutzer' },
    { value: 'private', label: 'Privat — nur ich, Bearbeiter & Admins' },
    { value: 'circle', label: 'Nutzer-Kreis — ausgewählte Personen' },
  ];
  const hints: Record<ChannelAudience, string> = {
    public: 'Kanal und Videos erscheinen überall (Startseite, Suche, Föderation).',
    registered:
      'Nur angemeldete Nutzer sehen Kanal und Videos — nichts für Gäste, keine Föderation.',
    private: 'Nur du (plus Bearbeiter und Admins) siehst den Kanal und seine Inhalte.',
    circle:
      'Zusätzlich zu dir/Bearbeitern/Admins sehen nur die unten ausgewählten Nutzer den Kanal.',
  };

  async function onChange(next: ChannelAudience) {
    const prev = audience;
    audience = next;
    saving = true;
    const res = await apiFetch(`/api/v1/channels/${channelId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audience: next }),
    });
    saving = false;
    if (res.ok) {
      toast(t('studio.audienceSaved'), 'success');
    } else {
      audience = prev;
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Speichern fehlgeschlagen.', 'error');
    }
  }
</script>

<section class="border-line bg-surface-2 rounded-2xl border p-5">
  <h2 class="mb-1 flex items-center gap-2 font-semibold">
    Sichtbarkeit
    {#if audience !== 'public'}
      <span class="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-400">
        eingeschränkt
      </span>
    {/if}
  </h2>
  <p class="mb-3 text-sm text-zinc-400">
    Legt fest, wer diesen Kanal und alle seine Videos sehen darf.
  </p>

  <div class="max-w-md">
    <Select
      value={audience}
      {options}
      disabled={saving}
      onChange={(v) => void onChange(v as ChannelAudience)}
    />
  </div>
  <p class="mt-2 text-xs text-zinc-500">{hints[audience]}</p>

  {#if audience === 'circle'}
    <div class="border-line mt-4 border-t pt-4">
      <AudiencePicker
        baseUrl={`/api/v1/channels/${channelId}/audience-members`}
        emptyHint="Noch niemand ausgewählt — außer dir, Bearbeitern und Admins sieht niemand den Kanal."
      />
    </div>
  {/if}
</section>
