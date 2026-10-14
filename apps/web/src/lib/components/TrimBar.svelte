<script lang="ts">
  // Bereichsauswahl auf einer Zeitleiste (Studio-Editor): zwei zieh­bare
  // Griffe für Start/Ende, Playhead-Anzeige, Klick springt mit dem Player.
  import { formatDuration } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';

  let {
    duration,
    start = $bindable(0),
    end = $bindable(0),
    currentTime = 0,
    /** maximale Bereichslänge in Sekunden (z. B. Short-Grenze) */
    maxRange = null,
    onSeek,
  }: {
    duration: number;
    start?: number;
    end?: number;
    currentTime?: number;
    maxRange?: number | null;
    onSeek?: (seconds: number) => void;
  } = $props();

  let barEl: HTMLDivElement | undefined = $state();
  let dragging = $state<'start' | 'end' | null>(null);

  const pct = (t: number) => (duration > 0 ? (t / duration) * 100 : 0);

  function clampRange(which: 'start' | 'end', value: number) {
    const v = Math.max(0, Math.min(duration, value));
    if (which === 'start') {
      start = Math.min(v, end - 0.5);
      if (maxRange && end - start > maxRange) end = Math.min(duration, start + maxRange);
    } else {
      end = Math.max(v, start + 0.5);
      if (maxRange && end - start > maxRange) start = Math.max(0, end - maxRange);
    }
  }

  function timeFromEvent(event: PointerEvent): number {
    if (!barEl || duration <= 0) return 0;
    const rect = barEl.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    return fraction * duration;
  }

  function onPointerDown(which: 'start' | 'end') {
    return (event: PointerEvent) => {
      event.preventDefault();
      dragging = which;
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    };
  }
  function onPointerMove(event: PointerEvent) {
    if (!dragging) return;
    clampRange(dragging, timeFromEvent(event));
  }
  function onPointerUp() {
    // Beim Loslassen eines Griffs zur neuen Position springen — so ist der
    // exakte Schnittpunkt sofort im Player zu sehen
    if (dragging) onSeek?.(dragging === 'start' ? start : end);
    dragging = null;
  }
  function onBarClick(event: PointerEvent) {
    if (dragging) return;
    onSeek?.(timeFromEvent(event));
  }
</script>

<div class="select-none">
  <div
    bind:this={barEl}
    role="presentation"
    class="bg-surface-3 relative h-12 w-full cursor-pointer touch-none rounded-lg sm:h-10"
    onpointerdown={onBarClick}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
  >
    <!-- ausgewählter Bereich -->
    <div
      class="bg-accent/25 border-accent absolute inset-y-0 border-y-2"
      style="left: {pct(start)}%; width: {Math.max(0, pct(end) - pct(start))}%"
    ></div>
    <!-- Playhead -->
    {#if currentTime > 0}
      <div
        class="pointer-events-none absolute inset-y-0 w-0.5 bg-white/80"
        style="left: {pct(Math.min(currentTime, duration))}%"
      ></div>
    {/if}
    <!-- Griffe -->
    <div
      role="slider"
      aria-label={t('studio.trimStartPoint')}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(start)}
      aria-valuetext={formatDuration(start)}
      tabindex="0"
      class="absolute inset-y-0 flex w-8 -translate-x-1/2 cursor-ew-resize items-stretch justify-center sm:w-6"
      style="left: {pct(start)}%"
      onpointerdown={onPointerDown('start')}
      onkeydown={(e) => {
        if (e.key === 'ArrowLeft') clampRange('start', start - 1);
        if (e.key === 'ArrowRight') clampRange('start', start + 1);
      }}
    >
      <span class="bg-accent pointer-events-none w-2.5 rounded-l-md"></span>
    </div>
    <div
      role="slider"
      aria-label={t('studio.trimEndPoint')}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(end)}
      aria-valuetext={formatDuration(end)}
      tabindex="0"
      class="absolute inset-y-0 flex w-8 -translate-x-1/2 cursor-ew-resize items-stretch justify-center sm:w-6"
      style="left: {pct(end)}%"
      onpointerdown={onPointerDown('end')}
      onkeydown={(e) => {
        if (e.key === 'ArrowLeft') clampRange('end', end - 1);
        if (e.key === 'ArrowRight') clampRange('end', end + 1);
      }}
    >
      <span class="bg-accent pointer-events-none w-2.5 rounded-r-md"></span>
    </div>
  </div>

  <div
    class="mt-2 flex flex-col gap-2 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
  >
    <div class="flex items-center gap-2">
      <span class="tabular-nums">{formatDuration(start)}</span>
      <span class="text-zinc-500">→</span>
      <span class="tabular-nums">{formatDuration(end)}</span>
      <span class="text-zinc-500">({formatDuration(Math.max(0, end - start))})</span>
    </div>
    <div class="grid grid-cols-2 gap-2 sm:flex sm:items-center">
      <button
        type="button"
        onclick={() => {
          clampRange('start', currentTime);
        }}
        class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-xs font-medium sm:py-1"
      >
        {t('studio.trimSetStart')}
      </button>
      <button
        type="button"
        onclick={() => {
          clampRange('end', currentTime);
        }}
        class="border-line hover:bg-surface-3 rounded-full border px-3 py-1.5 text-xs font-medium sm:py-1"
      >
        {t('studio.trimSetEnd')}
      </button>
    </div>
  </div>
</div>
