<script lang="ts">
  // Passwort vergessen: E-Mail eingeben → Server verschickt (falls Konto
  // existiert) einen Reset-Link. Antwort ist bewusst immer gleich (keine
  // Auskunft, ob die Adresse registriert ist).
  import { apiFetch } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { toast } from '#lib/ui.svelte.ts';

  let email = $state('');
  let busy = $state(false);
  let done = $state(false);
  let mailUnavailable = $state(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !email.trim()) return;
    busy = true;
    try {
      const res = await apiFetch('/api/v1/auth/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      if (res.ok) {
        const body = (await res.json()) as { mailAvailable?: boolean };
        mailUnavailable = body.mailAvailable === false;
        done = true;
      } else {
        // Sonst passierte bei 429 (zu viele Versuche) oder ungültiger Adresse sichtbar nichts
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('watch.actionFailed'), 'error');
      }
    } catch {
      toast(t('watch.actionFailed'), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{t('auth.resetTitle')} — {instanceName()}</title>
</svelte:head>

<div class="mx-auto max-w-md py-10">
  <h1 class="mb-2 text-2xl font-bold">{t('auth.resetTitle')}</h1>
  {#if done}
    {#if mailUnavailable}
      <p class="rounded-lg bg-amber-500/15 px-4 py-3 text-sm text-amber-400">
        {t('auth.resetMailUnavailable')}
      </p>
    {:else}
      <p class="rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400">
        {t('auth.resetRequested')}
      </p>
    {/if}
    <a href="/login" class="text-accent-text mt-4 inline-block text-sm hover:underline">
      {t('auth.toLogin')}
    </a>
  {:else}
    <p class="mb-4 text-sm text-zinc-400">{t('auth.resetIntro')}</p>
    <form onsubmit={submit} class="space-y-4">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('auth.email')}</span>
        <input
          type="email"
          bind:value={email}
          required
          class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <button
        type="submit"
        disabled={busy}
        class="bg-accent hover:bg-accent-hover w-full rounded-lg py-2.5 text-sm font-semibold text-white transition disabled:opacity-50"
      >
        {busy ? t('auth.pleaseWait') : t('auth.resetSend')}
      </button>
    </form>
  {/if}
</div>
