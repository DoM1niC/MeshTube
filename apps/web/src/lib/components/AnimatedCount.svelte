<script lang="ts">
  import { untrack } from 'svelte';
  // Zahl, die bei Änderung weich hochzählt (tweened) und beim Erhöhen kurz
  // „aufploppt" (Scale-Puls). Beim ersten Rendern ohne Animation (kein Zappeln
  // bei Seitenaufbau). Anzeige über formatViews (K/M-Kürzel wie überall).
  import { tweened } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import { formatViews } from '#lib/format.ts';

  let { value, duration = 650 }: { value: number; duration?: number } = $props();

  // Startwert einmal; spätere Änderungen übernimmt der Effekt unten
  const n = tweened(
    untrack(() => value),
    { duration: untrack(() => duration), easing: cubicOut },
  );
  let el: HTMLSpanElement | undefined = $state();
  let mounted = false;
  let prev = untrack(() => value);

  $effect(() => {
    const v = value;
    if (!mounted) {
      void n.set(v, { duration: 0 });
      mounted = true;
      prev = v;
      return;
    }
    // Nur beim Hochzählen den Puls auslösen (nicht beim Zurückgehen).
    if (v > prev && el) {
      el.animate([{ transform: 'scale(1.35)' }, { transform: 'scale(1)' }], {
        duration: 420,
        easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
      });
    }
    void n.set(v);
    prev = v;
  });

  const text = $derived(formatViews(Math.round($n)));
</script>

<span bind:this={el} class="inline-block tabular-nums">{text}</span>
