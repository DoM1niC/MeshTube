<script lang="ts">
  import { page } from '$app/state';

  const is404 = $derived(page.status === 404);
  const title = $derived(
    is404 ? 'Hier ist nichts … außer Statik' : 'Ups, da ist etwas schiefgelaufen',
  );
  const subtitle = $derived(
    is404
      ? page.error?.message && page.error.message !== 'Not Found'
        ? page.error.message
        : 'Diese Seite wurde gelöscht, verschoben — oder gab es nie.'
      : (page.error?.message ?? 'Unbekannter Fehler. Versuch es gleich nochmal.'),
  );
</script>

<svelte:head>
  <title>{page.status} — MeshTube</title>
</svelte:head>

<div class="flex min-h-[70vh] flex-col items-center justify-center px-4 text-center">
  <!-- kaputter Player -->
  <div
    class="border-line bg-surface-2 relative mb-8 flex aspect-video w-72 items-center justify-center rounded-2xl border shadow-2xl sm:w-80"
  >
    <div class="absolute inset-0 overflow-hidden rounded-2xl opacity-20">
      <!-- „Rauschen" -->
      <div
        class="h-full w-full"
        style="background-image: repeating-linear-gradient(0deg, transparent 0 2px, rgba(255,255,255,0.12) 2px 3px), repeating-linear-gradient(90deg, transparent 0 3px, rgba(255,255,255,0.06) 3px 5px)"
      ></div>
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

  <p class="text-accent mb-1 font-mono text-sm font-semibold tracking-widest">
    FEHLER {page.status}
  </p>
  <h1 class="mb-2 text-2xl font-bold sm:text-3xl">{title}</h1>
  <p class="mb-8 max-w-md text-sm text-zinc-400">{subtitle}</p>

  <div class="flex flex-wrap items-center justify-center gap-3">
    <a
      href="/"
      class="bg-accent hover:bg-accent-hover rounded-full px-6 py-2.5 text-sm font-semibold text-white transition-colors"
    >
      Zur Startseite
    </a>
    <a
      href="/shorts"
      class="border-line hover:bg-surface-3 rounded-full border px-6 py-2.5 text-sm font-medium transition-colors"
    >
      Shorts ansehen
    </a>
  </div>
</div>
