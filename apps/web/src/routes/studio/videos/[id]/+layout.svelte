<script lang="ts">
  // Studio-Videobereich (YT-Studio-Stil): Kopf + Tabs, die Unterseiten
  // (Details / Editor / Short erstellen) teilen sich den Video-Load.
  import { page } from '$app/state';
  import { refreshAll } from '$app/navigation';
  import { apiFetch } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { t } from '#lib/i18n/index.svelte.ts';

  let { data, children } = $props();

  // Läuft eine Verarbeitung (Upload-Transcode oder Schnitt), pollt das Layout
  // den Runner-Fortschritt und lädt die Seite automatisch neu, sobald das
  // Video fertig ist — kein F5 nötig.
  let processingProgress = $state(0);
  const processing = $derived(data.video.status === 'queued' || data.video.status === 'processing');
  $effect(() => {
    if (!processing) return;
    const id = data.video.id;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await apiFetch(`/api/v1/videos/${id}/transcode-progress`);
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as { status: string; progress: number };
        processingProgress = body.progress;
        if (body.status !== 'queued' && body.status !== 'processing') {
          await refreshAll();
        }
      } catch {
        /* nächster Tick versucht es erneut */
      }
    };
    void tick();
    const stop = pollWhileVisible(tick, 2500);
    return () => {
      cancelled = true;
      stop();
    };
  });

  const tabs = $derived([
    { href: `/studio/videos/${data.video.id}`, label: t('studio.tabDetails') },
    { href: `/studio/videos/${data.video.id}/editor`, label: t('studio.tabEditor') },
    ...(data.video.isShort
      ? []
      : [{ href: `/studio/videos/${data.video.id}/short`, label: t('studio.tabShort') }]),
  ]);
  const isActive = (href: string) => page.url.pathname === href;
</script>

<div class="mx-auto max-w-6xl">
  <a href="/studio" class="mb-3 inline-block text-sm text-zinc-400 hover:underline">← Studio</a>
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div class="min-w-0">
      <h1 class="text-2xl font-bold">{t('studio.videoDetails')}</h1>
      <p class="mt-0.5 truncate text-sm text-zinc-500">{data.video.title}</p>
    </div>
    <nav class="border-line flex w-full overflow-hidden rounded-lg border text-sm sm:w-auto">
      {#each tabs as tab (tab.href)}
        <a
          href={tab.href}
          class="border-line flex-1 px-2 py-2.5 text-center font-medium transition-colors not-first:border-l sm:flex-none sm:px-4 sm:py-2 {isActive(
            tab.href,
          )
            ? 'bg-accent text-white'
            : 'hover:bg-surface-2'}"
        >
          {tab.label}
        </a>
      {/each}
    </nav>
  </div>

  {#if processing}
    <div class="border-line bg-surface-2 mt-4 rounded-xl border p-3">
      <div class="flex items-center justify-between text-sm">
        <span class="flex items-center gap-2 font-medium">
          <svg
            class="text-accent-text h-4 w-4 animate-spin"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
          >
            <path stroke-linecap="round" d="M12 3a9 9 0 1 1-6.36 2.64" />
          </svg>
          {data.video.status === 'queued'
            ? t('studio.waitingForRunner')
            : t('studio.runnerProcessing')}
        </span>
        <span class="text-zinc-400 tabular-nums">{processingProgress} %</span>
      </div>
      <div class="bg-surface-3 mt-2 h-1.5 overflow-hidden rounded-full">
        <div
          class="bg-accent h-full rounded-full transition-[width] duration-500"
          style="width: {Math.max(2, processingProgress)}%"
        ></div>
      </div>
    </div>
  {/if}

  <div class="mt-6">
    {@render children()}
  </div>
</div>
