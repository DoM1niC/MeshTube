<script lang="ts">
  import { onMount } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import type { NotificationPrefKey, NotificationPrefs } from '@meshtube/shared';
  import { apiFetch, clearInstanceUrl, clearSessionToken, getInstanceUrl, isApp } from '$lib/api';
  import ImageCropUpload from '$lib/components/ImageCropUpload.svelte';
  import Select from '$lib/components/Select.svelte';
  import {
    playerPrefs,
    seekOptions,
    setAutoplay,
    setQuality,
    setSeekSeconds,
    type QualityPref,
  } from '$lib/playerPrefs.svelte';
  import { disablePush, enablePush, getPushStatus } from '$lib/push';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  let { data } = $props();

  const appMode = isApp();
  const instanceUrl = appMode ? getInstanceUrl() : null;

  // ── Benachrichtigungen ─────────────────────────────────────────────
  let pushSupported = $state(true);
  let pushActive = $state(false);
  let pushBusy = $state(false);
  let notifPrefs = $state<NotificationPrefs | null>(null);

  const prefRows: { key: NotificationPrefKey; label: string; hint: string }[] = [
    { key: 'new-video', label: 'Neue Videos', hint: 'Neue Videos & Shorts abonnierter Kanäle.' },
    { key: 'live', label: 'Livestreams', hint: 'Ein abonnierter Kanal geht live.' },
    {
      key: 'comments',
      label: 'Kommentare',
      hint: 'Kommentare zu deinen Videos und Antworten auf deine Kommentare.',
    },
    { key: 'mentions', label: 'Erwähnungen', hint: '@Erwähnungen in Kommentaren.' },
    { key: 'vod-ready', label: 'Aufnahmen', hint: 'Deine Stream-Aufnahme ist fertig.' },
    { key: 'collab', label: 'Zusammenarbeit', hint: 'Collab-Einladungen und Zusagen.' },
  ];

  async function togglePush() {
    if (pushBusy) return;
    pushBusy = true;
    try {
      if (pushActive) {
        await disablePush();
        pushActive = false;
        toast('Push auf diesem Gerät deaktiviert.', 'success');
      } else {
        await enablePush();
        const status = await getPushStatus();
        pushActive = status.active;
        toast(
          pushActive
            ? 'Push auf diesem Gerät aktiviert.'
            : 'Push angefragt — warte auf den Push-Dienst …',
          pushActive ? 'success' : 'info',
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Push-Änderung fehlgeschlagen.', 'error');
    } finally {
      pushBusy = false;
    }
  }

  async function togglePref(key: NotificationPrefKey) {
    if (!notifPrefs) return;
    const next = !notifPrefs[key];
    notifPrefs = { ...notifPrefs, [key]: next };
    const res = await apiFetch('/api/v1/notifications/prefs', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [key]: next }),
    }).catch(() => null);
    if (!res?.ok) {
      notifPrefs = { ...notifPrefs, [key]: !next }; // zurückrollen
      toast('Einstellung konnte nicht gespeichert werden.', 'error');
    }
  }

  onMount(() => {
    if (!data.user) {
      void goto('/login');
      return;
    }
    void getPushStatus().then((status) => {
      pushSupported = status.supported;
      pushActive = status.active;
    });
    void apiFetch('/api/v1/notifications/prefs')
      .then((res) => (res.ok ? (res.json() as Promise<NotificationPrefs>) : null))
      .then((prefs) => {
        if (prefs) notifPrefs = prefs;
      })
      .catch(() => {});
  });

  async function switchInstance() {
    const ok = await confirmDialog({
      title: 'Instanz wechseln',
      message:
        'Du wirst von dieser Instanz abgemeldet und kannst dich danach mit einer anderen MeshTube-Instanz verbinden.',
      confirmLabel: 'Instanz wechseln',
      danger: true,
    });
    if (!ok) return;
    clearInstanceUrl();
    clearSessionToken();
    location.reload();
  }
</script>

<svelte:head>
  <title>Einstellungen — MeshTube</title>
</svelte:head>

