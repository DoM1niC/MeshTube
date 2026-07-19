<script lang="ts">
  // Bereichsauswahl auf einer Zeitleiste (Studio-Editor): zwei zieh­bare
  // Griffe für Start/Ende, Playhead-Anzeige, Klick springt mit dem Player.
  import { formatDuration } from '$lib/format';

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
    class="bg-surface-3 relative h-10 w-full cursor-pointer touch-none rounded-lg"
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
      aria-label="Startpunkt"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(start)}
      aria-valuetext={formatDuration(start)}
      tabindex="0"
      class="bg-accent absolute inset-y-0 w-2.5 -translate-x-1/2 cursor-ew-resize rounded-l-md"
      style="left: {pct(start)}%"
      onpointerdown={onPointerDown('start')}
      onkeydown={(e) => {
        if (e.key === 'ArrowLeft') clampRange('start', start - 1);
        if (e.key === 'ArrowRight') clampRange('start', start + 1);
      }}
    ></div>
    <div
      role="slider"
      aria-label="Endpunkt"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(end)}
      aria-valuetext={formatDuration(end)}
      tabindex="0"
      class="bg-accent absolute inset-y-0 w-2.5 -translate-x-1/2 cursor-ew-resize rounded-r-md"
      style="left: {pct(end)}%"
      onpointerdown={onPointerDown('end')}
      onkeydown={(e) => {
        if (e.key === 'ArrowLeft') clampRange('end', end - 1);
        if (e.key === 'ArrowRight') clampRange('end', end + 1);
      }}
    ></div>
  </div>

  <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
    <div class="flex items-center gap-2">
      <span class="tabular-nums">{formatDuration(start)}</span>
      <span class="text-zinc-500">→</span>
      <span class="tabular-nums">{formatDuration(end)}</span>
      <span class="text-zinc-500">({formatDuration(Math.max(0, end - start))})</span>
    </div>
    <div class="flex items-center gap-2">
      <button
        type="button"
        onclick={() => clampRange('start', currentTime)}
        class="border-line hover:bg-surface-3 rounded-full border px-3 py-1 text-xs font-medium"
      >
        Start = Playerposition
      </button>
      <button
        type="button"
        onclick={() => clampRange('end', currentTime)}
        class="border-line hover:bg-surface-3 rounded-full border px-3 py-1 text-xs font-medium"
      >
        Ende = Playerposition
      </button>
    </div>
  </div>
</div>
