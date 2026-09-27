<script lang="ts">
  // Leichtgewichtiges SVG-Flächendiagramm (keine externe Chart-Lib).
  // Die viewBox-Breite = echte Container-Breite → 1:1-Skalierung, damit Text
  // und Linien NICHT horizontal verzerrt werden.
  let {
    points,
    height = 160,
    unit = '',
  }: {
    points: { label: string; value: number }[];
    height?: number;
    unit?: string;
  } = $props();

  let containerW = $state(640);
  const W = $derived(Math.max(240, containerW));
  const padX = 10;
  const padTop = 14;
  const padBottom = 22;

  const max = $derived(Math.max(1, ...points.map((p) => p.value)));
  const innerH = $derived(height - padTop - padBottom);

  function x(i: number): number {
    if (points.length <= 1) return W / 2;
    return padX + (i / (points.length - 1)) * (W - 2 * padX);
  }
  function y(v: number): number {
    return padTop + innerH - (v / max) * innerH;
  }

  const linePath = $derived(
    points
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`)
      .join(' '),
  );
  const areaPath = $derived(
    points.length > 0
      ? `M${x(0).toFixed(1)},${padTop + innerH} ${points
          .map((p, i) => `L${x(i).toFixed(1)},${y(p.value).toFixed(1)}`)
          .join(' ')} L${x(points.length - 1).toFixed(1)},${padTop + innerH} Z`
      : '',
  );

  // Nur Anfang / Mitte / Ende beschriften
  const labelIdx = $derived(
    points.length <= 1
      ? [0]
      : [0, Math.floor((points.length - 1) / 2), points.length - 1].filter(
          (v, i, a) => a.indexOf(v) === i,
        ),
  );
</script>

<div bind:clientWidth={containerW} class="w-full">
  <svg
    viewBox="0 0 {W} {height}"
    width="100%"
    style="height: {height}px; display: block"
    role="img"
    aria-label="Verlaufsdiagramm"
  >
    <!-- Hilfslinien -->
    {#each [0, 0.5, 1] as t (t)}
      <line
        x1={padX}
        x2={W - padX}
        y1={padTop + innerH * t}
        y2={padTop + innerH * t}
        stroke="var(--color-line)"
        stroke-width="1"
        opacity="0.5"
      />
    {/each}
    {#if areaPath}
      <path d={areaPath} fill="var(--color-accent)" opacity="0.15" />
      <path
        d={linePath}
        fill="none"
        stroke="var(--color-accent)"
        stroke-width="2"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
    {/if}
    {#each labelIdx as i (i)}
      <text
        x={x(i)}
        y={height - 6}
        fill="var(--color-zinc-400)"
        font-size="11"
        text-anchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
      >
        {points[i]?.label}
      </text>
    {/each}
    <text x={W - padX} y={padTop + 2} fill="var(--color-zinc-400)" font-size="11" text-anchor="end">
      {max}{unit}
    </text>
  </svg>
</div>
