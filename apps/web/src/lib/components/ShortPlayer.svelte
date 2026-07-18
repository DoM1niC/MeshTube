<script lang="ts" module>
  // Nur EIN Short spielt gleichzeitig: Sobald irgendein ShortPlayer startet,
  // wird das zuvor spielende Video gestoppt (kein Doppel-Audio, auch wenn beim
  // schnellen Wischen mehrere play()-Aufrufe kollidieren).
  let currentlyPlaying: HTMLVideoElement | null = null;
</script>

<script lang="ts">
  // Minimalistischer Player für Shorts (YT-Shorts-/Instagram-Stil):
  // Tap = Play/Pause, Mute-Button, dünner Zeitstrahl unten, Endlosschleife.
  import { onMount } from 'svelte';
  import type HlsType from 'hls.js';
  import { isIOS } from '$lib/platform';
  import { setImmersive } from '$lib/native';

  let {
    src,
    poster = null,
    autoplay = false,
    active = undefined,
    muted = $bindable(false),
    volume = $bindable(1),
    fillHeight = false,
    onFirstPlay,
  }: {
    src: string;
    poster?: string | null;
    autoplay?: boolean;
    /** Feed-Steuerung: true = abspielen, false = pausieren, undefined = manuell */
    active?: boolean;
    /** bindbar — im Feed teilen sich alle Shorts einen Mute-Zustand */
    muted?: boolean;
    /** bindbar — Lautstärke 0..1, im Feed geteilt (Slider nur auf Desktop) */
    volume?: number;
    /** Container füllt die Höhe des Elternelements (Feed) statt fixer 70vh */
    fillHeight?: boolean;
    onFirstPlay?: () => void;
  } = $props();

  let videoEl: HTMLVideoElement | undefined = $state();
  let barEl: HTMLDivElement | undefined = $state();
  let containerEl: HTMLDivElement | undefined = $state();
  let hls: HlsType | null = null;
  let ready = $state(false);
  let isFullscreen = $state(false);

  let playing = $state(false);
  let currentTime = $state(0);
  let duration = $state(0);
  let dragging = $state(false);
  let firedFirstPlay = false;

  const playedPct = $derived(duration > 0 ? (currentTime / duration) * 100 : 0);

  onMount(() => {
    // Shorts bleiben im Vollbild PORTRAIT (kein Landscape-Lock); System-Leisten
    // in der App ausblenden.
    const onFs = () => {
      isFullscreen = document.fullscreenElement === containerEl;
      setImmersive(isFullscreen);
    };
    document.addEventListener('fullscreenchange', onFs);
    void (async () => {
      if (!videoEl) return;
      const nativeHls = videoEl.canPlayType('application/vnd.apple.mpegurl') !== '';
      // iOS-Safari: HLS NATIV und OHNE hls.js zu importieren — hls.js über
      // ManagedMediaSource (iOS 17.1+) ist fragil, lässt das Video teils gar nicht
      // erscheinen, und der Import kann den Start verzögern/stören. Sonst hls.js
      // (MSE): natives canPlayType meldet in Chromium teils fälschlich „maybe".
      if (isIOS() && nativeHls) {
        videoEl.src = src;
      } else {
        const Hls = (await import('hls.js')).default;
        if (Hls.isSupported()) {
          // startFragPrefetch: erstes Fragment vorziehen, damit auch vorab
          // gemountete (aber pausierte) Folge-Shorts sofort starten können.
          hls = new Hls({ startFragPrefetch: true });
          hls.loadSource(src);
          hls.attachMedia(videoEl);
        } else if (nativeHls) {
          videoEl.src = src;
        }
      }
      ready = true;
      if (autoplay || active === true) {
        // Gespeicherten Mute-Status respektieren; blockt der Browser (Autoplay-
        // Policy), stumm erneut versuchen
        videoEl.muted = muted;
        void videoEl.play().catch(() => {
          if (videoEl && !videoEl.muted) {
            muted = true;
            videoEl.muted = true;
            void videoEl.play().catch(() => {});
          }
        });
      }
    })();
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      hls?.destroy();
      if (currentlyPlaying === videoEl) currentlyPlaying = null;
    };
  });

  function toggleFullscreen(event: MouseEvent) {
    event.stopPropagation();
    if (document.fullscreenElement) void document.exitFullscreen();
    else void containerEl?.requestFullscreen().catch(() => {});
  }

  // Geteilten Mute-Zustand auf das Video anwenden (Feed: ein Toggle für alle)
  $effect(() => {
    if (videoEl && videoEl.muted !== muted) videoEl.muted = muted;
  });

  // Geteilte Lautstärke anwenden (0..1)
  $effect(() => {
    if (videoEl && videoEl.volume !== volume) videoEl.volume = volume;
  });

  // Feed-Steuerung: sichtbares Short spielt, alle anderen pausieren
  $effect(() => {
    if (active === undefined || !videoEl || !ready) return;
    if (active) {
      void videoEl.play().catch(() => {
        // Autoplay verweigert → stumm erneut versuchen
        if (videoEl && !videoEl.muted) {
          muted = true;
          videoEl.muted = true;
          void videoEl.play().catch(() => {});
        }
      });
    } else {
      videoEl.pause();
    }
  });

  function handlePlay() {
    playing = true;
    // Vorher spielendes Short stoppen (global) — verhindert Doppel-Audio
    if (currentlyPlaying && currentlyPlaying !== videoEl) currentlyPlaying.pause();
    currentlyPlaying = videoEl ?? null;
    if (!firedFirstPlay) {
      firedFirstPlay = true;
      onFirstPlay?.();
    }
  }

  function togglePlay() {
    const v = videoEl;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  }

  function toggleMute(event: MouseEvent) {
    event.stopPropagation();
    muted = !muted;
  }

  // Lautstärke-Slider: Regeln hebt Stummschaltung auf, 0 = stumm
  function onVolumeInput(event: Event) {
    const value = Number((event.currentTarget as HTMLInputElement).value);
    volume = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : volume;
    if (volume === 0) muted = true;
    else if (muted) muted = false;
  }

  // Zeitstrahl: Klick + Drag (Pointer Events, touch-fähig)
  function seekFromEvent(event: PointerEvent) {
    const v = videoEl;
    if (!v || !barEl || !duration) return;
    const rect = barEl.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    v.currentTime = fraction * duration;
    currentTime = v.currentTime;
  }

  function onBarPointerDown(event: PointerEvent) {
    event.stopPropagation();
    dragging = true;
    barEl?.setPointerCapture(event.pointerId);
    seekFromEvent(event);
  }
