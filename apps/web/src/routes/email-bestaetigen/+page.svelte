<script lang="ts">
  // E-Mail-Bestätigungslink aus der Mail: ?token=… wird beim Laden eingelöst.
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { apiFetch } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  const token = $derived(page.url.searchParams.get('token') ?? '');
  let status = $state<'working' | 'done' | 'invalid'>('working');

  onMount(async () => {
    if (!token) {
      status = 'invalid';
      return;
    }
    const res = await apiFetch('/api/v1/auth/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }).catch(() => null);
    status = res?.ok ? 'done' : 'invalid';
  });
</script>

<svelte:head>
  <title>{t('auth.verifyTitle')} — {instanceName()}</title>
</svelte:head>

<div class="mx-auto max-w-md py-10">
  <h1 class="mb-4 text-2xl font-bold">{t('auth.verifyTitle')}</h1>
  {#if status === 'working'}
    <p class="text-sm text-zinc-400">{t('auth.verifyWorking')}</p>
  {:else if status === 'done'}
    <p class="rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400">
      {t('auth.verifyDone')}
    </p>
    <a href="/login" class="text-accent-text mt-4 inline-block text-sm hover:underline">
      {t('auth.toLogin')}
    </a>
  {:else}
    <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">
      {t('auth.verifyInvalid')}
    </p>
  {/if}
</div>
