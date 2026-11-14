<script lang="ts">
  // Zwei Kurven mit EIGENEN Skalen in einem Diagramm: Bitrate (kbit/s) und
  // Paketverlust (%). Sie gehören zusammengelesen — steigt der Verlust genau
  // dann, wenn die Bitrate springt, ist die Leitung das Problem; bleibt die
  // Bitrate glatt und der Verlust ist trotzdem da, liegt es nicht am Durchsatz.
  //
  // Eigene Komponente statt AnalyticsChart, weil dort eine Serie mit einer
  // Skala reicht. Bauart und Farbquellen sind bewusst dieselben (SVG von Hand,
  // Farben aus den Tokens — nie hartkodiert, sonst bricht der Light-Mode).
  import { t } from '#lib/i18n/index.svelte.ts';
  import { formatClockTime } from '#lib/format.ts';
  import type { LiveIngestSample } from '@meshtube/shared';

  let {
    samples,
    height = 150,
    lossWarnPercent = 0.1,
  }: {
    samples: LiveIngestSample[];
    height?: number;
    /** ab hier wird die Verlustkurve als Störung markiert */
    lossWarnPercent?: number;
  } = $props();

  let containerW = $state(640);
  const W = $derived(Math.max(240, containerW));
  const padX = 8;
  const padTop = 10;
  const padBottom = 18;
  const innerH = $derived(height - padTop - padBottom);

  // Getrennte Maxima: Der Verlust liegt im Promillebereich der Bitrate — auf
  // einer gemeinsamen Skala wäre er eine Linie auf der Nulllinie.
  const maxKbps = $derived(Math.max(1, ...samples.map((s) => s.kbps)));
  // Mindestens bis zur Warnschwelle skalieren, damit ein gesunder Stream nicht
  // aussieht, als schwanke er wild (0,001 % würde sonst den Graphen füllen).
  const maxLoss = $derived(Math.max(lossWarnPercent * 2, ...samples.map((s) => s.lossPercent)));

  function x(i: number): number {
    if (samples.length <= 1) return padX;
    return padX + (i / (samples.length - 1)) * (W - 2 * padX);
  }
  function y(value: number, max: number): number {
    return padTop + innerH - (Math.min(value, max) / max) * innerH;
  }

  function pathFor(pick: (s: LiveIngestSample) => number, max: number): string {
    return samples
      .map((s, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(pick(s), max).toFixed(1)}`)
      .join(' ');
  }

  const kbpsPath = $derived(pathFor((s) => s.kbps, maxKbps));
  const lossPath = $derived(pathFor((s) => s.lossPercent, maxLoss));
  const lossArea = $derived(
    samples.length > 0
      ? `M${x(0).toFixed(1)},${padTop + innerH} ${samples
          .map((s, i) => `L${x(i).toFixed(1)},${y(s.lossPercent, maxLoss).toFixed(1)}`)
          .join(' ')} L${x(samples.length - 1).toFixed(1)},${padTop + innerH} Z`
      : '',
  );
  const warnY = $derived(y(lossWarnPercent, maxLoss));

  // Uhrzeit in der Sprache der Oberfläche, nicht der des Browsers
  const clock = formatClockTime;
</script>

<div bind:clientWidth={containerW} class="w-full">
  {#if samples.length < 2}
    <p class="text-xs text-zinc-500">{t('live.healthCollecting')}</p>
  {:else}
    <svg
      viewBox="0 0 {W} {height}"
      width="100%"
      style="height: {height}px; display: block"
      role="img"
      aria-label={t('live.healthChartAria')}
    >
      {#each [0, 0.5, 1] as tick (tick)}
        <line
          x1={padX}
          x2={W - padX}
          y1={padTop + innerH * tick}
          y2={padTop + innerH * tick}
          stroke="var(--color-line)"
          stroke-width="1"
          opacity="0.5"
        />
      {/each}

      <!-- Warnschwelle für den Verlust: macht aus einer Zahl eine Aussage -->
      <line
        x1={padX}
        x2={W - padX}
        y1={warnY}
        y2={warnY}
        stroke="rgb(248 113 113)"
        stroke-width="1"
        stroke-dasharray="4 4"
        opacity="0.6"
      />

      {#if lossArea}
        <path d={lossArea} fill="rgb(248 113 113)" opacity="0.15" />
        <path
          d={lossPath}
          fill="none"
          stroke="rgb(248 113 113)"
          stroke-width="2"
          stroke-linejoin="round"
          stroke-linecap="round"
        />
      {/if}

      <path
        d={kbpsPath}
        fill="none"
        stroke="var(--color-accent)"
        stroke-width="2"
        stroke-linejoin="round"
        stroke-linecap="round"
      />

      <text x={padX} y={height - 4} font-size="10" fill="currentColor" opacity="0.6">
        {clock(samples[0].at)}
      </text>
      <text
        x={W - padX}
        y={height - 4}
        font-size="10"
        text-anchor="end"
        fill="currentColor"
        opacity="0.6"
      >
        {clock(samples[samples.length - 1].at)}
      </text>
    </svg>

    <div class="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400">
      <span class="flex items-center gap-1.5">
        <span class="bg-accent inline-block h-0.5 w-4 rounded"></span>
        {t('live.healthBitrate')} · {t('live.healthPeak', { value: String(maxKbps) })}
      </span>
      <span class="flex items-center gap-1.5">
        <span class="inline-block h-0.5 w-4 rounded bg-red-400"></span>
        {t('live.healthLoss')} · {t('live.healthPeak', { value: maxLoss.toFixed(2) + ' %' })}
      </span>
    </div>
  {/if}
</div>
