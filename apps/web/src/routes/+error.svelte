<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { page } from '$app/state';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';

  // Gesperrter Inhalt (privat/eingeschränkt) statt „gibt es nicht": eigene
  // Darstellung, damit ein geteilter Link nicht wie ein kaputter Link wirkt.
  const noAccess = $derived(page.error?.code === 'no-access');
  const is404 = $derived(page.status === 404);
  const title = $derived(
    noAccess
      ? t('error.noAccessTitle')
      : is404
        ? t('error.notFoundTitle')
        : t('error.genericTitle'),
  );
  const subtitle = $derived(
    noAccess
      ? (page.error?.message ?? t('error.noAccessSubtitle'))
      : is404
        ? page.error?.message && page.error.message !== 'Not Found'
          ? page.error.message
          : t('error.notFoundSubtitle')
        : (page.error?.message ?? t('error.genericSubtitle')),
  );
  // Gast + gesperrter Inhalt: häufigste Ursache ist schlicht „nicht angemeldet"
  const guest = $derived(noAccess && !page.data?.user);
</script>

<svelte:head>
  <title>{page.status} — {instanceName()}</title>
</svelte:head>

<div class="flex min-h-[70vh] flex-col items-center justify-center px-4 text-center">
  {#if noAccess}
    <!-- verschlossener Player -->
    <div
      class="border-line bg-surface-2 relative mb-8 flex aspect-video w-72 items-center justify-center rounded-2xl border shadow-2xl sm:w-80"
    >
      <div
        class="border-line bg-surface flex h-20 w-20 items-center justify-center rounded-full border"
      >
        <svg
          class="h-9 w-9 text-zinc-400"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
        >
          <rect x="4" y="10.5" width="16" height="10" rx="2.5" />
          <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
          <circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      </div>
    </div>
  {:else}
    <!-- kaputter Player -->
    <div
      class="border-line bg-surface-2 relative mb-8 flex aspect-video w-72 items-center justify-center rounded-2xl border shadow-2xl sm:w-80"
    >
      <div class="absolute inset-0 overflow-hidden rounded-2xl opacity-20">
        <!-- „Rauschen" -->
        <div class="noise-overlay h-full w-full"></div>
      </div>
      <div
        class="bg-accent flex h-16 w-16 rotate-12 items-center justify-center rounded-full shadow-lg"
      >
        <svg class="ml-1 h-8 w-8 text-white" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </div>
      <span
        class="bg-surface absolute right-3 bottom-2.5 rounded px-1.5 py-0.5 font-mono text-xs text-zinc-400"
      >
        {is404 ? '0:00 / 4:04' : `0:00 / 5:0${String(page.status).slice(-1)}`}
      </span>
      <!-- traurige Antenne -->
      <svg
        class="absolute -top-9 left-1/2 h-10 w-16 -translate-x-1/2 text-zinc-600"
        viewBox="0 0 64 40"
        fill="none"
        stroke="currentColor"
        stroke-width="3"
        stroke-linecap="round"
      >
        <path d="M32 38 14 6m18 32L50 10" />
        <circle cx="14" cy="6" r="3" fill="currentColor" />
        <circle cx="50" cy="10" r="3" fill="currentColor" />
      </svg>
    </div>
  {/if}

  {#if !noAccess}
    <p class="text-accent-text mb-1 font-mono text-sm font-semibold tracking-widest">
      {t('error.code', { status: page.status })}
    </p>
  {/if}
  <h1 class="mb-2 text-2xl font-bold sm:text-3xl">{title}</h1>
  <p class="mb-8 max-w-md text-sm text-zinc-400">{subtitle}</p>

  {#if guest}
    <p class="-mt-6 mb-8 max-w-md text-sm text-zinc-500">{t('error.noAccessGuestHint')}</p>
  {/if}

  <div class="flex flex-wrap items-center justify-center gap-3">
    {#if guest}
      <a
        href={loginHref()}
        class="bg-accent hover:bg-accent-hover rounded-full px-6 py-2.5 text-sm font-semibold text-white transition-colors"
      >
        {t('auth.signIn')}
      </a>
    {/if}
    <a
      href="/"
      class="rounded-full px-6 py-2.5 text-sm font-semibold transition-colors {guest
        ? 'border-line hover:bg-surface-3 border font-medium'
        : 'bg-accent hover:bg-accent-hover text-white'}"
    >
      {t('error.goHome')}
    </a>
    <a
      href="/shorts"
      {...swipeFeedLink('/shorts')}
      class="border-line hover:bg-surface-3 rounded-full border px-6 py-2.5 text-sm font-medium transition-colors"
    >
      {t('error.watchShorts')}
    </a>
  </div>
</div>
