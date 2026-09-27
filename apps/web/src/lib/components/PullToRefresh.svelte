<script lang="ts">
  // Pull-to-Refresh (nur Mobile): am oberen Rand nach unten ziehen löst ein
  // Neuladen aus. Hängt sich an den internen <main>-Scroller (mobil scrollt der,
  // nicht das Dokument). Auf ≥ sm (Desktop) inaktiv — dort scrollt das Dokument.
  let {
    onRefresh,
    disabled = false,
  }: { onRefresh: () => Promise<void> | void; disabled?: boolean } = $props();

  let anchor: HTMLDivElement | undefined = $state();
  let pull = $state(0); // sichtbarer Zug in px
  let refreshing = $state(false);
  let dragging = $state(false);

  const THRESHOLD = 72; // ab hier löst Loslassen ein Refresh aus
  const MAX = 96; // maximaler Zug
  const RESIST = 0.5; // Gummiband-Faktor
  const REST = 48; // Position des Indikators während des Ladens
  const MIN_SPIN = 650; // Mindest-Sichtbarkeit, damit der Spinner sichtbar dreht

  $effect(() => {
    if (!anchor) return;
    // Fixed-Positionierung ändert das Layout, nicht den DOM-Baum → closest findet
    // weiterhin den umschließenden <main>-Scroller.
    const found = anchor.closest('main');
    if (!found || !window.matchMedia('(max-width: 639px)').matches) return;
    const scroller: HTMLElement = found;

    let active = false; // Geste startete am oberen Rand
    let decided = false; // Richtung schon festgelegt?
    let pulling = false; // vertikal-nach-unten gesperrt
    let startX = 0;
    let startY = 0;

    function endGesture() {
      dragging = false;
      active = false;
      decided = false;
      pulling = false;
    }

    function onStart(e: TouchEvent) {
      if (disabled || refreshing || e.touches.length !== 1 || scroller.scrollTop > 0) return;
      active = true;
      decided = false;
      pulling = false;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }

    function onMove(e: TouchEvent) {
      if (!active) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (!decided) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return; // zu klein → warten
        decided = true;
        // Richtung sperren: nur klar vertikal-nach-unten am oberen Rand zieht,
        // damit horizontale Reihen (Shorts/Kanäle) nicht gekapert werden.
        pulling = dy > 0 && dy > Math.abs(dx) && scroller.scrollTop <= 0;
        if (!pulling) {
          active = false;
          return;
        }
        dragging = true;
      }
      if (!pulling) return;
      if (dy <= 0) {
        pull = 0;
        return;
      }
      if (e.cancelable) e.preventDefault(); // Overscroll/Bounce unterdrücken
      pull = Math.min(MAX, dy * RESIST);
    }

    async function onEnd() {
      if (!pulling) {
        endGesture();
        return;
      }
      const trigger = pull >= THRESHOLD;
      endGesture();
      if (trigger && !refreshing) {
        refreshing = true;
        pull = REST;
        const started = Date.now();
        try {
          await onRefresh();
        } finally {
          // Bei blitzschnellem Refresh (LAN) trotzdem sichtbar weiterdrehen lassen
          const rest = MIN_SPIN - (Date.now() - started);
          if (rest > 0) await new Promise((r) => setTimeout(r, rest));
          refreshing = false;
          pull = 0;
        }
      } else {
        pull = 0;
      }
    }

    scroller.addEventListener('touchstart', onStart, { passive: true });
    scroller.addEventListener('touchmove', onMove, { passive: false });
    scroller.addEventListener('touchend', onEnd);
    scroller.addEventListener('touchcancel', onEnd);
    return () => {
      scroller.removeEventListener('touchstart', onStart);
      scroller.removeEventListener('touchmove', onMove);
      scroller.removeEventListener('touchend', onEnd);
      scroller.removeEventListener('touchcancel', onEnd);
    };
  });

  const progress = $derived(Math.min(1, pull / THRESHOLD));
</script>

<div
  bind:this={anchor}
  aria-hidden="true"
  class="pointer-events-none fixed inset-x-0 z-30 flex justify-center sm:hidden"
  style="top: calc(3.5rem + var(--mt-safe-top))"
>
  <div
    class="border-line bg-surface-2 flex h-9 w-9 items-center justify-center rounded-full border shadow-lg"
    style="transform: translateY({pull - 44}px); opacity: {refreshing
      ? 1
      : progress}; transition: {dragging ? 'none' : 'transform 0.25s ease, opacity 0.2s'}"
  >
    <svg
      class="text-accent-text h-5 w-5 {refreshing ? 'animate-spin' : ''}"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      style={refreshing ? '' : `transform: rotate(${pull * 3}deg)`}
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M4 4v5h5M20 20v-5h-5M20 9a8 8 0 0 0-14.9-2M4 15a8 8 0 0 0 14.9 2"
      />
    </svg>
  </div>
</div>
