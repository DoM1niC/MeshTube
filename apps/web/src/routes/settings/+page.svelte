<script lang="ts">
  import { onMount } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import ImageCropUpload from '$lib/components/ImageCropUpload.svelte';

  let { data } = $props();

  onMount(() => {
    if (!data.user) void goto('/login');
  });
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
  </div>
{/if}
