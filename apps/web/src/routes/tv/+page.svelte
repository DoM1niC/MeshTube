<script lang="ts">
  // Gerät verbinden: Hier bestätigt ein angemeldetes Handy (oder ein Computer)
  // den Zahlencode, den ein Fernseher — oder ein anderes Gerät beim „Mit
  // Zahlencode anmelden" — zeigt. Der QR-Code führt mit ?code= hierher, im Menü
  // steht „Gerät verbinden". Ablauf/Sicherheit: services/deviceLogins.ts.
  //
  // Zweite Art Code auf derselben Seite: der KOPPLUNGSCODE eines Fernsehers
  // („Mit Smartphone verbinden", services/cast.ts). Er meldet niemanden an,
  // sondern erlaubt diesem Konto, den Fernseher zu steuern. Welche Art gemeint
  // ist, erkennt die Seite selbst — beide Code-Räume sind überschneidungsfrei.
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { apiFetch } from '#lib/api.ts';
  import { refreshCastScreens } from '#lib/cast/sender.svelte.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  let step = $state<'enter' | 'confirm' | 'done' | 'denied'>('enter');
  /** login = Anmeldecode eines Geräts · link = Kopplungscode eines Fernsehers */
  let kind = $state<'login' | 'link'>('login');
  let code = $state(page.url.searchParams.get('code') ?? '');
  let deviceName = $state('');
  let error = $state<string | null>(null);
  let busy = $state(false);

  const digitCount = $derived(code.replace(/\D/g, '').length);

  /** Beim Tippen gruppieren („1234-5678") — nach der achten Ziffer gleich weiter. */
  function onCodeInput(event: Event & { currentTarget: HTMLInputElement }) {
    const digits = event.currentTarget.value.replace(/\D/g, '').slice(0, 8);
    code = digits.length > 4 ? `${digits.slice(0, 4)}-${digits.slice(4)}` : digits;
    if (digits.length === 8 && !busy) void lookup();
  }

  const loginHref = $derived(
    `/login?next=${encodeURIComponent(`/tv${code.trim() ? `?code=${code.trim()}` : ''}`)}`,
  );

  async function lookup(event?: SubmitEvent) {
    event?.preventDefault();
    if (!code.trim()) return;
    error = null;
    busy = true;
    try {
      const res = await apiFetch(`/api/v1/auth/device/${encodeURIComponent(code.trim())}`);
      if (res.ok) {
        const body = (await res.json()) as { userCode: string; deviceName: string };
        kind = 'login';
        code = body.userCode;
        deviceName = body.deviceName;
        step = 'confirm';
        return;
      }
      // Kein Anmeldecode — vielleicht der Kopplungscode eines Fernsehers
      const linkRes = await apiFetch(`/api/v1/cast/link-codes/${encodeURIComponent(code.trim())}`);
      if (!linkRes.ok) {
        error = t('tv.activateInvalid');
        step = 'enter';
        return;
      }
      const link = (await linkRes.json()) as { code: string; screen: { name: string } };
      kind = 'link';
      code = link.code;
      deviceName = link.screen.name;
      step = 'confirm';
    } catch {
      error = t('auth.serverUnreachable');
    } finally {
      busy = false;
    }
  }

  async function decide(approve: boolean) {
    error = null;
    // Kopplung ablehnen braucht keinen Server: der Code verfällt von selbst
    if (kind === 'link' && !approve) {
      step = 'denied';
      return;
    }
    busy = true;
    try {
      if (kind === 'link') {
        const res = await apiFetch(`/api/v1/cast/link-codes/${encodeURIComponent(code)}/confirm`, {
          method: 'POST',
        });
        if (!res.ok) {
          error = t('tv.activateInvalid');
          step = 'enter';
          return;
        }
        // Der Fernseher taucht sofort im Cast-Knopf auf
        await refreshCastScreens();
        step = 'done';
        return;
      }
      const res = await apiFetch(
        `/api/v1/auth/device/${encodeURIComponent(code)}/${approve ? 'approve' : 'deny'}`,
        { method: 'POST' },
      );
      if (!res.ok) {
        error = t('tv.activateInvalid');
        step = 'enter';
        return;
      }
      step = approve ? 'done' : 'denied';
    } catch {
      error = t('auth.serverUnreachable');
    } finally {
      busy = false;
    }
  }

  function another() {
    code = '';
    deviceName = '';
    error = null;
    kind = 'login';
    step = 'enter';
  }

  // Vom QR-Code des Fernsehers: Code steht schon in der URL
  onMount(() => {
    if (data.user && code.trim()) void lookup();
  });
