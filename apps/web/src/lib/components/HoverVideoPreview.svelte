<script lang="ts">
  import { tv } from '#lib/tv.svelte.ts';
  // Stummes Video-Preview beim Hover (YouTube-Stil): lädt nach kurzer
  // Verzögerung die HLS-Quelle und spielt sie stumm/loopend über dem
  // Thumbnail. Nur auf echten Zeigegeräten mit Hover (Desktop) — auf Touch
  // sinnlos und teuer. Die Elternkarte steuert `active` (hovering).
  // Fernseher: dort ist der FOKUS der Zeiger — die Karte meldet ihn als
  // `active`, das Preview läuft also auf der markierten Karte.
  import type HlsType from 'hls.js';
  import { loadHls } from '#lib/hls.ts';

  let {
    src,
    active = false,
    // werden nur geschrieben + via bind: nach oben gereicht
    currentTime = $bindable(0),
    duration = $bindable(0),
  }: {
    /** Bereits aufgelöste HLS-URL (m3u8); null = kein Preview */
    src: string | null;
    active?: boolean;
    /** Aktuelle Wiedergabeposition (s) während das Preview läuft, sonst 0 */
    currentTime?: number;
    /** Gesamtlänge (s) der Preview-Quelle, 0 solange unbekannt/inaktiv */
    duration?: number;
  } = $props();

  const hoverDevice =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(hover: hover) and (pointer: fine)').matches === true;
  const canHover = $derived(hoverDevice || tv.active);

  let videoEl = $state<HTMLVideoElement>();
  let hls: HlsType | null = null;
  let playing = $state(false);
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  // Zählt jeden Abbau: Ein begin(), das noch auf hls.js wartet, während die
  // Karte verlassen und wieder betreten wurde, legte sonst eine zweite
  // Instanz an — die erste lief ohne Besitzer weiter.
  let run = 0;

  function teardown() {
    run++;
    if (startTimer) {
      clearTimeout(startTimer);
      startTimer = null;
    }
    playing = false;
    currentTime = 0;
    duration = 0;
    hls?.destroy();
    hls = null;
    const v = videoEl;
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
  }

  async function begin() {
    const v = videoEl;
    if (!v || !src) return;
    // Safari spielt HLS nativ, überall sonst hls.js
    if (v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = src;
    } else {
      const mine = run;
      const Hls = await loadHls(src);
      if (mine !== run || !active || !videoEl) return; // während des Imports wieder verlassen
      if (Hls.isSupported()) {
        // niedrige Qualität reicht fürs kleine Preview, klein puffern
        hls = new Hls({
          capLevelToPlayerSize: true,
          maxBufferLength: 10,
        });
        hls.loadSource(src);
        hls.attachMedia(v);
      } else {
        v.src = src;
      }
    }
    try {
      await v.play();
    } catch {
      /* Autoplay verweigert → still bleiben, Thumbnail bleibt sichtbar */
    }
  }

  $effect(() => {
    if (active && canHover && src) {
      // kleine Verzögerung wie bei YouTube: nicht bei jedem Durchfahren starten —
      // mit der Fernbedienung springt der Fokus schneller über viele Karten
      startTimer = setTimeout(() => void begin(), tv.active ? 900 : 500);
    }
    return teardown;
  });
</script>

{#if active && canHover && src}
  <video
    bind:this={videoEl}
    muted
    loop
    playsinline
    preload="none"
    aria-hidden="true"
    class="pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-300 {playing
      ? 'opacity-100'
      : 'opacity-0'}"
    onplaying={() => (playing = true)}
    ontimeupdate={(e) => (currentTime = e.currentTarget.currentTime)}
    onloadedmetadata={(e) => {
      const d = e.currentTarget.duration;
      duration = Number.isFinite(d) ? d : 0;
    }}
  ></video>
{/if}
