<script lang="ts">
  import {
    apiFetch,
    isApp,
    registerStoredPushEndpoint,
    resolveUrl,
    setSessionToken,
  } from '$lib/api';
  import { goto, invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { t, type MessageKey } from '$lib/i18n/index.svelte';
  import { instanceName } from '$lib/instance.svelte';
  import DeviceLogin from '$lib/components/DeviceLogin.svelte';
  import { nativeTryOpenExternal } from '$lib/native';
  import { tv } from '$lib/tv.svelte';
  import { toast } from '$lib/ui.svelte';

  let { data } = $props();

  const oidcErrors: Record<string, MessageKey> = {
    oidc_expired: 'auth.oidcExpired',
    oidc_failed: 'auth.oidcFailed',
    email_collision: 'auth.emailCollision',
    oidc_no_email: 'auth.oidcNoEmail',
    registration_closed: 'auth.registrationClosed',
    auth_method_disabled: 'auth.methodDisabled',
  };

  let mode = $state<'login' | 'register'>('login');
  let identifier = $state(''); // Login: E-Mail ODER Benutzername
  let email = $state('');
  let username = $state('');
  let password = $state('');
  let displayName = $state('');
  let error = $state<string | null>(null);
  let busy = $state(false);
  // „Mit Zahlencode anmelden" (Handy/Browser): klappt die Code-Anzeige auf
  let codeLogin = $state(false);

  const config = $derived(data.config);
  const registrationOpen = $derived(config?.registrationMode === 'open');
  const queryError = $derived(page.url.searchParams.get('error'));
  // Rücksprung nach dem Login (z. B. zur Fernseher-Bestätigung /tv?code=…).
  // Nur eigene relative Pfade — sonst wäre das ein offener Redirect (dieselbe
  // Regel prüft der Server für OIDC, safeNextPath in routes/oidc.ts).
  const next = $derived.by(() => {
    const raw = page.url.searchParams.get('next');
    return raw && raw.length <= 300 && /^\/(?![/\\])[^\s\\]*$/.test(raw) ? raw : null;
  });

  $effect(() => {
    // Bereits angemeldet → zur Startseite (bzw. zurück zum Ausgangspunkt)
    if (data.user) void goto(next ?? '/');
  });

  $effect(() => {
    // Registrierung geschlossen → nie im Registrieren-Modus hängen bleiben
    if (!registrationOpen && mode === 'register') mode = 'login';
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    error = null;
    busy = true;
    try {
      // App-Modus: Server liefert den Session-Token im Body (statt nur Cookie)
      const credentials =
        mode === 'login'
          ? { identifier, password }
          : { email, username, password, displayName };
      const res = await apiFetch(`/api/v1/auth/${mode === 'login' ? 'login' : 'register'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isApp() ? { ...credentials, returnToken: true } : credentials),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: { message?: string } };
        error = body.error?.message ?? t('auth.unknownError');
        return;
      }
      if (isApp()) {
        const body = (await res.json().catch(() => null)) as { sessionToken?: string } | null;
        if (body?.sessionToken) setSessionToken(body.sessionToken);
        registerStoredPushEndpoint();
      }
      await invalidateAll();
      await goto(next ?? '/');
    } catch {
      error = t('auth.serverUnreachable');
    } finally {
      busy = false;
    }
  }

  // OIDC im App-Modus: Login im System-Browser starten; der Token kommt danach
  // per Deep-Link über das CustomEvent 'meshtube:auth-token' zurück (initAppBridge).
  function onOidcClick(event: MouseEvent) {
    if (!isApp()) return;
    event.preventDefault();
    const url = resolveUrl('/api/v1/auth/oidc/login?app=1');
    // Fernseher: Oft ist gar kein Browser installiert — dann ehrlich sagen und
    // auf den Zahlencode verweisen, statt dass der Knopf still nichts tut
    if (tv.active) {
      void nativeTryOpenExternal(url).then((opened) => {
        if (!opened) toast(t('auth.noBrowser'), 'error');
      });
      return;
    }
    window.open(url, '_system');
  }
</script>

<svelte:head>
  <title>{t('auth.signIn')} — {instanceName()}</title>
</svelte:head>

{#snippet divider(label: string)}
  <div class="my-6 flex items-center gap-3 text-xs text-zinc-500">
    <span class="border-line flex-1 border-t"></span>
    {label}
    <span class="border-line flex-1 border-t"></span>
  </div>
{/snippet}

{#snippet ssoButton()}
  <a
    href="/api/v1/auth/oidc/login{next ? `?next=${encodeURIComponent(next)}` : ''}"
    onclick={onOidcClick}
    data-sveltekit-preload-data="off"
    data-sveltekit-reload
    class="border-line bg-surface-3 hover:bg-line flex w-full items-center justify-center gap-2 rounded-lg border py-2.5 text-sm font-semibold transition-colors"
  >
    <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path stroke-linecap="round" d="M12 3v3m0 12v3m9-9h-3M6 12H3" />
      <circle cx="12" cy="12" r="5" />
    </svg>
    {t('auth.signInWithSso')}
  </a>
{/snippet}

{#snippet localForm()}
  {#if registrationOpen}
    <div class="bg-surface-3 mb-6 flex rounded-full p-1 text-sm font-medium">
      <button
        class="flex-1 rounded-full py-1.5 transition-colors {mode === 'login'
          ? 'bg-accent text-white'
          : 'hover:bg-surface-2'}"
        onclick={() => (mode = 'login')}
      >
        {t('auth.signIn')}
      </button>
      <button
        class="flex-1 rounded-full py-1.5 transition-colors {mode === 'register'
          ? 'bg-accent text-white'
          : 'hover:bg-surface-2'}"
        onclick={() => (mode = 'register')}
      >
        {t('auth.register')}
      </button>
    </div>
  {/if}
  <form onsubmit={submit} class="space-y-4">
    {#if mode === 'register'}
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('auth.displayName')}</span>
        <input
          type="text"
          bind:value={displayName}
          required
          maxlength="64"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('auth.username')}</span>
        <input
          type="text"
          bind:value={username}
          required
          minlength="3"
          maxlength="30"
          pattern="[A-Za-z0-9_.\-]+"
          autocomplete="username"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
        <span class="mt-1 block text-xs text-zinc-500">
          {t('auth.usernameHint')}
        </span>
      </label>
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('auth.email')}</span>
        <input
          type="email"
          bind:value={email}
          required
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
    {:else}
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('auth.identifier')}</span>
        <input
          type="text"
          bind:value={identifier}
          required
          autocomplete="username"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
    {/if}
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">{t('auth.password')}</span>
      <input
        type="password"
        bind:value={password}
        required
        minlength={mode === 'register' ? 8 : 1}
        class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />
      {#if mode === 'register'}
        <span class="mt-1 block text-xs text-zinc-500">{t('auth.passwordHint')}</span>
      {/if}
    </label>

    {#if mode === 'login'}
      <a href="/passwort-vergessen" class="block text-right text-xs text-zinc-400 hover:underline">
        {t('auth.forgotPassword')}
      </a>
    {/if}

    {#if error}
      <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
    {/if}

    <button
      type="submit"
      disabled={busy}
      class="bg-accent hover:bg-accent-hover w-full rounded-lg py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
    >
      {busy ? t('auth.pleaseWait') : mode === 'login' ? t('auth.signIn') : t('auth.createAccount')}
    </button>
  </form>
{/snippet}

<div class="mx-auto mt-8 w-full {tv.active ? 'max-w-2xl sm:mt-4' : 'max-w-md sm:mt-16'}">
  <div class="border-line bg-surface-2 rounded-2xl border p-6 sm:p-8">
    <h1 class="mb-1 text-center text-2xl font-bold">{instanceName()}</h1>
    {#if config?.instanceDescription}
      <p class="mb-6 text-center text-sm text-zinc-400">{config.instanceDescription}</p>
    {:else}
      <p class="mb-6 text-center text-sm text-zinc-400">{t('auth.tagline')}</p>
    {/if}

    {#if queryError}
      <div class="mb-4 rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">
        {t(oidcErrors[queryError] ?? 'auth.loginFailed')}
      </div>
    {/if}

    {#if tv.active}
      <!-- Fernseher: Tippen mit der Fernbedienung ist mühsam und der OIDC-Login
           braucht einen Browser, den die meisten TV-Geräte nicht haben — deshalb
           zuerst der Zahlencode (Bestätigung am Handy unter „Gerät verbinden"),
           direkt darunter SSO, zuletzt Benutzername/Passwort. -->
      <DeviceLogin redirectTo={next ?? '/'} />
      {#if config?.auth.oidc}
        {@render divider(t('auth.or'))}
        {@render ssoButton()}
      {/if}
      {#if config?.auth.local}
        {@render divider(t('tv.signInPassword'))}
        {@render localForm()}
      {/if}
    {:else}
      {#if config?.auth.local}
        {@render localForm()}
      {/if}
      {#if config?.auth.local && config?.auth.oidc}
        {@render divider(t('auth.or'))}
      {/if}
      {#if config?.auth.oidc}
        {@render ssoButton()}
      {/if}
      <!-- Mit Zahlencode: dieses Gerät zeigt einen Code, ein schon angemeldetes
           bestätigt ihn — kein Passwort auf diesem Gerät (fremder Rechner, App
           ohne funktionierenden SSO-Rücksprung). -->
      {#if config && (config.auth.local || config.auth.oidc)}
        {#if codeLogin}
          <div class="mt-6">
            <DeviceLogin title={t('auth.signInWithCode')} redirectTo={next ?? '/'} />
          </div>
        {:else}
          <button
            type="button"
            onclick={() => (codeLogin = true)}
            class="hover:bg-surface-3 mt-5 flex w-full flex-col items-center gap-0.5 rounded-lg px-3 py-2 text-center transition-colors"
          >
            <span class="text-sm font-medium text-zinc-300">{t('auth.signInWithCode')}</span>
            <span class="text-xs text-zinc-500">{t('auth.signInWithCodeHint')}</span>
          </button>
        {/if}
      {/if}
    {/if}

    {#if config && !config.auth.local && !config.auth.oidc}
      <p class="text-center text-sm text-zinc-400">
        {t('auth.noAuthMethod')}
      </p>
    {/if}

    {#if !config}
      <p class="text-center text-sm text-zinc-400">{t('auth.serverUnreachable')}</p>
    {/if}
  </div>
</div>