</script>

<svelte:head>
  <title>{t('tv.activateTitle')} — {instanceName()}</title>
</svelte:head>

<div class="mx-auto mt-8 w-full max-w-md sm:mt-16">
  <div class="border-line bg-surface-2 rounded-2xl border p-6 sm:p-8">
    <div class="mb-5 flex flex-col items-center gap-3 text-center">
      <span
        class="bg-accent/15 text-accent-text flex h-14 w-14 items-center justify-center rounded-2xl"
      >
        <svg
          class="h-7 w-7"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <rect x="2.5" y="4" width="19" height="13" rx="2" />
          <path stroke-linecap="round" d="M8 21h8M12 17v4" />
        </svg>
      </span>
      <h1 class="text-2xl font-bold">{t('tv.activateTitle')}</h1>
    </div>

    {#if !data.user}
      <p class="mb-5 text-center text-sm text-zinc-400">{t('tv.activateSignIn')}</p>
      <a
        href={loginHref}
        class="bg-accent hover:bg-accent-hover block w-full rounded-lg py-2.5 text-center text-sm font-semibold text-white"
      >
        {t('auth.signIn')}
      </a>
    {:else if step === 'enter'}
      <form onsubmit={lookup} class="space-y-4">
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">{t('tv.activateCodeLabel')}</span>
          <!-- Ziffernblock am Handy: inputmode numeric (type=number zeigte
               Pfeile und schluckte den Bindestrich) -->
          <input
            type="text"
            inputmode="numeric"
            bind:value={code}
            oninput={onCodeInput}
            required
            maxlength="12"
            placeholder="1234-5678"
            autocomplete="one-time-code"
            spellcheck="false"
            class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-3 text-center font-mono text-2xl tracking-[0.2em] outline-none placeholder:text-zinc-600"
          />
          <span class="mt-1 block text-xs text-zinc-500">{t('tv.activateHint')}</span>
        </label>
        {#if error}
          <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
        {/if}
        <button
          type="submit"
          disabled={busy || digitCount !== 8}
          class="bg-accent hover:bg-accent-hover w-full rounded-lg py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? t('auth.pleaseWait') : t('tv.activateContinue')}
        </button>
      </form>
    {:else if step === 'confirm'}
      <p class="text-center font-mono text-2xl font-bold tracking-[0.2em]">{code}</p>
      <p class="mt-4 text-center text-base font-semibold">
        {kind === 'link'
          ? t('cast.activateQuestion', { device: deviceName })
          : t('tv.activateQuestion', { device: deviceName })}
      </p>
      <p class="mt-1 text-center text-sm text-zinc-400">
        {t('tv.activateAccount', { name: data.user.displayName })}
      </p>
      {#if kind === 'link'}
        <p class="mt-3 text-center text-sm text-zinc-300">{t('cast.activateHint')}</p>
      {/if}
      <p class="mt-4 rounded-lg bg-amber-500/10 px-4 py-3 text-xs text-amber-300">
        {kind === 'link' ? t('cast.activateWarning') : t('tv.activateWarning')}
      </p>
      {#if error}
        <p class="mt-4 rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
      {/if}
      <div class="mt-5 flex gap-2">
        <button
          type="button"
          onclick={() => decide(false)}
          disabled={busy}
          class="border-line hover:bg-surface-3 flex-1 rounded-lg border py-2.5 text-sm font-medium disabled:opacity-50"
        >
          {t('tv.activateDeny')}
        </button>
        <button
          type="button"
          onclick={() => decide(true)}
          disabled={busy}
          class="bg-accent hover:bg-accent-hover flex-1 rounded-lg py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {kind === 'link' ? t('cast.activateApprove') : t('tv.activateApprove')}
        </button>
      </div>
    {:else}
      <p class="text-center text-sm {step === 'done' ? 'text-emerald-400' : 'text-zinc-300'}">
        {#if kind === 'link'}
          {step === 'done'
            ? t('cast.activateDone', { device: deviceName })
            : t('cast.activateDenied')}
        {:else}
          {step === 'done' ? t('tv.activateDone') : t('tv.activateDenied')}
        {/if}
      </p>
      <button
        type="button"
        onclick={another}
        class="border-line hover:bg-surface-3 mt-5 w-full rounded-lg border py-2.5 text-sm font-medium"
      >
        {t('tv.activateAnother')}
      </button>
    {/if}
  </div>
</div>