{#if data.user}
  <div class="mx-auto max-w-2xl">
    <h1 class="mb-6 text-2xl font-bold">Einstellungen</h1>

    <div class="border-line bg-surface-2 rounded-2xl border p-6">
      <h2 class="mb-4 font-semibold">Profil</h2>
      <div class="mb-5">
        <span class="mb-1 block text-sm text-zinc-400">Avatar (1:1)</span>
        <ImageCropUpload
          endpoint="/api/v1/users/me/avatar"
          aspect={1}
          shape="round"
          label="Avatar ändern"
          currentUrl={data.user.avatarUrl}
          fallbackText={data.user.displayName}
          onUpdated={() => void invalidateAll()}
        />
        {#if data.user.authProvider === 'oidc'}
          <p class="mt-2 text-xs text-zinc-500">
            Hinweis: Dein Avatar wird regelmäßig vom SSO-Provider synchronisiert und kann ein
            manuell gesetztes Bild überschreiben.
          </p>
        {/if}
      </div>
      <dl class="space-y-2 text-sm">
        <div class="flex gap-4">
          <dt class="w-32 text-zinc-400">Anzeigename</dt>
          <dd>{data.user.displayName}</dd>
        </div>
        <div class="flex gap-4">
          <dt class="w-32 text-zinc-400">E-Mail</dt>
          <dd>{data.user.email}</dd>
        </div>
        <div class="flex gap-4">
          <dt class="w-32 text-zinc-400">Rolle</dt>
          <dd>{data.user.role === 'admin' ? 'Administrator' : 'Nutzer'}</dd>
        </div>
        <div class="flex gap-4">
          <dt class="w-32 text-zinc-400">Anmeldung</dt>
          <dd>{data.user.authProvider === 'local' ? 'Lokales Konto' : 'SSO (OIDC)'}</dd>
        </div>
      </dl>
    </div>

    <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
      <h2 class="mb-4 font-semibold">Wiedergabe</h2>

      <div class="flex items-center justify-between gap-4 border-b border-line/70 py-3">
        <span class="min-w-0">
          <span class="block text-sm font-medium">Nächstes Video automatisch abspielen</span>
          <span class="block text-xs text-zinc-500">
            Nach dem Ende startet automatisch ein empfohlenes Video.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={playerPrefs.autoplayNext}
          aria-label="Nächstes Video automatisch abspielen"
          onclick={() => setAutoplay(!playerPrefs.autoplayNext)}
          class="inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors {playerPrefs.autoplayNext
            ? 'bg-accent'
            : 'bg-zinc-600'}"
        >
          <span
            class="h-5 w-5 rounded-full bg-white transition-transform {playerPrefs.autoplayNext
              ? 'translate-x-5'
              : 'translate-x-0'}"
          ></span>
        </button>
      </div>

      <div class="flex items-center justify-between gap-4 py-3">
        <span class="min-w-0">
          <span class="block text-sm font-medium">Sprungintervall</span>
          <span class="block text-xs text-zinc-500">
            Vor-/Zurückspringen (Tasten ←/→, Player-Buttons, System-Steuerung).
          </span>
        </span>
        <div class="w-36 shrink-0">
          <Select
            value={String(playerPrefs.seekSeconds)}
            options={seekOptions.map((s) => ({ value: String(s), label: `${s} Sekunden` }))}
            ariaLabel="Sprungintervall"
            onChange={(v) => setSeekSeconds(Number(v))}
          />
        </div>
      </div>
    </div>

    <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
      <h2 class="mb-4 font-semibold">Qualität</h2>
      <div class="flex items-center justify-between gap-4 py-1">
        <span class="min-w-0">
          <span class="block text-sm font-medium">Standard-Videoqualität</span>
          <span class="block text-xs text-zinc-500">
            Beim Start vorausgewählt — jederzeit im Player änderbar.
          </span>
        </span>
        <div class="w-44 shrink-0">
          <Select
            value={playerPrefs.quality}
            options={[
              { value: 'auto', label: 'Automatisch (empfohlen)' },
              { value: 'high', label: 'Höhere Bildqualität' },
              { value: 'saver', label: 'Datensparmodus' },
            ]}
            ariaLabel="Standard-Videoqualität"
            onChange={(v) => setQuality(v as QualityPref)}
          />
        </div>
      </div>
    </div>

    <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
      <h2 class="mb-4 font-semibold">Benachrichtigungen</h2>

      <!-- Push auf diesem Gerät (Web: Browser-Push; App: UnifiedPush via ntfy & Co.) -->
      <div class="border-line/70 flex items-center justify-between gap-4 border-b py-3">
        <span class="min-w-0">
          <span class="block text-sm font-medium">Push auf diesem Gerät</span>
          <span class="block text-xs text-zinc-500">
            {#if appMode}
              Über deinen UnifiedPush-Dienst (z. B. ntfy) — auch wenn die App geschlossen ist.
            {:else}
              Browser-Benachrichtigungen, auch wenn MeshTube nicht geöffnet ist.
            {/if}
          </span>
        </span>
        {#if pushSupported}
          <button
            type="button"
            role="switch"
            aria-checked={pushActive}
            aria-label="Push auf diesem Gerät"
            disabled={pushBusy}
            onclick={togglePush}
            class="inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors disabled:opacity-50 {pushActive
              ? 'bg-accent'
              : 'bg-zinc-600'}"
          >
            <span
              class="h-5 w-5 rounded-full bg-white transition-transform {pushActive
                ? 'translate-x-5'
                : 'translate-x-0'}"
            ></span>
          </button>
        {:else}
          <span class="shrink-0 text-xs text-zinc-500">Nicht unterstützt</span>
        {/if}
      </div>

      <!-- Welche Benachrichtigungen (wirken auf Glocke UND Push) -->
      {#if notifPrefs}
        {#each prefRows as row, index (row.key)}
          <div
            class="flex items-center justify-between gap-4 py-3 {index < prefRows.length - 1
              ? 'border-line/70 border-b'
              : ''}"
          >
            <span class="min-w-0">
              <span class="block text-sm font-medium">{row.label}</span>
              <span class="block text-xs text-zinc-500">{row.hint}</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={notifPrefs[row.key]}
              aria-label={row.label}
              onclick={() => togglePref(row.key)}
              class="inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors {notifPrefs[
                row.key
              ]
                ? 'bg-accent'
                : 'bg-zinc-600'}"
            >
              <span
                class="h-5 w-5 rounded-full bg-white transition-transform {notifPrefs[row.key]
                  ? 'translate-x-5'
                  : 'translate-x-0'}"
              ></span>
            </button>
          </div>
        {/each}
      {:else}
        <p class="py-3 text-sm text-zinc-500">Einstellungen werden geladen …</p>
      {/if}
    </div>

    {#if appMode}
      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">Instanz</h2>
        <p class="mb-1 text-sm text-zinc-400">Verbunden mit</p>
        <p class="mb-4 text-sm font-medium break-all">{instanceUrl ?? '—'}</p>
        <button
          type="button"
          onclick={switchInstance}
          class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium"
        >
          Instanz wechseln
        </button>
        <p class="mt-3 text-xs text-zinc-500">
          Beim Wechsel wirst du abgemeldet; deine Daten bleiben auf der Instanz erhalten.
        </p>
      </div>
    {/if}
  </div>
{/if}
