<script lang="ts">
  // Passwort-Reset-Link aus der Mail: ?token=… + neues Passwort setzen.
  import { page } from '$app/state';
  import { apiFetch } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  const token = $derived(page.url.searchParams.get('token') ?? '');
  let password = $state('');
  let busy = $state(false);
  let done = $state(false);
  let error = $state<string | null>(null);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || password.length < 8) return;
    busy = true;
    error = null;
    try {
      const res = await apiFetch('/api/v1/auth/password-reset/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      if (res.ok) {
        done = true;
      } else {
        error = t('auth.resetInvalid');
      }
    } catch {
      error = t('auth.serverUnreachable');
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{t('auth.resetTitle')} — {instanceName()}</title>
</svelte:head>

<div class="mx-auto max-w-md py-10">
  <h1 class="mb-4 text-2xl font-bold">{t('auth.resetTitle')}</h1>
  {#if done}
    <p class="rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400">
      {t('auth.resetDone')}
    </p>
    <a href="/login" class="text-accent-text mt-4 inline-block text-sm hover:underline">
      {t('auth.toLogin')}
    </a>
  {:else if !token}
    <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{t('auth.resetInvalid')}</p>
  {:else}
    <form onsubmit={submit} class="space-y-4">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('auth.resetNewPassword')}</span>
        <input
          type="password"
          bind:value={password}
          required
          minlength="8"
          autocomplete="new-password"
          class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
        <span class="mt-1 block text-xs text-zinc-500">{t('auth.passwordHint')}</span>
      </label>
      {#if error}
        <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
      {/if}
      <button
        type="submit"
        disabled={busy || password.length < 8}
        class="bg-accent hover:bg-accent-hover w-full rounded-lg py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
      >
        {busy ? t('auth.pleaseWait') : t('auth.resetConfirm')}
      </button>
    </form>
  {/if}
</div>
