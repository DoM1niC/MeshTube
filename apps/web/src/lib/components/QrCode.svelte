<script lang="ts">
  // QR-Code als SVG (Fernseher-Anmeldung). uqr liefert nur die Matrix — das
  // Markup entsteht hier selbst, ohne {@html}. Immer schwarz auf weiß mit
  // Ruhezone, unabhängig vom Theme: Handy-Kameras erkennen invertierte Codes
  // schlechter.
  import { encode } from 'uqr';

  let {
    value,
    label,
    class: className = '',
  }: { value: string; label: string; class?: string } = $props();

  const qr = $derived(encode(value, { ecc: 'M', border: 2 }));
  // EIN Pfad statt hunderter <rect> — rendert auch auf schwachen TV-Boxen flott
  const path = $derived.by(() => {
    let d = '';
    qr.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return d;
  });
</script>

<svg
  viewBox="0 0 {qr.size} {qr.size}"
  class={className}
  role="img"
  aria-label={label}
  shape-rendering="crispEdges"
>
  <rect width={qr.size} height={qr.size} fill="#fff" />
  <path d={path} fill="#000" />
</svg>
