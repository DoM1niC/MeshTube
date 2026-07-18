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

  let { data } = $props();

  const oidcErrors: Record<string, string> = {
    oidc_expired: 'Die SSO-Anmeldung ist abgelaufen — bitte erneut versuchen.',
    oidc_failed: 'Die SSO-Anmeldung ist fehlgeschlagen.',
    email_collision: 'Zu dieser E-Mail existiert bereits ein Konto mit anderem Anmeldeweg.',
    oidc_no_email: 'Der SSO-Provider hat keine E-Mail-Adresse geliefert.',
    registration_closed: 'Die Registrierung ist geschlossen.',
    auth_method_disabled: 'Dieser Anmeldeweg ist deaktiviert.',
  };

  let mode = $state<'login' | 'register'>('login');
  let identifier = $state(''); // Login: E-Mail ODER Benutzername
  let email = $state('');
  let username = $state('');
  let password = $state('');
  let displayName = $state('');
  let error = $state<string | null>(null);
  let busy = $state(false);

  const config = $derived(data.config);
  const registrationOpen = $derived(config?.registrationMode === 'open');
  const queryError = $derived(page.url.searchParams.get('error'));

  $effect(() => {
    // Bereits angemeldet → zur Startseite
    if (data.user) void goto('/');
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
        error = body.error?.message ?? 'Unbekannter Fehler';
        return;
      }
      if (isApp()) {
        const body = (await res.json().catch(() => null)) as { sessionToken?: string } | null;
        if (body?.sessionToken) setSessionToken(body.sessionToken);
        registerStoredPushEndpoint();
      }
      await invalidateAll();
      await goto('/');
    } catch {
      error = 'Server nicht erreichbar.';
    } finally {
      busy = false;
    }
  }

  // OIDC im App-Modus: Login im System-Browser starten; der Token kommt danach
  // per Deep-Link über das CustomEvent 'meshtube:auth-token' zurück (initAppBridge).
  function onOidcClick(event: MouseEvent) {
    if (!isApp()) return;
    event.preventDefault();
    window.open(resolveUrl('/api/v1/auth/oidc/login?app=1'), '_system');
  }
</script>

<svelte:head>
  <title>Anmelden — {config?.instanceName ?? 'MeshTube'}</title>
</svelte:head>

<div class="mx-auto mt-8 w-full max-w-md sm:mt-16">
  <div class="border-line bg-surface-2 rounded-2xl border p-6 sm:p-8">
    <h1 class="mb-1 text-center text-2xl font-bold">{config?.instanceName ?? 'MeshTube'}</h1>
    {#if config?.instanceDescription}
      <p class="mb-6 text-center text-sm text-zinc-400">{config.instanceDescription}</p>
    {:else}
      <p class="mb-6 text-center text-sm text-zinc-400">Melde dich an, um loszulegen.</p>
    {/if}

    {#if queryError}
      <div class="mb-4 rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">
        {oidcErrors[queryError] ?? 'Anmeldung fehlgeschlagen.'}
      </div>
    {/if}

    {#if config?.auth.local}
      {#if registrationOpen}
        <div class="bg-surface-3 mb-6 flex rounded-full p-1 text-sm font-medium">
          <button
            class="flex-1 rounded-full py-1.5 transition-colors {mode === 'login'
              ? 'bg-accent text-white'
              : 'hover:bg-surface-2'}"
            onclick={() => (mode = 'login')}
          >
            Anmelden
          </button>
          <button
            class="flex-1 rounded-full py-1.5 transition-colors {mode === 'register'
              ? 'bg-accent text-white'
              : 'hover:bg-surface-2'}"
            onclick={() => (mode = 'register')}
          >
            Registrieren
          </button>
        </div>
      {/if}

      <form onsubmit={submit} class="space-y-4">
        {#if mode === 'register'}
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Anzeigename</span>
            <input
              type="text"
              bind:value={displayName}
              required
              maxlength="64"
              class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Benutzername</span>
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
              3–30 Zeichen: Buchstaben, Zahlen sowie . _ - (zum Anmelden nutzbar)
            </span>
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">E-Mail</span>
            <input
              type="email"
              bind:value={email}
              required
              class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
            />
          </label>
        {:else}
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">E-Mail oder Benutzername</span>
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
          <span class="mb-1 block text-sm text-zinc-400">Passwort</span>
          <input
            type="password"
            bind:value={password}
            required
            minlength={mode === 'register' ? 8 : 1}
            class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
          />
          {#if mode === 'register'}
            <span class="mt-1 block text-xs text-zinc-500">Mindestens 8 Zeichen</span>
          {/if}
        </label>

        {#if error}
          <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
        {/if}

        <button
          type="submit"
          disabled={busy}
          class="bg-accent hover:bg-accent-hover w-full rounded-lg py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
        >
          {busy ? 'Bitte warten …' : mode === 'login' ? 'Anmelden' : 'Konto erstellen'}
        </button>
      </form>
    {/if}

    {#if config?.auth.local && config?.auth.oidc}
      <div class="my-6 flex items-center gap-3 text-xs text-zinc-500">
        <span class="border-line flex-1 border-t"></span>
        oder
        <span class="border-line flex-1 border-t"></span>
      </div>
    {/if}

    {#if config?.auth.oidc}
      <a
        href="/api/v1/auth/oidc/login"
        onclick={onOidcClick}
        data-sveltekit-preload-data="off"
        data-sveltekit-reload
        class="border-line bg-surface-3 hover:bg-line flex w-full items-center justify-center gap-2 rounded-lg border py-2.5 text-sm font-semibold transition-colors"
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M12 3v3m0 12v3m9-9h-3M6 12H3" />
          <circle cx="12" cy="12" r="5" />
        </svg>
        Mit SSO anmelden
      </a>
    {/if}

    {#if config && !config.auth.local && !config.auth.oidc}
      <p class="text-center text-sm text-zinc-400">
        Derzeit ist kein Anmeldeweg aktiviert. Bitte wende dich an die Administration.
      </p>
    {/if}

    {#if !config}
      <p class="text-center text-sm text-zinc-400">Server nicht erreichbar.</p>
    {/if}
  </div>
</div>
