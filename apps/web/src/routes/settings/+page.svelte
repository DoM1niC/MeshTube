<script lang="ts">
  import { onMount } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { clearInstanceUrl, clearSessionToken, getInstanceUrl, isApp } from '$lib/api';
  import ImageCropUpload from '$lib/components/ImageCropUpload.svelte';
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
