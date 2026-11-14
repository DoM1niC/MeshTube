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
  import { loadHls } from '#lib/hls.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { mini } from '#lib/miniplayer.svelte.ts';
  import { isIOS } from '#lib/platform.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import type { CastItemRef } from '@meshtube/shared';
  import { castPlayerChanged, registerCastPlayer } from '#lib/cast/receiver.svelte.ts';

  let {
    src,
    fallbackSrc = null,
    onSourceFailed,
    poster = null,
    autoplay = false,
    active = undefined,
    muted = $bindable(false),
    volume = $bindable(1),
    fillHeight = false,
    resumeSignal = 0,
    onFirstPlay,
    onDoubleTap,
    onPlayback,
    tvAutofocus = false,
    castItem = null,
    castBlocked = false,
    onCastNext,
    onCastPrevious,
  }: {
    src: string;
    /**
     * Ausweichquelle föderierter Shorts (Proxy der eigenen Instanz). Wird
     * einmalig benutzt, wenn die fremde Instanz im Browser nicht ladbar ist —
     * ohne das bleibt ein Short mit kaputten CORS-Headern stumm schwarz.
     */
    fallbackSrc?: string | null;
    /** Beim Umschalten: der Instanz melden, dass die Quelle klemmt */
    onSourceFailed?: () => void;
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
    /** Zähler: bei Änderung wird ein aktives, aber (extern) pausiertes Short
     *  wieder gestartet — z. B. nach dem Vollbild-Wechsel (mobile Browser pausieren dabei). */
    resumeSignal?: number;
    onFirstPlay?: () => void;
    /** Doppel-Tap/-Klick aufs Video (Like). Aktiviert die Herz-Animation. */
    onDoubleTap?: () => void;
    /** Wiedergabe-Rückmeldung für die Empfehlungen: aktuelle Position und wie
     *  oft die Endlosschleife schon neu begonnen hat. Ein durchgelaufener oder
     *  wiederholter Short ist das stärkste billige Interessensignal. */
    onPlayback?: (info: { currentTime: number; duration: number; loops: number }) => void;
    /** Fernseher: Ziel der Fokus-Navigation beim Betreten der Seite (aktives Short) */
    tvAutofocus?: boolean;
    /**
     * „Auf dem Fernseher abspielen": Auf dem Fernseher meldet sich das AKTIVE
     * Short damit als steuerbar an (Handy: Pause, Ton, Spulen, weiter).
     */
    castItem?: CastItemRef | null;
    /** Warnschirm davor: Abspielen erst nach Bestätigung am Fernseher */
    castBlocked?: boolean;
    /** Fernbedienung am Handy: nächstes/voriges Short im Feed */
    onCastNext?: () => void;
    onCastPrevious?: () => void;
  } = $props();

  let videoEl: HTMLVideoElement | undefined = $state();
  let barEl: HTMLDivElement | undefined = $state();
  let hls: HlsType | null = null;
  let ready = $state(false);

  let playing = $state(false);
  let currentTime = $state(0);
  let duration = $state(0);
  let dragging = $state(false);
  // Wie oft die Endlosschleife neu begonnen hat (Signal für die Empfehlungen).
  let loops = 0;
  // Natürliche Videomaße (nach loadedmetadata) → vertikale Ausrichtung im Feed:
  // Hochkant-Shorts kleben oben (YouTube-Stil, die kleine Letterbox-Reserve wandert
  // in die untere UI-Zone). Querformat/quadratisch — z. B. ein 16:9-Clip, der nur
  // WEGEN der Laufzeit als Short gilt — bleibt vertikal ZENTRIERT (sonst oben
  // angeklebt mit großem Schwarzblock darunter). Unbekannt ⇒ Hochkant angenommen
  // (Normalfall, kein Springen). Nur im Feed (fillHeight) relevant.
  let naturalW = $state(0);
  let naturalH = $state(0);
  // Sobald die echten Videomaße da sind, haben sie Vorrang vor dem Poster-Aspekt.
  let videoDimsKnown = false;
  const alignTop = $derived(fillHeight && !(naturalW > 0 && naturalW >= naturalH));
  // Thumbnail-Overlay bis zum ersten echten Video-Frame. iOS-Safari blendet das
  // native poster aus, sobald play() startet — noch bevor ein Frame dekodiert
  // ist → kurzer Schwarz-Flash. Das Overlay deckt genau diese Lücke ab.
  let frameReady = $state(false);
  let firedFirstPlay = false;

  const playedPct = $derived(duration > 0 ? (currentTime / duration) * 100 : 0);

  onMount(() => {
    // Abgebaut, während hls.js noch lud (erster Import; im Feed schnell
    // weitergewischt)? Dann keine Instanz mehr anlegen — der Abbau hat sie verpasst.
    let disposed = false;
    void (async () => {
      if (!videoEl) return;
      const nativeHls = videoEl.canPlayType('application/vnd.apple.mpegurl') !== '';
      // Fremde Instanz nicht ladbar → einmalig auf die Ausweichquelle wechseln
      // (siehe fallbackSrc). Nur einmal — scheitert auch der Proxy, ist die
      // Quelle wirklich weg.
      let usedFallback = false;
      const switchSource = (apply: (url: string) => void): boolean => {
        if (usedFallback || !fallbackSrc) return false;
        usedFallback = true;
        onSourceFailed?.();
        // Ob gespielt werden SOLL, steht nicht am <video>: Beim Scheitern des
        // Manifests lief es nie an, `paused` ist also true. Ohne diesen Zusatz
        // bliebe der Short nach dem Umschalten auf dem Poster stehen — der
        // Zuschauer sähe „kaputt", obwohl der Proxy funktioniert.
        const shouldPlay = active === true || autoplay || (videoEl ? !videoEl.paused : false);
        apply(fallbackSrc);
        if (shouldPlay && videoEl) {
          videoEl.addEventListener(
            'loadeddata',
            () => {
              if (!videoEl) return;
              videoEl.muted = muted;
              void videoEl.play().catch(() => {
                // Autoplay-Sperre: stumm ist immer noch besser als schwarz
                if (videoEl && !videoEl.muted) {
                  muted = true;
                  videoEl.muted = true;
                  void videoEl.play().catch(() => {});
                }
              });
            },
            { once: true },
          );
        }
        return true;
      };
      const nativeFallback = () => {
        switchSource((url) => {
          if (!videoEl) return;
          videoEl.src = url;
          videoEl.load();
          void videoEl.play().catch(() => {});
        });
      };
      // iOS-Safari: HLS NATIV und OHNE hls.js zu importieren — hls.js über
      // ManagedMediaSource (iOS 17.1+) ist fragil, lässt das Video teils gar nicht
      // erscheinen, und der Import kann den Start verzögern/stören. Sonst hls.js
      // (MSE): natives canPlayType meldet in Chromium teils fälschlich „maybe".
      if (isIOS() && nativeHls) {
        videoEl.addEventListener('error', nativeFallback);
        videoEl.src = src;
      } else {
        const Hls = await loadHls(src);
        if (disposed || !videoEl) return;
        if (Hls.isSupported()) {
          // startFragPrefetch: erstes Fragment vorziehen, damit auch vorab
          // gemountete (aber pausierte) Folge-Shorts sofort starten können.
          hls = new Hls({ startFragPrefetch: true });
          // Ohne Fehler-Behandlung bleibt ein nicht ladbarer Short schwarz —
          // im Swipe-Feed sieht das aus wie ein kaputtes Video, nicht wie ein
          // Verbindungsproblem der Gegenseite.
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal || !hls) return;
            if (
              data.type === Hls.ErrorTypes.NETWORK_ERROR &&
              switchSource((url) => {
                hls?.loadSource(url);
                hls?.startLoad();
              })
            ) {
              return;
            }
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
            else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          });
          hls.loadSource(src);
          hls.attachMedia(videoEl);
        } else if (nativeHls) {
          videoEl.addEventListener('error', nativeFallback);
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
      disposed = true;
      hls?.destroy();
      if (currentlyPlaying === videoEl) currentlyPlaying = null;
    };
  });

  // Warnschirm bestätigt/aufgetaucht → dem Handy melden
  $effect(() => {
    void castBlocked;
    castPlayerChanged();
  });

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

  // Externer Resume-Anstoß (z. B. nach Vollbild-Wechsel, wo der Browser das Video
  // pausiert, ohne dass sich `active` ändert): aktives, aber pausiertes Short wieder
  // starten — manuelles Tap-Pausieren wird nicht überschrieben (nur bei active).
  $effect(() => {
    void resumeSignal;
    if (active && ready && videoEl && videoEl.paused) void videoEl.play().catch(() => {});
  });

  function handlePlay() {
    playing = true;
    castPlayerChanged();
    // Vorher spielendes Short stoppen (global) — verhindert Doppel-Audio
    if (currentlyPlaying && currentlyPlaying !== videoEl) currentlyPlaying.pause();
    currentlyPlaying = videoEl ?? null;
    dropStaleMediaSession();
    if (!firedFirstPlay) {
      firedFirstPlay = true;
      onFirstPlay?.();
    }
  }

  // Shorts melden sich NIE bei der System-Wiedergabesteuerung an (sie laufen in
  // Schleife, eine Media-Notification wäre nur Störung). Beim Start trotzdem
  // aufräumen: eine Notification des zuvor gesehenen Videos würde sonst
  // weiterlaufen und sähe aus, als käme sie vom Short. Läuft ein Video im
  // Miniplayer, gehört sie ihm — dann Finger weg.
  function dropStaleMediaSession() {
    if (mini.active) return;
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
    }
  }

  function togglePlay() {
    const v = videoEl;
    if (!v) return;
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
  }

  /** Play/Pause von außen (Medientaste der Fernbedienung im Feed) */
  export function togglePlayback() {
    togglePlay();
  }

  // Doppel-Tap/-Klick aufs Video → Like + Herz-Animation (TikTok-Stil). Einzel-
  // Tap bleibt Play/Pause, wird aber kurz verzögert, um einen Doppel-Tap
  // abzuwarten. Nur aktiv, wenn onDoubleTap gesetzt ist (Feed, nicht Watch).
  // Ein zentrales Herz mittig im Video (per Key bei jedem Like neu animiert).
  // Bewusst mittig + eigene Ebene statt an der Tap-Position: dynamisch an
  // Cursor-Position eingefügte Elemente können auf Desktop hinter der
  // GPU-Video-Ebene landen — mittig + z-30 + transform ist zuverlässig sichtbar.
  let likeBurstId = $state(0);
  let tapTimer: ReturnType<typeof setTimeout> | null = null;
  let lastTapAt = 0;
  let likeCooldown = false;

  // Like auslösen (Herz + Callback). Dedup, damit sich der Touch-Doppel-Tap
  // (handleTap) und der Desktop-dblclick nicht gegenseitig doppelt auslösen.
  function triggerLike() {
    if (!onDoubleTap || likeCooldown) return;
    likeCooldown = true;
    setTimeout(() => (likeCooldown = false), 500);
    if (tapTimer) {
      clearTimeout(tapTimer);
      tapTimer = null;
    }
    lastTapAt = 0;
    likeBurstId++;
    onDoubleTap();
  }

  // Touch (mobil): zwei clicks in kurzem Abstand → Doppel-Tap. Einzel-Tap
  // bleibt Play/Pause, kurz verzögert um den zweiten Tap abzuwarten.
  function handleTap(event: MouseEvent) {
    // Spulen auf dem Zeitstrahl endet mit einem click, der bis hierher
    // aufsteigt — er hielte das Video sonst nach jedem Spulen an
    if ((event.target as HTMLElement).closest('[data-short-seek]')) return;
    if (!onDoubleTap) {
      togglePlay();
      return;
    }
    const now = Date.now();
    if (now - lastTapAt < 300) {
      triggerLike();
      return;
    }
    lastTapAt = now;
    if (tapTimer) clearTimeout(tapTimer);
    tapTimer = setTimeout(() => {
      tapTimer = null;
      togglePlay();
    }, 300);
  }

  // Desktop: der native dblclick feuert auch bei etwas langsameren Doppelklicks
  // (System-Doppelklick-Geschwindigkeit), die das 300ms-Fenster oben verpasst.
  function handleDoubleClick(event: MouseEvent) {
    if ((event.target as HTMLElement).closest('[data-short-seek]')) return;
    triggerLike();
  }

  // Herz-Animation über die Web Animations API statt CSS-Klasse: Markup und
  // Animation leben im selben Modul — kein Sync-Risiko zwischen Komponente
  // und app.css (z. B. bei HMR-Mischständen im Dev).
  function heartPop(node: Element) {
    node.animate(
      [
        { transform: 'scale(0.4)', opacity: 0 },
        { transform: 'scale(1.15)', opacity: 1, offset: 0.25 },
        { transform: 'scale(1)', opacity: 1, offset: 0.45 },
        { transform: 'scale(1)', opacity: 0.95, offset: 0.7 },
        { transform: 'scale(1.25)', opacity: 0 },
      ],
      { duration: 750, easing: 'ease-out', fill: 'forwards' },
    );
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

  // „Auf dem Fernseher abspielen": Nur das aktive Short ist steuerbar — der
  // Feed gibt castItem nur ihm (die vorab gemounteten Nachbarn bleiben stumm).
  $effect(() => {
    const v = videoEl;
    const item = castItem;
    if (!tv.active || !item || !v) return;
    return registerCastPlayer({
      item,
      play: () => {
        if (castBlocked) return;
        void v.play().catch(() => {});
      },
      pause: () => v.pause(),
      seek: (seconds) => seek(seconds),
      skip: (seconds) => seek(v.currentTime + seconds),
      setVolume: (value) => {
        volume = Math.min(1, Math.max(0, value));
        if (volume > 0) muted = false;
      },
      setMuted: (value) => {
        muted = value;
      },
      next: onCastNext,
      previous: onCastPrevious,
      snapshot: () => {
        const dur = Number.isFinite(v.duration) ? v.duration : 0;
        return {
          status: v.paused ? 'paused' : 'playing',
          currentTime: v.currentTime,
          duration: dur,
          volume: v.volume,
          muted: v.muted,
          canSeek: dur > 0,
          canNext: !!onCastNext,
          canPrevious: !!onCastPrevious,
          blocked: castBlocked,
        };
      },
    });
  });

  /** Sprung auf eine Sekundenmarke — für Zeitmarken in der Beschreibung. */
  export function seek(seconds: number) {
    const v = videoEl;
    if (!v || !Number.isFinite(seconds)) return;
    const max = duration || v.duration || 0;
    v.currentTime = Math.max(0, max ? Math.min(seconds, max) : seconds);
    currentTime = v.currentTime;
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

<!-- Die Player-Fläche ist ein eigenes Bedien-Widget: fokussierbar, damit
     Leertaste/k/m/Pfeile ankommen; role="application" lässt Screenreader die
     Tasten durchreichen. Sveltes Prüfung kennt die Rolle nicht als interaktiv. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  role="application"
  aria-label={t('shorts.playerLabel')}
  tabindex="0"
  data-short-player
  data-tv-autofocus={tvAutofocus ? '' : undefined}
  class="theme-dark group relative overflow-hidden rounded-2xl bg-black outline-none select-none max-sm:rounded-none {fillHeight
    ? 'h-full w-full'
    : 'mx-auto aspect-[9/16] h-[70vh] max-h-[820px]'}"
  onclick={handleTap}
  ondblclick={handleDoubleClick}
  onkeydown={(e) => {
    // Fernbedienung: OK auf dem Video = Play/Pause (nicht auf Knöpfen darin)
    const okOnVideo = tv.active && e.key === 'Enter' && e.target === e.currentTarget;
    if (e.key === ' ' || e.key === 'k' || okOnVideo) {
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
    onpause={() => {
      playing = false;
      castPlayerChanged();
    }}
    onseeked={castPlayerChanged}
    onvolumechange={castPlayerChanged}
    onloadedmetadata={() => {
      if (videoEl?.videoWidth) {
        naturalW = videoEl.videoWidth;
        naturalH = videoEl.videoHeight;
        videoDimsKnown = true;
      }
    }}
    onloadeddata={() => (frameReady = true)}
    ontimeupdate={() => {
      const previous = currentTime;
      currentTime = videoEl?.currentTime ?? 0;
      if (currentTime > 0) frameReady = true;
      // <video loop> springt beim Neustart zurück auf 0 — kein 'ended'-Event.
      // Der Rücksprung ist also die einzige Stelle, an der eine Schleife zählbar ist.
      if (!dragging && previous - currentTime > 0.5) loops++;
      onPlayback?.({ currentTime, duration, loops });
    }}
    ondurationchange={() => {
      duration = videoEl?.duration ?? 0;
      castPlayerChanged();
    }}
    {muted}
    class="h-full w-full object-contain {alignTop ? 'max-sm:object-top' : ''}"
  ></video>

  <!-- Thumbnail bis zum ersten Frame (gegen iOS-Schwarz-Flash beim Start) -->
  <!-- object-top (mobil, Feed): Füllt das Video die Feed-Höhe nicht ganz, klebt das
       Bild wie bei YouTube oben (direkt unter der Statusleiste) und die gesamte
       Letterbox-Reserve sammelt sich unten in der UI-Zone (Titel + Zeitstrahl). -->
  {#if poster && !frameReady}
    <img
      src={poster}
      alt=""
      onload={(e) => {
        // Aspekt aus dem Thumbnail ableiten (gleiche Ratio wie das Video). Ein
        // <img> lädt überall früh und zuverlässig — auch in iOS-Safari, wo
        // <video> die Maße erst bei play() liefert (bis dahin videoWidth=0 →
        // Querformat würde sonst oben kleben). Video-Metadaten überschreiben
        // das später, falls sie kommen.
        const img = e.currentTarget as HTMLImageElement;
        if (!videoDimsKnown && img.naturalWidth) {
          naturalW = img.naturalWidth;
          naturalH = img.naturalHeight;
        }
      }}
      class="pointer-events-none absolute inset-0 h-full w-full object-contain {alignTop
        ? 'max-sm:object-top'
        : ''}"
    />
  {/if}

  <!-- Zentrales Herz bei Doppel-Tap/-Klick (Like) — fadet ein und wieder aus -->
  {#if likeBurstId > 0}
    {#key likeBurstId}
      <div class="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
        <svg
          use:heartPop
          data-like-heart
          class="h-28 w-28 drop-shadow-lg"
          style="opacity: 0"
          viewBox="0 0 24 24"
          fill="var(--color-accent)"
        >
          <path
            d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
          />
        </svg>
      </div>
    {/key}
  {/if}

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

  <!-- Steuerleiste oben links (YT-Shorts-Stil): Play/Pause + Lautstärke.
       Mobil rückt sie neben den Zurück-Pfeil des Feeds auf die gemeinsame
       Icon-Linie unter der Statusleiste (Video läuft dort randlos bis oben). -->
  <!-- data-short-controls: Am Fernseher führt ← vom Video hierher (die Knöpfe
       liegen IM Video, geometrisch also nicht „links" davon). 'auto' hebt die
       Richtungsvorgaben des Feeds für diese Gruppe wieder auf, damit → von
       Pause zum Ton-Knopf geht statt gleich in die Aktionsleiste. -->
  <div
    data-short-controls
    data-tv-left="auto"
    data-tv-right="auto"
    class="group/vol absolute top-3 left-3 flex items-center gap-1.5 max-sm:left-14"
  >
    <button
      onclick={(event) => {
        event.stopPropagation();
        togglePlay();
      }}
      class="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm transition-colors hover:bg-black/70"
      aria-label={playing ? t('shorts.pause') : t('shorts.play')}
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
      aria-label={muted ? t('shorts.unmute') : t('shorts.mute')}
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
      aria-label={t('shorts.volume')}
    />
  </div>

  <!-- Zeitstrahl unten (Instagram-Style) -->
  <div
    bind:this={barEl}
    role="slider"
    aria-label={t('shorts.progress')}
    aria-valuemin="0"
    aria-valuemax={Math.round(duration)}
    aria-valuenow={Math.round(currentTime)}
    tabindex="-1"
    data-short-seek
    class="absolute inset-x-0 bottom-0 z-10 cursor-pointer touch-none px-0 py-2"
    onpointerdown={onBarPointerDown}
    onpointermove={(e) => dragging && seekFromEvent(e)}
    onpointerup={() => (dragging = false)}
    onpointercancel={() => (dragging = false)}
  >
    <div
      class="h-1 w-full bg-white/20 transition-[height] group-hover:h-1.5 {dragging ? 'h-1.5' : ''}"
    >
      <div class="bg-accent h-full" style="width: {playedPct}%"></div>
    </div>
  </div>
</div>
