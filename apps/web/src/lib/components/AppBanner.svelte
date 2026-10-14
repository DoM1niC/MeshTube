<script lang="ts">
  // Hinweis-Leiste im mobilen Web: bietet den Download der nativen App an
  // (aktuell nur Android). Nur mobil (sm:hidden), nur im Browser (nicht in der
  // App selbst) und einmal wegklickbar (localStorage). Erscheint oben im Inhalt.
  import { onMount } from 'svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { appDownload, type AppDownloadInfo } from '#lib/appDownload.ts';

  const DISMISS_KEY = 'mt_app_banner_dismissed';

  // Erst nach onMount setzen (navigator/localStorage sind clientseitig) — im
  // SSR bleibt die Leiste leer, kein Hydration-Sprung.
  let info = $state<AppDownloadInfo | null>(null);

  onMount(() => {
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(DISMISS_KEY) === '1';
    } catch {
      /* localStorage gesperrt */
    }
    if (!dismissed) info = appDownload();
  });

  function dismiss() {
    info = null;
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* localStorage gesperrt */
    }
  }
</script>

{#if info}
  <div
    class="border-line bg-surface-2 mb-4 flex items-center gap-3 rounded-2xl border p-3 sm:hidden"
    role="region"
    aria-label={t('appBanner.title')}
  >
    <span class="bg-accent flex h-10 w-10 shrink-0 items-center justify-center rounded-xl">
      <svg class="h-6 w-6 text-white" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M8 5.5v13l11-6.5z" />
      </svg>
    </span>
    <div class="min-w-0 flex-1">
      <p class="truncate text-sm font-semibold">{t('appBanner.title')}</p>
      <p class="truncate text-xs text-zinc-400">{t('appBanner.text')}</p>
    </div>
    <a
      href={info.url}
      rel="noopener"
      class="bg-accent hover:bg-accent-hover shrink-0 rounded-full px-4 py-1.5 text-sm font-medium text-white transition-colors"
    >
      {t('appBanner.install')}
    </a>
    <button
      onclick={dismiss}
      class="hover:bg-surface-3 shrink-0 rounded-full p-1.5 text-zinc-400"
      aria-label={t('appBanner.dismiss')}
    >
      <svg
        class="h-4 w-4"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
      </svg>
    </button>
  </div>
{/if}
