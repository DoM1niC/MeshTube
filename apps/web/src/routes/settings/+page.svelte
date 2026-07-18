<script lang="ts">
  import { onMount } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { clearInstanceUrl, clearSessionToken, getInstanceUrl, isApp } from '$lib/api';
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
  import { confirmDialog } from '$lib/ui.svelte';

  let { data } = $props();

  const appMode = isApp();
  const instanceUrl = appMode ? getInstanceUrl() : null;

  onMount(() => {
    if (!data.user) void goto('/login');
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