</script>

<div
  bind:this={containerEl}
  role="application"
  aria-label="Shorts-Player"
  tabindex="0"
  class="theme-dark group relative mx-auto overflow-hidden bg-black outline-none select-none {isFullscreen
    ? 'h-full w-full'
    : `aspect-[9/16] rounded-2xl ${fillHeight ? 'h-full max-w-full' : 'h-[70vh] max-h-[820px]'}`}"
  onclick={togglePlay}
  onkeydown={(e) => {
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      togglePlay();
    }
    if (e.key === 'm') muted = !muted;
  }}
>
  <video
    bind:this={videoEl}
    playsinline
    loop
    preload="auto"
    poster={poster ?? undefined}
    onplay={handlePlay}
    onpause={() => (playing = false)}
    ontimeupdate={() => (currentTime = videoEl?.currentTime ?? 0)}
    ondurationchange={() => (duration = videoEl?.duration ?? 0)}
    {muted}
    class="h-full w-full object-contain"
  ></video>

  <!-- Play-Overlay bei Pause -->
  {#if !playing}
    <div class="pointer-events-none absolute inset-0 flex items-center justify-center">
      <span
        class="flex h-16 w-16 items-center justify-center rounded-full bg-black/50 backdrop-blur-sm"
      >
        <svg class="ml-1 h-8 w-8 text-white" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </span>
    </div>
  {/if}

  <!-- Steuerleiste oben links (YT-Shorts-Stil): Play/Pause + Lautstärke -->
  <div class="group/vol absolute top-3 left-3 flex items-center gap-1.5">
    <button
      onclick={(event) => {
        event.stopPropagation();
        togglePlay();
      }}
      class="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm transition-colors hover:bg-black/70"
      aria-label={playing ? 'Pausieren' : 'Abspielen'}
    >
      {#if playing}
        <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="currentColor">
          <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
        </svg>
      {:else}
        <svg class="ml-0.5 h-4.5 w-4.5" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      {/if}
    </button>
    <button
      onclick={toggleMute}
      data-vol-control
      class="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm transition-colors hover:bg-black/70"
      aria-label={muted ? 'Ton an' : 'Stumm schalten'}
    >
      {#if muted}
        <svg
          class="h-4.5 w-4.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path stroke-linejoin="round" d="M11 5 6.5 9H3v6h3.5L11 19z" />
          <path stroke-linecap="round" d="m16 9 5 6m0-6-5 6" />
        </svg>
      {:else}
        <svg
          class="h-4.5 w-4.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path stroke-linejoin="round" d="M11 5 6.5 9H3v6h3.5L11 19z" />
          <path stroke-linecap="round" d="M15.5 9.5a4 4 0 0 1 0 5m2.5-7.5a7 7 0 0 1 0 10" />
        </svg>
      {/if}
    </button>
    <!-- Lautstärke-Slider nur auf Desktop (mobil regelt das OS), erscheint beim Hover -->
    <input
      type="range"
      min="0"
      max="1"
      step="0.05"
      value={muted ? 0 : volume}
      oninput={onVolumeInput}
      onclick={(event) => event.stopPropagation()}
      data-vol-control
      class="accent-accent hidden w-0 cursor-pointer opacity-0 transition-all duration-200 group-hover/vol:w-20 group-hover/vol:opacity-100 focus-visible:w-20 focus-visible:opacity-100 lg:block"
      aria-label="Lautstärke"
    />
  </div>

  <!-- Vollbild-Button oben rechts -->
  <button
    onclick={toggleFullscreen}
    class="absolute top-3 right-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm transition-colors hover:bg-black/70"
    aria-label={isFullscreen ? 'Vollbild beenden' : 'Vollbild'}
  >
    {#if isFullscreen}
      <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3m13-5h-3a2 2 0 0 0-2 2v3" />
      </svg>
    {:else}
      <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3" />
      </svg>
    {/if}
  </button>

  <!-- Zeitstrahl unten (Instagram-Style) -->
  <div
    bind:this={barEl}
    role="slider"
    aria-label="Fortschritt"
    aria-valuemin="0"
    aria-valuemax={Math.round(duration)}
    aria-valuenow={Math.round(currentTime)}
    tabindex="-1"
    class="absolute inset-x-0 bottom-0 cursor-pointer touch-none px-0 py-2"
    onpointerdown={onBarPointerDown}
    onpointermove={(e) => dragging && seekFromEvent(e)}
    onpointerup={() => (dragging = false)}
  >
    <div
      class="h-1 w-full bg-white/20 transition-[height] group-hover:h-1.5 {dragging ? 'h-1.5' : ''}"
    >
      <div class="bg-accent h-full" style="width: {playedPct}%"></div>
    </div>
  </div>
</div>
