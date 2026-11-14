<script lang="ts">
  // Multistreaming: den eigenen Stream zusätzlich an YouTube, Twitch oder einen
  // eigenen Server weiterleiten. MediaMTX sendet ohne Umwandlung (services/
  // liveRestream.ts); der Schlüssel geht nur einmal zum Server und kommt nie
  // zurück — angezeigt wird nur, OB einer hinterlegt ist.
  import { apiFetch } from '#lib/api.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import type {
    LiveDestination,
    LiveDestinationList,
    LiveDestinationState,
    LiveIngestProtocol,
  } from '@meshtube/shared';

  let {
    channelId,
    live,
    ingestProtocol,
  }: {
    channelId: string;
    live: boolean;
    ingestProtocol: LiveIngestProtocol | null;
  } = $props();

  // Vorlagen: übliche Ingest-Adressen der großen Plattformen
  const PRESETS: { id: string; label: string; url: string }[] = [
    { id: 'youtube', label: 'YouTube', url: 'rtmp://a.rtmp.youtube.com/live2' },
    { id: 'twitch', label: 'Twitch', url: 'rtmp://live.twitch.tv/app' },
    { id: 'kick', label: 'Kick', url: 'rtmps://fa723fc1b171.global-contribute.live-video.net/app' },
    { id: 'facebook', label: 'Facebook', url: 'rtmps://live-api-s.facebook.com:443/rtmp' },
  ];

  const STATE_LABELS: Record<LiveDestinationState, MessageKey> = {
    offline: 'live.destStateOffline',
    idle: 'live.destStateIdle',
    forwarding: 'live.destStateForwarding',
    error: 'live.destStateError',
    unknown: 'live.destStateUnknown',
  };
  const STATE_CLASSES: Record<LiveDestinationState, string> = {
    offline: 'bg-surface-3 text-zinc-400',
    idle: 'bg-amber-500/15 text-amber-400',
    forwarding: 'bg-emerald-500/15 text-emerald-400',
    error: 'bg-red-500/15 text-red-400',
    unknown: 'bg-surface-3 text-zinc-400',
  };

  let list = $state<LiveDestinationList | null>(null);
  let busy = $state(false);

  // Formular (neu bzw. bearbeiten)
  let editingId = $state<string | null>(null);
  let formOpen = $state(false);
  let formName = $state('');
  let formUrl = $state('');
  let formKey = $state('');
  let formRemoveKey = $state(false);

  // Bitrate je Ziel aus zwei aufeinanderfolgenden Byte-Ständen
  let prevBytes: Record<string, { bytes: number; at: number }> = {};
  let kbpsById = $state<Record<string, number>>({});

  async function load() {
    try {
      const res = await apiFetch(`/api/v1/live/studio/${channelId}/destinations`);
      if (res.ok) apply((await res.json()) as LiveDestinationList);
    } catch {
      /* Instanz kurz nicht erreichbar */
    }
  }

  function apply(next: LiveDestinationList) {
    const now = Date.now();
    const rates: Record<string, number> = {};
    const seen: Record<string, { bytes: number; at: number }> = {};
    for (const item of next.items) {
      if (item.state !== 'forwarding') continue;
      const prev = prevBytes[item.id];
      if (prev && now > prev.at && item.outboundBytes >= prev.bytes) {
        rates[item.id] = ((item.outboundBytes - prev.bytes) * 8) / ((now - prev.at) / 1000) / 1000;
      }
      seen[item.id] = { bytes: item.outboundBytes, at: now };
    }
    prevBytes = seen;
    kbpsById = rates;
    list = next;
  }

  // Während des Streams alle 5 s den Zustand nachziehen (Aufbau, Fehler),
  // offline genügt einmal laden
  $effect(() => {
    void channelId;
    void load();
    if (!live) return;
    return pollWhileVisible(() => void load(), 5000);
  });

  async function errorText(res: Response): Promise<string> {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? t('chat.actionFailed');
  }

  function openNew(presetId: string | null) {
    const preset = PRESETS.find((p) => p.id === presetId);
    editingId = null;
    formName = preset?.label ?? '';
    formUrl = preset?.url ?? '';
    formKey = '';
    formRemoveKey = false;
    formOpen = true;
  }

  function openEdit(item: LiveDestination) {
    editingId = item.id;
    formName = item.name;
    formUrl = item.url;
    formKey = '';
    formRemoveKey = false;
    formOpen = true;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    try {
      const body: Record<string, unknown> = { name: formName, url: formUrl };
      // Leeres Schlüsselfeld beim Bearbeiten = unverändert lassen
      if (formKey.trim()) body.streamKey = formKey.trim();
      else if (editingId && formRemoveKey) body.streamKey = null;
      const res = await apiFetch(
        editingId
          ? `/api/v1/live/studio/${channelId}/destinations/${editingId}`
          : `/api/v1/live/studio/${channelId}/destinations`,
        {
          method: editingId ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        toast(await errorText(res), 'error');
        return;
      }
      apply((await res.json()) as LiveDestinationList);
      formOpen = false;
      formKey = '';
      toast(t('live.destSaved'), 'success');
    } catch {
      toast(t('chat.actionFailed'), 'error');
    } finally {
      busy = false;
    }
  }

  async function toggle(item: LiveDestination) {
    const res = await apiFetch(`/api/v1/live/studio/${channelId}/destinations/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !item.enabled }),
    }).catch(() => null);
    if (!res) toast(t('chat.actionFailed'), 'error');
    else if (res.ok) apply((await res.json()) as LiveDestinationList);
    else toast(await errorText(res), 'error');
  }

  async function remove(item: LiveDestination) {
    const ok = await confirmDialog({
      title: t('live.destDeleteTitle'),
      message: t('live.destDeleteText', { name: item.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/live/studio/${channelId}/destinations/${item.id}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (!res) {
      toast(t('chat.actionFailed'), 'error');
    } else if (res.ok) {
      apply((await res.json()) as LiveDestinationList);
      if (editingId === item.id) formOpen = false;
    } else {
      toast(await errorText(res), 'error');
    }
  }

  // Aus Browser/App gesendete Streams tragen Opus-Ton — RTMP-Plattformen
  // nehmen ihn nicht an. Kann die Instanz umwandeln (Ton-Brücke), erledigt sie
  // das selbst; gewarnt wird nur, wo sie es nicht kann.
  const opusWarning = $derived(
    live &&
      !(list?.audioConversion ?? false) &&
      (ingestProtocol === 'webrtc' || ingestProtocol === 'moq') &&
      (list?.items.some((i) => i.enabled && /^rtmps?:/i.test(i.url)) ?? false),
  );

  const inputClass =
    'border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none';
</script>

<section class="border-accent/30 bg-surface-2/40 space-y-4 rounded-2xl border p-5">
  <div>
    <h2 class="flex items-center gap-2 font-bold">
      <svg
        class="text-accent-text h-5 w-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        ><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle
          cx="18"
          cy="18"
          r="2.5"
        /><path d="M8.3 10.9 15.7 7.1M8.3 13.1l7.4 3.8" /></svg
      >
      {t('live.destTitle')}
    </h2>
    <p class="mt-1 text-sm text-zinc-400">{t('live.destHint')}</p>
  </div>

  {#if list && !list.enabled}
    <p class="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-300">
      {t('live.destDisabled')}
    </p>
  {/if}

  {#if opusWarning}
    <p class="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-300">
      {t('live.destOpusWarning')}
    </p>
  {/if}

  {#if list && list.items.length > 0}
    <ul class="space-y-2">
      {#each list.items as item (item.id)}
        <li class="border-line bg-surface-2/40 rounded-xl border p-3">
          <div class="flex flex-wrap items-center gap-2">
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium">{item.name}</span>
              <span class="block truncate font-mono text-xs text-zinc-500">
                {item.url}{item.hasKey ? ' · ' + t('live.destKeySet') : ''}
              </span>
            </span>
            {#if item.audioConversion}
              <span
                class="bg-surface-3 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-zinc-300"
                use:tooltip={t('live.destAudioConvertedHint')}
              >
                {t('live.destAudioConverted')}
              </span>
            {/if}
            <span
              class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium {STATE_CLASSES[
                item.state
              ]}"
            >
              {t(STATE_LABELS[item.state])}{#if item.state === 'forwarding' && kbpsById[item.id]}
                · {(kbpsById[item.id]! / 1000).toFixed(1)} Mbit/s{/if}
            </span>
            <label class="flex shrink-0 items-center gap-1.5 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={item.enabled}
                onchange={() => toggle(item)}
                disabled={!list.enabled && !item.enabled}
                class="accent-accent h-4 w-4"
              />
              {t('live.destEnabled')}
            </label>
            <button
              type="button"
              onclick={() => openEdit(item)}
              class="text-accent-text shrink-0 text-xs hover:underline">{t('live.destEdit')}</button
            >
            <button
              type="button"
              onclick={() => remove(item)}
              class="shrink-0 text-xs text-red-400 hover:underline">{t('common.delete')}</button
            >
          </div>
          {#if item.state === 'error' && item.lastError}
            <p class="mt-1.5 text-xs break-words text-red-400">{item.lastError}</p>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if list}
    <p class="text-sm text-zinc-500">{t('live.destEmpty')}</p>
  {/if}

  {#if list?.enabled && !formOpen}
    <div class="flex flex-wrap gap-2">
      {#each PRESETS as preset (preset.id)}
        <button
          type="button"
          onclick={() => openNew(preset.id)}
          disabled={list.items.length >= list.max}
          class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm disabled:opacity-40"
        >
          + {preset.label}
        </button>
      {/each}
      <button
        type="button"
        onclick={() => openNew(null)}
        disabled={list.items.length >= list.max}
        class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm disabled:opacity-40"
      >
        + {t('live.destCustom')}
      </button>
    </div>
    {#if list.items.length >= list.max}
      <p class="text-xs text-zinc-500">{t('live.destLimit', { max: list.max })}</p>
    {/if}
  {/if}

  {#if formOpen}
    <form onsubmit={save} class="border-line space-y-3 rounded-xl border p-4">
      <p class="text-sm font-medium">
        {editingId ? t('live.destEditTitle') : t('live.destAddTitle')}
      </p>
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="block">
          <span class="mb-1 block text-xs text-zinc-400">{t('live.destName')}</span>
          <input bind:value={formName} required maxlength="60" class={inputClass} />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-zinc-400">{t('live.destUrl')}</span>
          <input
            bind:value={formUrl}
            required
            maxlength="500"
            placeholder="rtmp://…"
            spellcheck="false"
            autocomplete="off"
            class="{inputClass} font-mono"
          />
        </label>
      </div>
      <label class="block">
        <span class="mb-1 block text-xs text-zinc-400">{t('live.destKey')}</span>
        <input
          type="password"
          bind:value={formKey}
          maxlength="500"
          autocomplete="new-password"
          placeholder={editingId ? t('live.destKeyKeep') : t('live.destKeyPlaceholder')}
          class={inputClass}
        />
      </label>
      {#if editingId && list?.items.find((i) => i.id === editingId)?.hasKey}
        <label class="flex items-center gap-2 text-xs text-zinc-400">
          <input type="checkbox" bind:checked={formRemoveKey} class="accent-accent h-4 w-4" />
          {t('live.destKeyRemove')}
        </label>
      {/if}
      <p class="text-xs text-zinc-500">{t('live.destUrlHint')}</p>
      <div class="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {t('common.save')}
        </button>
        <button
          type="button"
          onclick={() => (formOpen = false)}
          class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm"
        >
          {t('common.cancel')}
        </button>
      </div>
    </form>
  {/if}
</section>
