<script lang="ts">
  import { t } from '#lib/i18n/index.svelte.ts';

  let {
    title,
    message,
    next = null,
  }: {
    title: string;
    message: string;
    /** Nach der Anmeldung hierher zurück (eigener relativer Pfad) */
    next?: string | null;
  } = $props();
</script>

<div class="flex min-h-[50vh] flex-col items-center justify-center px-4 text-center">
  <div
    class="bg-surface-2 border-line mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border"
  >
    <svg
      class="h-7 w-7 text-zinc-400"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <circle cx="12" cy="8" r="4" />
      <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
    </svg>
  </div>
  <h1 class="mb-2 text-xl font-bold">{title}</h1>
  <p class="mb-6 max-w-sm text-sm text-zinc-400">{message}</p>
  <a
    href={next ? `/login?next=${encodeURIComponent(next)}` : '/login'}
    class="bg-accent hover:bg-accent-hover rounded-full px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] motion-reduce:transition-none"
  >
    {t('ui.signIn')}
  </a>
</div>
