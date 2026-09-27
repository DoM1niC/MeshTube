<script lang="ts">
  // „Mit dem Smartphone anmelden" (Fernseher) bzw. „Mit Zahlencode anmelden"
  // (Handy/Browser): zeigt Zahlencode + QR-Code und fragt im vom Server
  // vorgegebenen Takt nach, bis ein angemeldetes Gerät unter /tv („Gerät
  // verbinden") bestätigt hat. Ablauf/Sicherheit: services/deviceLogins.ts.
  import { onDestroy, onMount } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { apiFetch, isApp, registerStoredPushEndpoint, setSessionToken } from '$lib/api';
  import QrCode from '$lib/components/QrCode.svelte';
  import { t } from '$lib/i18n/index.svelte';

  let { title, redirectTo = '/' }: { title?: string; redirectTo?: string } = $props();

  interface DeviceLoginStart {
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
    verificationUrlComplete: string;
    expiresIn: number;
    interval: number;
  }

  let login = $state<DeviceLoginStart | null>(null);
  let phase = $state<'loading' | 'waiting' | 'expired' | 'denied' | 'error'>('loading');
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let expiresAt = 0;
  let destroyed = false;

  // Fürs Abtippen am Handy: ohne https://
  const shortUrl = $derived(login?.verificationUrl.replace(/^https?:\/\//, '') ?? '');

  /** Gerätename für die Rückfrage am Handy — das Modell aus dem User-Agent. */
  function deviceName(): string | undefined {
    const model = /Android [\d.]+; ([^;)]+?)(?: Build\/|\))/.exec(navigator.userAgent)?.[1]?.trim();
    return model && model.length <= 60 ? model : undefined;
  }

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  async function start() {
    stopPolling();
    phase = 'loading';
    login = null;
    try {
      const res = await apiFetch('/api/v1/auth/device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceName: deviceName() }),
      });
      if (!res.ok) throw new Error(String(res.status));
      login = (await res.json()) as DeviceLoginStart;
      expiresAt = Date.now() + login.expiresIn * 1000;
      phase = 'waiting';
      schedulePoll();
    } catch {
      phase = 'error';
    }
  }

  function schedulePoll() {
    if (destroyed || !login) return;
    pollTimer = setTimeout(() => void poll(), Math.max(2, login.interval) * 1000);
  }

  async function poll() {
    const current = login;
    if (!current || destroyed) return;
    if (Date.now() > expiresAt) {
      phase = 'expired';
      return;
    }
    let res: Response;
    try {
      res = await apiFetch('/api/v1/auth/device/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceCode: current.deviceCode }),
      });
    } catch {
      schedulePoll(); // Netz kurz weg — weiter warten
      return;
    }
    if (destroyed || login !== current) return;
    if (res.status === 202) {
      schedulePoll();
      return;
    }
    if (res.status === 403) {
      phase = 'denied';
      return;
    }
    if (!res.ok) {
      phase = 'expired';
      return;
    }
    // Bestätigt: Browser hat das Cookie schon, die App braucht den Bearer-Token
    const body = (await res.json().catch(() => null)) as { sessionToken?: string } | null;
    if (isApp() && body?.sessionToken) {
      setSessionToken(body.sessionToken);
      registerStoredPushEndpoint();
    }
    await invalidateAll();
    await goto(redirectTo);
  }

  onMount(() => {
    void start();
  });

  onDestroy(() => {
    destroyed = true;
    stopPolling();
  });
</script>

<section class="border-line bg-surface-3/40 rounded-2xl border p-5">
  <h2 class="mb-4 text-lg font-bold">{title ?? t('tv.signInTitle')}</h2>
  {#if phase === 'waiting' && login}
    <div class="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
      <QrCode
        value={login.verificationUrlComplete}
        label={t('tv.signInScan')}
        class="h-40 w-40 shrink-0 rounded-lg"
      />
      <div class="min-w-0 text-center sm:text-left">
        <p class="text-sm text-zinc-400">{t('tv.signInOpen')}</p>
        <p class="text-accent-text text-xl font-bold break-all">{shortUrl}</p>
        <p class="mt-2 text-sm text-zinc-400">{t('tv.signInEnterCode')}</p>
        <p class="font-mono text-3xl font-bold tracking-[0.2em]">{login.userCode}</p>
        <p class="mt-3 text-xs text-zinc-500">{t('tv.signInScan')}</p>
        <p class="mt-1 text-xs text-zinc-500">{t('tv.signInAppHint')}</p>
        <p
          class="mt-3 flex items-center justify-center gap-2 text-sm text-zinc-400 sm:justify-start"
        >
          <span
            class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-zinc-500 border-t-transparent"
          ></span>
          {t('tv.signInWaiting')}
        </p>
      </div>
    </div>
  {:else if phase === 'loading'}
    <p class="py-8 text-center text-sm text-zinc-400">{t('common.loading')}</p>
  {:else}
    <div class="flex flex-col items-center gap-3 py-4 text-center">
      <p class="text-sm text-zinc-300">
        {phase === 'denied'
          ? t('tv.signInDenied')
          : phase === 'expired'
            ? t('tv.signInExpired')
            : t('tv.signInFailed')}
      </p>
      <button
        type="button"
        onclick={() => void start()}
        data-tv-autofocus
        class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white"
      >
        {t('tv.signInNewCode')}
      </button>
    </div>
  {/if}
</section>
