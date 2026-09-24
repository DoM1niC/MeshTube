<script lang="ts">
  // Platzhalter für ein Video, das (noch) nicht abspielbar ist — Watch-Seite und
  // Shorts-Feed. Wartet es auf einen Runner oder wird es gerade verarbeitet,
  // zeigt er den Fortschritt live und meldet über `onUpdate`, sobald der Server
  // etwas anderes über das Video sagt (fertig, fehlgeschlagen, im Studio
  // bearbeitet, Import-Metadaten da). Vorher blieb der Platzhalter stehen, bis
  // man weg- und wieder hinnavigierte.
  //
  // Nicht-fertige Videos sieht ohnehin nur Inhaber/Moderation; der Server hängt
  // ihnen den Runner-Fortschritt direkt an GET /videos/:id (processingProgress).
  import { apiFetch } from '$lib/api';
  import { t } from '$lib/i18n/index.svelte';
  import type { PublicVideo } from '@meshtube/shared';

  let {
    video,
    onUpdate,
  }: {
    video: PublicVideo;
    /** Neuer Stand vom Server; null = Video gibt es nicht mehr (404). */
    onUpdate: (fresh: PublicVideo | null) => unknown;
  } = $props();

  const POLL_MS = 3000;
  // Ändern sich ständig bzw. hat die Seite eigene Wege dafür — kein Grund, alles
  // neu zu laden. Schlüssel, die nur der Client kennt (feedKey im Shorts-Feed),
  // fallen von selbst heraus: Verglichen wird entlang der SERVER-Antwort.
  const VOLATILE = ['processingProgress', 'views', 'likes', 'dislikes', 'commentsCount'];

  const polling = $derived(video.status === 'queued' || video.status === 'processing');
  let progress = $derived(video.processingProgress ?? 0);

  $effect(() => {
    if (!polling) return;
    const id = video.id;
    const shown = Object.fromEntries(
      Object.entries(video).map(([key, value]) => [key, JSON.stringify(value)]),
    );
    let cancelled = false;
    let busy = false;
    const tick = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const res = await apiFetch(`/api/v1/videos/${id}`);
        if (cancelled) return;
        if (res.status === 404) {
          await onUpdate(null);
          return;
        }
        if (!res.ok) return;
        const fresh = (await res.json()) as PublicVideo;
        if (cancelled) return;
        progress = fresh.processingProgress ?? 0;
        const changed = Object.entries(fresh).some(
          ([key, value]) => !VOLATILE.includes(key) && shown[key] !== JSON.stringify(value),
        );
        // Die Seite übernimmt den neuen Stand; damit wechselt `video` und dieser
        // Effekt startet mit neuer Vergleichsbasis. Klappt das Neuladen nicht,
        // meldet der nächste Takt dieselbe Änderung einfach noch einmal.
        if (changed) await onUpdate(fresh);
      } catch {
        /* kurz nicht erreichbar — nächster Takt */
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void tick(), POLL_MS);
    // Zurück im Tab: sofort nachsehen statt auf den (im Hintergrund gedrosselten)
    // Takt zu warten.
    const onVisibility = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });
</script>

{#if video.status === 'uploading'}
  <!-- Nie fertig hochgeladen — es wird nichts verarbeitet; der Server räumt
       solche Entwürfe automatisch weg. -->
  <div>
    <p class="mb-1 font-medium">{t('watch.uploadIncomplete')}</p>
    <p class="text-sm text-zinc-500">{t('watch.uploadIncompleteHint')}</p>
  </div>
{:else if video.status === 'failed'}
  <div>
    <p class="mb-1 font-medium">{t('watch.failed')}</p>
    <p class="text-sm text-zinc-500">{t('watch.status', { status: video.status })}</p>
  </div>
{:else if polling}
  <div class="w-full max-w-xs">
    <p class="flex items-center justify-center gap-2 font-medium">
      <svg
        class="text-accent h-4 w-4 shrink-0 animate-spin"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        aria-hidden="true"
      >
        <path stroke-linecap="round" d="M12 3a9 9 0 1 1-6.36 2.64" />
      </svg>
      {video.status === 'queued' ? t('watch.queued') : t('watch.processing')}
    </p>
    {#if video.status === 'processing'}
      <div class="mt-3 flex items-center gap-3">
        <div
          class="bg-line h-1.5 flex-1 overflow-hidden rounded-full"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          aria-label={t('watch.processing')}
        >
          <div
            class="bg-accent h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none"
            style="width: {Math.max(2, progress)}%"
          ></div>
        </div>
        <span class="w-10 shrink-0 text-right text-sm text-zinc-400 tabular-nums">
          {progress} %
        </span>
      </div>
    {/if}
    <p class="mt-3 text-sm text-zinc-500">{t('watch.processingAutoRefresh')}</p>
  </div>
{:else}
  <div>
    <p class="mb-1 font-medium">{t('watch.processing')}</p>
    <p class="text-sm text-zinc-500">{t('watch.status', { status: video.status })}</p>
  </div>
{/if}
