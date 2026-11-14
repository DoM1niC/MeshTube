<script lang="ts">
  import { onMount } from 'svelte';
  import type HlsType from 'hls.js';
  import { resolveUrl } from '#lib/api.ts';
  import { formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import type { CastItemRef } from '@meshtube/shared';
  import {
    castPlayerChanged,
    consumeCastAutoplay,
    registerCastPlayer,
  } from '#lib/cast/receiver.svelte.ts';

  import type MediaMTXMoQReader from '#lib/moq/reader.js';

  let {
    whepUrl,
    hlsUrl,
    moqUrl = null,
    playbackToken = null,
    poster = null,
    live,
    reconnecting = false,
    viewers = 0,
    startedAt = null,
    channelAvatarUrl = null,
    channelName = '',
    channelHandle = '',
    streamTitle = '',
    category = '',
    fullscreenTarget = null,
    chatAvailable = false,
    chatVisible = true,
    onToggleChat,
    onFullscreenChange,
    embed = false,
    autoplay = true,
    castItem = null,
  }: {
    whepUrl: string | null;
    hlsUrl: string | null;
    /** WebTransport-Endpunkt für MoQ; wird bevorzugt, wenn der Browser es kann */
    moqUrl?: string | null;
    /**
     * Wiedergabe-Ticket für geschützte Streams. Wandert als
     * `Authorization: Bearer …` an JEDE MediaMTX-Anfrage (WHEP-POST und jedes
     * HLS-Segment über hls.js' xhrSetup) — MediaMTX reicht es an den Auth-Hook
     * der Instanz weiter. null = offener Stream, es braucht kein Ticket.
     */
    playbackToken?: string | null;
    poster?: string | null;
    live: boolean;
    /**
     * Der Streamer ist kurz weg (Netzwechsel, Encoder verbindet neu), der
     * Server hält den Stream aber noch für laufend (Gnadenfrist). Der Player
     * zeigt dann „geht gleich weiter" und verbindet selbst neu, statt mit
     * einem Fehlerschirm aufzugeben.
     */
    reconnecting?: boolean;
    viewers?: number;
    startedAt?: number | null;
    /** Fallback-Anzeige (wie LiveCard), wenn das Stream-Standbild (noch) fehlt */
    channelAvatarUrl?: string | null;
    channelName?: string;
    /** Für das Vollbild-Overlay (Twitch-Stil): Kanal, Titel, Kategorie */
    channelHandle?: string;
    streamTitle?: string;
    category?: string;
    /**
     * Element, das in den Vollbild geht — Standard: der Player selbst. Die
     * Live-Seite reicht hier die ganze Bühne (Player + Chat) herein, damit der
     * Chat im Vollbild sichtbar bleiben kann (YouTube-Verhalten). Der Chat darf
     * dafür NICHT umgehängt werden — ein Re-Mount würde den WebSocket kappen.
     */
    fullscreenTarget?: HTMLElement | null;
    /** Chat-Umschalter in der Steuerleiste zeigen (nur wo es einen Chat gibt) */
    chatAvailable?: boolean;
    chatVisible?: boolean;
    onToggleChat?: (next: boolean) => void;
    onFullscreenChange?: (fullscreen: boolean) => void;
    /**
     * Einbettung auf fremden Seiten (`/embed/live/@handle`): Der Player füllt
     * den iframe (dessen Maße der Einbetter vorgibt), zeigt Kanal/Titel oben
     * wie im Vollbild — drumherum gibt es ja keine Seite — und blendet die
     * Bedienung nach kurzer Ruhe aus, weil sie sonst dauerhaft im Bild läge.
     */
    embed?: boolean;
    /**
     * false = erst nach einem Klick verbinden (Embed `?autoplay=0`). Jede
     * automatisch aufgebaute Verbindung ist eine WHEP-Session bei MediaMTX und
     * ein gezählter Zuschauer — auf einer Seite, die niemand bis zum Player
     * herunterscrollt, beides unerwünscht.
     */
    autoplay?: boolean;
    /**
     * „Auf dem Fernseher abspielen": Auf dem Fernseher meldet sich der Player
     * damit als steuerbar an (Pause, Ton, Lautstärke — Spulen gibt es live nicht).
     */
    castItem?: CastItemRef | null;
  } = $props();

  // Klick-zum-Abspielen: bis dahin keine Verbindung. Einmal gestartet, bleibt
  // es dabei (auch wenn der Stream zwischendurch offline geht).
  // svelte-ignore state_referenced_locally
  let started = $state(autoplay);

  // Stream-Standbild kann fehlen (erste ~20 s nach Stream-Start → 404). Ein
  // onerror-Handler reicht NICHT: mit SSR steht das <img> schon im HTML und der
  // Fehler feuert ggf. vor der Hydration (Handler verpasst) → kaputtes Icon.
  // Deshalb umgekehrt: Standard ist der Avatar-Placeholder, das Poster wird erst
  // gezeigt, nachdem es nachweislich geladen wurde (client-seitiger Preload).
  let posterOk = $state(false);
  $effect(() => {
    posterOk = false;
    const url = poster ? resolveUrl(poster) : null;
    if (!url) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled && img.naturalWidth > 0) posterOk = true;
    };
    img.src = url;
    if (img.complete && img.naturalWidth > 0) posterOk = true; // Cache-Treffer
    return () => {
      cancelled = true;
    };
  });

  // Laufzeit des Streams für Zuschauer (tickt sekündlich, solange live)
  let nowTs = $state(Date.now());
  $effect(() => {
    if (!live || startedAt === null) return;
    const timer = setInterval(() => (nowTs = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  const uptime = $derived.by(() => {
    if (!live || startedAt === null) return null;
    const s = Math.max(0, Math.floor((nowTs - startedAt) / 1000));
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
  });

  let containerEl: HTMLDivElement | undefined = $state();
  let videoEl: HTMLVideoElement | undefined = $state();
  let moqEl: HTMLDivElement | undefined = $state();
  let ctxEl: HTMLDivElement | undefined = $state();

  let hls: HlsType | null = null;
  let whepCleanup: (() => void) | null = null;
  let pc: RTCPeerConnection | null = null;
  let moqReader: MediaMTXMoQReader | null = null;

  type Mode = 'moq' | 'webrtc' | 'hls';
  let mode = $state<Mode>('webrtc');
  let failed = $state(false);
  // true, sobald das erste Videoframe wirklich da ist — verdeckt bis dahin den
  // nativen Lade-Placeholder des Browsers (Chromium auf Android) mit unserem eigenen Loader.
  let hasFrame = $state(false);
  // Lautstärke UND Stumm-Wahl überleben den Reload (localStorage, Konvention
  // wie mt_player_volume im normalen Player). Wichtig ist die Trennung:
  // `wantMuted` = die ABSICHT des Nutzers (persistiert), `muted` = der
  // IST-Zustand fürs Icon (bei MoQ meldet ihn der Reader, bei <video> das
  // Element). Ohne die Trennung überschreibt die Autoplay-Richtlinie beim
  // Start die gespeicherte Wahl — bzw. Chrome spielte bei hoher Media
  // Engagement wieder Ton, obwohl der Nutzer vor dem Reload gemutet hatte.
  const VOLUME_STORAGE = 'mt_live_volume';
  function storedPrefs(): { volume: number; muted: boolean } {
    try {
      const raw = localStorage.getItem(VOLUME_STORAGE);
      if (!raw) return { volume: 1, muted: true };
      const parsed = JSON.parse(raw) as { volume?: number; muted?: boolean };
      const v = Number(parsed.volume);
      return {
        volume: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1,
        muted: parsed.muted !== false,
      };
    } catch {
      return { volume: 1, muted: true };
    }
  }
  const prefs = storedPrefs();
  let muted = $state(true);
  let volume = $state(prefs.volume);
  let wantMuted = prefs.muted;
  function persistPrefs() {
    try {
      localStorage.setItem(VOLUME_STORAGE, JSON.stringify({ volume, muted: wantMuted }));
    } catch {
      /* localStorage nicht verfügbar */
    }
  }

  // Gespeicherte Lautstärke aufs <video> anwenden, sobald es gebunden ist
  $effect(() => {
    if (videoEl) videoEl.volume = volume;
  });

  // Autoplay mit Ton kann der Browser ablehnen — dann stumm starten, aber die
  // gespeicherte ABSICHT nicht überschreiben (nächster Klick entstummt wieder).
  async function tryPlay(v: HTMLVideoElement) {
    try {
      await v.play();
    } catch {
      if (!v.muted) {
        v.muted = true;
        muted = true;
        void v.play().catch(() => {});
      }
    }
  }
  let isFullscreen = $state(false);
  // Controls-Sichtbarkeit: auf Touch gibt es kein :hover → per Tap/Bewegung einblenden
  let userActive = $state(true);
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  // Nur im Vollbild und in der laufenden Einbettung automatisch ausblenden —
  // im Fenstermodus der Live-Seite bleiben die Controls sichtbar. Offline bzw.
  // vor dem Klick-Start bleibt die Kanal-Leiste der Einbettung stehen: da gibt
  // es kein Bild, das sie verdecken könnte, und sie sagt, wessen Stream das ist.
  const autoHide = $derived(isFullscreen || (embed && live && started));
  function bumpActivity() {
    userActive = true;
    if (idleTimer) clearTimeout(idleTimer);
    // Mit der Fernbedienung braucht das Zielen länger als mit der Maus
    if (autoHide) idleTimer = setTimeout(() => (userActive = false), tv.active ? 5000 : 3000);
  }
  // Overlay/Controls-Sichtbarkeit: Fenstermodus = immer an; Vollbild/Embed =
  // folgt der Aktivität (nach 3 s Inaktivität aus, bei Maus/Touch wieder an).
  const controlsVisible = $derived(!autoHide || userActive);
  // Wechsel in den Ausblende-Modus (Embed: Stream geht live bzw. Klick-Start)
  // startet den Timer auch ohne Mausbewegung; zurück heißt dauerhaft sichtbar.
  $effect(() => {
    if (autoHide) {
      bumpActivity();
      return;
    }
    userActive = true;
    if (idleTimer) clearTimeout(idleTimer);
  });
  // Vollbild über eine EXTERNE Bühne (Player + Chat nebeneinander): dann darf der
  // Player nicht mehr sein 16:9-Kästchen sein, sondern füllt die Spalte.
  const stageFullscreen = $derived(isFullscreen && fullscreenTarget !== null);
  // Nach welchem Modus wurde zuletzt versucht (verhindert Endlos-Fallback)
  let triedHls = false;

  // Rechtsklick-Kontextmenü + „Statistiken für Nerds"
  let ctxOpen = $state(false);
  let ctxX = $state(0);
  let ctxY = $state(0);
  let statsOpen = $state(false);
  let statsRows = $state<{ label: string; value: string }[]>([]);
  let prevInbound: { bytes: number; ts: number } | null = null;

  // Zählt jeden Abbau: startHls() prüft nach dem (beim ersten Mal) langsamen
  // hls.js-Import, ob es noch gemeint ist — sonst fragte eine verwaiste Instanz
  // die Live-Playlist endlos weiter ab, obwohl der Player längst weg ist.
  let hlsGeneration = 0;

  function teardown() {
    hlsGeneration++;
    moqReader?.close();
    moqReader = null;
    whepCleanup?.();
    whepCleanup = null;
    pc = null;
    hls?.destroy();
    hls = null;
  }

  // ── MoQ (WebTransport + WebCodecs, aktuell Chromium) ─────────────────
  // Wird bevorzugt versucht, wenn der Browser es kann; scheitert der Aufbau
  // binnen 8 s, geht es nahtlos mit WHEP weiter. Nach erfolgreichem Subscribe
  // übernimmt der interne Retry des Readers (wie die MediaMTX-eigene Seite).
  const moqSupported =
    typeof WebTransport !== 'undefined' &&
    typeof VideoDecoder !== 'undefined' &&
    typeof AudioDecoder !== 'undefined';

  async function startMoq(): Promise<boolean> {
    const el = moqEl;
    if (!el || !moqUrl) return false;
    const Reader = (await import('#lib/moq/reader.js')).default;
    return new Promise((resolve) => {
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        moqReader?.close();
        moqReader = null;
        resolve(false);
      };
      const timeout = setTimeout(fail, 8000);
      moqReader = new Reader({
        fingerprintUrl: moqUrl.replace(/\/moq$/, '/fingerprint'),
        url: moqUrl,
        token: playbackToken ?? undefined,
        videoElement: el,
        onError: () => fail(), // nach dem Subscribe greift der interne Retry
        onSubscribed: () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          hasFrame = true;
          moqReader?.setVolume(volume);
          // Gespeicherte Stumm-Wahl durchsetzen: Chrome startet den
          // AudioContext bei hoher Media Engagement auch ohne Geste "running" —
          // ohne das mute() spielte nach dem Reload wieder Ton, obwohl der
          // Nutzer vorher gemutet hatte.
          if (wantMuted) moqReader?.mute();
          else moqReader?.unmute();
          resolve(true);
        },
        onAudioMuted: (m) => (muted = m),
      });
    });
  }

  /**
   * Kein HLS für diesen Stream: Der Server liefert `hlsUrl: null`, wenn per
   * WHIP gesendet wird und der Streamer den Fallback nicht erlaubt hat. Dann
   * ist HLS keine Rückfallebene, sondern ein um 5–10 s versetzter Stream —
   * lieber ein ehrlicher Fehler als ein Bild, das dem Chat hinterherläuft.
   */
  const hlsAvailable = $derived(hlsUrl !== null);
  // Grund für den Fehlerschirm: fehlt HLS, ist die Ursache erklärungsbedürftig
  // („dein Browser kann WHEP nicht"), sonst reicht „Verbindung fehlgeschlagen".
  let failReason = $state<'connection' | 'noFallback'>('connection');

  // ── Selbstheilung nach Abbrüchen ─────────────────────────────────────
  // Lief schon einmal Bild, ist ein späterer Abbruch fast immer vorübergehend:
  // Der Streamer wechselt das Netz, der Encoder verbindet neu, der Server hat
  // die Sitzung nach einem Widerruf neu geprüft. Dann still neu verbinden statt
  // „Verbindung fehlgeschlagen" — erst nach mehreren erfolglosen Versuchen
  // aufgeben (und nie, solange der Server `reconnecting` meldet). Scheitert
  // schon der ERSTE Aufbau, bleibt es beim bisherigen Verhalten: sofort
  // Fallback bzw. ehrlicher Fehler.
  const RECOVERY_DELAYS_MS = [1500, 3000, 5000, 8000, 10_000];
  let everPlayed = false;
  let recoveryAttempts = 0;
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let recovering = $state(false);

  function clearRecovery() {
    if (recoveryTimer) clearTimeout(recoveryTimer);
    recoveryTimer = null;
  }

  /** Abbruch nach erfolgreicher Wiedergabe: gestaffelt neu verbinden. */
  function scheduleRecovery(reason: 'connection' | 'noFallback'): boolean {
    if (!live || !started || (!everPlayed && !reconnecting)) return false;
    if (document.visibilityState !== 'visible') {
      // Im Hintergrund nicht pollen — beim Zurückkehren verbindet der
      // Sichtbarkeits-Wächter frisch
      teardown();
      reconnectOnReturn = true;
      return true;
    }
    const delay = RECOVERY_DELAYS_MS[Math.min(recoveryAttempts, RECOVERY_DELAYS_MS.length - 1)]!;
    if (recoveryAttempts >= RECOVERY_DELAYS_MS.length && !reconnecting) {
      recovering = false;
      failReason = reason;
      return false;
    }
    recoveryAttempts += 1;
    recovering = true;
    teardown();
    clearRecovery();
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      void connect();
    }, delay);
    return true;
  }

  /** Endgültig gescheitert — außer die Selbstheilung übernimmt. */
  function fail(reason: 'connection' | 'noFallback') {
    if (scheduleRecovery(reason)) return;
    recovering = false;
    failReason = reason;
    failed = true;
  }

  // Bild ist (wieder) da: Zähler zurück, der nächste Abbruch beginnt von vorn
  $effect(() => {
    if (!hasFrame) return;
    everPlayed = true;
    recoveryAttempts = 0;
    recovering = false;
  });

  /**
   * WHEP/MoQ ist gescheitert. Entweder auf HLS ausweichen — oder aufgeben,
   * wenn es für diesen Stream bewusst kein HLS gibt.
   */
  function fallbackOrFail() {
    if (triedHls) return;
    triedHls = true;
    teardown();
    if (!hlsAvailable) {
      fail('noFallback');
      return;
    }
    void startHls();
  }

  async function startHls() {
    const v = videoEl;
    if (!v || !hlsUrl) {
      fail(hlsAvailable ? 'connection' : 'noFallback');
      return;
    }
    mode = 'hls';
    const url = resolveUrl(hlsUrl);
    if (v.canPlayType('application/vnd.apple.mpegurl')) {
      // Natives HLS (iOS/Safari) kennt keinen Header-Hook. Bei geschützten
      // Streams bleibt deshalb nur der Umweg über hls.js — Safari-Desktop
      // unterstützt MSE, iOS fällt hier bewusst auf einen Fehler zurück
      // statt still einen 401 abzuspielen.
      if (!playbackToken) {
        v.src = url;
        void tryPlay(v);
        return;
      }
    }
    const generation = hlsGeneration;
    // Volle Variante, nicht loadHls(): MediaMTX liefert den Ton als eigene Spur
    // (EXT-X-MEDIA:TYPE=AUDIO) — mit hls.js/light liefe das Bild stumm
    const Hls = (await import('hls.js')).default;
    if (generation !== hlsGeneration || videoEl !== v) return; // inzwischen abgebaut
    if (!Hls.isSupported()) {
      fail('connection');
      return;
    }
    // Das Ticket muss an JEDER Anfrage hängen (Playlist UND jedes Segment) —
    // MediaMTX fragt seinen Auth-Hook für jede einzelne.
    const token = playbackToken;
    hls = new Hls({
      ...(token
        ? {
            xhrSetup: (xhr: XMLHttpRequest) => {
              xhr.setRequestHeader('Authorization', `Bearer ${token}`);
            },
          }
        : {}),
      lowLatencyMode: true,
      liveSyncDurationCount: 2,
      backBufferLength: 10,
    });
    hls.on(Hls.Events.ERROR, (_e, data) => {
      // Fatal heißt bei Live meist: Playlist weg (Streamer kurz offline) oder
      // Session von MediaMTX geschlossen — Selbstheilung vor Fehlerschirm
      if (data.fatal) fail('connection');
    });
    hls.loadSource(url);
    hls.attachMedia(v);
    void tryPlay(v);
  }

  // Reentrancy-Guard: Rückkehr aus dem Hintergrund feuert pageshow UND
  // visibilitychange — ohne Guard entstünden zwei parallele WHEP-Aufbauten
  // (der zweite überschriebe whepCleanup, die erste PC bliebe als Zombie).
  let connecting = false;
  // Die WebRTC-Verbindung ist im HINTERGRUND gestorben (Android kappt sie beim
  // Minimieren). Das ist kein Grund, WebRTC aufzugeben — beim Zurückkommen wird
  // frisch verbunden statt dauerhaft auf HLS zu hängen.
  let reconnectOnReturn = false;
  // Zählt jeden Abbau VON AUSSEN (Stream offline, Player ausgehängt). Ein
  // Aufbau, der gerade auf WHEP/MoQ wartet, bekäme davon sonst nichts mit: Die
  // fertige Sitzung landete NACH dem Abbau in `whepCleanup` — nach dem
  // Verlassen der Seite schloss sie niemand mehr (offene Verbindung, bei
  // MediaMTX weiter ein gezählter Zuschauer).
  let connectEpoch = 0;
  let destroyed = false;

  async function connect() {
    // `started`: Klick-zum-Abspielen — auch Tab-Rückkehr und Stillstands-
    // Wächter dürfen vorher keine Verbindung aufbauen.
    if (!live || connecting || !started || destroyed) return;
    connecting = true;
    const epoch = connectEpoch;
    clearRecovery();
    try {
      teardown();
      failed = false;
      failReason = 'connection';
      hasFrame = false;
      triedHls = false;
      reconnectOnReturn = false;
      // Gespeicherte Stumm-Wahl anwenden (tryPlay fällt bei Autoplay-Verbot
      // auf stumm zurück, ohne die Absicht zu überschreiben).
      if (videoEl) {
        videoEl.muted = wantMuted;
        muted = wantMuted;
      }
      // Bevorzugt WebRTC (bewährt, überall); MoQ als zweiter Versuch
      // (experimentell, Chromium), HLS als letzte Rückfallebene.
      if (whepUrl) {
        try {
          const { whepPlay } = await import('#lib/webrtc.ts');
          const res = await whepPlay(whepUrl, videoEl!, {
            token: playbackToken,
            onConnected: () => {
              if (videoEl) void tryPlay(videoEl);
            },
            onFailed: () => {
              // Unsichtbare Seite: Der Abbruch kommt vom Minimieren, nicht von
              // einer kaputten WebRTC-Strecke. Jetzt auf HLS zu wechseln würde
              // den Zuschauer nach dem Zurückkehren dauerhaft im Fallback
              // parken — stattdessen vormerken und dann neu verbinden.
              if (document.visibilityState !== 'visible') {
                reconnectOnReturn = true;
                return;
              }
              // ICE-Restart hat schon nicht geholfen (webrtc.ts): Die Sitzung
              // ist serverseitig weg. Lief WebRTC bereits, erst WebRTC neu
              // aufbauen — ein Wechsel auf HLS kostete 5–10 s Latenz für einen
              // Abbruch, der meist nach Sekunden vorbei ist.
              if (scheduleRecovery('connection')) return;
              fallbackOrFail();
            },
          });
          if (epoch !== connectEpoch) {
            res.close();
            return;
          }
          whepCleanup = res.close;
          pc = res.pc;
          mode = 'webrtc';
          return;
        } catch {
          // WHEP fehlgeschlagen → MoQ/HLS
        }
      }
      if (epoch !== connectEpoch) return;
      if (moqUrl && moqSupported) {
        mode = 'moq';
        const subscribed = await startMoq();
        if (epoch !== connectEpoch) {
          moqReader?.close();
          moqReader = null;
          return;
        }
        if (subscribed) return;
      }
      fallbackOrFail();
    } finally {
      connecting = false;
      // Inzwischen wieder live: Der Aufbau des Effekts ist oben an `connecting`
      // abgeprallt — jetzt nachholen
      if (epoch !== connectEpoch && !destroyed && live && started) void connect();
    }
  }

  // Nur bei echtem Quellwechsel (whep/hls/live) neu verbinden — NICHT bei jedem
  // 5-s-Status-Poll, der `stream` neu zuweist (Werte bleiben identisch).
  let activeSourceKey: string | null = null;
  $effect(() => {
    // Das Ticket gehört NICHT in den Schlüssel: es wird alle paar Minuten
    // erneuert, und ein Neuaufbau der Verbindung pro Erneuerung wäre ein
    // sichtbarer Aussetzer. hls.js liest es bei jeder Anfrage frisch aus der
    // Closure, WHEP braucht es nur beim Verbindungsaufbau.
    const key = live ? `${moqUrl ?? ''}|${whepUrl ?? ''}|${hlsUrl ?? ''}` : null;
    if (!live) {
      activeSourceKey = null;
      clearRecovery();
      recovering = false;
      everPlayed = false;
      recoveryAttempts = 0;
      connectEpoch++;
      teardown();
      return;
    }
    if (!videoEl) return; // warten, bis das <video> gebunden ist
    if (!started) return; // Klick-zum-Abspielen: noch keine Verbindung
    if (key === activeSourceKey) return; // Quelle unverändert → nicht neu verbinden
    activeSourceKey = key;
    void connect();
  });

  function toggleMute() {
    wantMuted = !muted;
    persistPrefs();
    if (mode === 'moq') {
      // `muted` wird über den onAudioMuted-Callback des Readers nachgezogen
      if (wantMuted) moqReader?.mute();
      else moqReader?.unmute();
      return;
    }
    const v = videoEl;
    if (!v) return;
    v.muted = wantMuted;
    muted = v.muted;
  }

  function onVolumeInput(event: Event) {
    setVolumeValue(Number((event.currentTarget as HTMLInputElement).value));
  }

  function setVolumeValue(value: number) {
    volume = value;
    wantMuted = value === 0;
    persistPrefs();
    if (mode === 'moq') {
      moqReader?.setVolume(value);
      if (wantMuted) moqReader?.mute();
      else if (muted) moqReader?.unmute();
      return;
    }
    const v = videoEl;
    if (!v) return;
    v.volume = value;
    v.muted = wantMuted;
  }

  // ── „Auf dem Fernseher abspielen" ────────────────────────────────────
  // Per Handy gestartet: sobald Bild da ist, ins Vollbild (wie der normale
  // Player beim ersten Abspielen) — vor dem Fernseher sitzt niemand mit der
  // Fernbedienung in der Hand, der erst OK drücken würde.
  // svelte-ignore state_referenced_locally
  let castFullscreenPending = tv.active && consumeCastAutoplay(castItem);
  $effect(() => {
    if (!castFullscreenPending || !hasFrame || isFullscreen) return;
    castFullscreenPending = false;
    setTvFullscreen(true);
  });

  $effect(() => {
    const item = castItem;
    if (!tv.active || !item) return;
    return registerCastPlayer({
      item,
      play: () => {
        started = true;
        if (videoEl && mode !== 'moq') void tryPlay(videoEl);
      },
      pause: () => {
        if (mode !== 'moq') videoEl?.pause();
      },
      seek: () => {},
      skip: () => {},
      setVolume: (value) => setVolumeValue(Math.min(1, Math.max(0, value))),
      setMuted: (value) => {
        if (value !== muted) toggleMute();
      },
      snapshot: () => {
        const paused = mode !== 'moq' && (!videoEl || videoEl.paused);
        return {
          status: !live || paused ? 'paused' : hasFrame ? 'playing' : 'buffering',
          currentTime: 0,
          duration: 0,
          volume,
          muted,
          canSeek: false,
          canNext: false,
          canPrevious: false,
        };
      },
    });
  });
  // Zustandswechsel melden, die nicht über ein <video>-Ereignis laufen (MoQ, Ende)
  $effect(() => {
    void live;
    void hasFrame;
    void muted;
    void mode;
    castPlayerChanged();
  });

  /** Was in den Vollbild geht: die Bühne der Seite, sonst der Player selbst. */
  function fsTarget(): HTMLElement | undefined {
    return fullscreenTarget ?? containerEl;
  }

  // Fernseher: Vollbild per CSS statt Fullscreen-API (Begründung in
  // Player.svelte) — die Bühne der Seite (Player + Chat) wird über
  // .mt-tv-fullscreen (app.css) fixiert, die Seite erfährt es wie sonst über
  // onFullscreenChange.
  let tvFull = false;
  function setTvFullscreen(on: boolean) {
    const target = fsTarget();
    if (!target) return;
    target.classList.toggle('mt-tv-fullscreen', on);
    tvFull = on;
    isFullscreen = on;
    onFullscreenChange?.(on);
    if (on) {
      bumpActivity();
    } else {
      userActive = true;
      if (idleTimer) clearTimeout(idleTimer);
      if (autoHide) bumpActivity();
    }
    containerEl?.focus({ preventScroll: true });
  }

  function toggleFullscreen() {
    if (tv.active) {
      setTvFullscreen(!isFullscreen);
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    // iPhone-Safari kennt kein Element-Fullscreen (requestFullscreen fehlt am
    // Container) → nativer Video-Vollbildmodus über webkitEnterFullscreen.
    const v = videoEl as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | undefined;
    const target = fsTarget();
    if (target && typeof target.requestFullscreen === 'function') {
      void target.requestFullscreen();
    } else if (v && typeof v.webkitEnterFullscreen === 'function') {
      v.webkitEnterFullscreen();
    }
  }

  function retry() {
    recoveryAttempts = 0;
    void connect();
  }

  // ── Rückkehr aus dem Hintergrund (v. a. iOS) ─────────────────────────
  // iOS friert Tab + WebRTC-Verbindung ein; MediaMTX räumt die WHEP-Session
  // derweil ab. Safari meldet danach oft nur 'disconnected' (oder gar nichts,
  // die PC bleibt scheinbar 'connected') — das Bild bleibt schwarz. Beim
  // Sichtbarwerden deshalb: weiterspielen anstoßen, toten Verbindungszustand
  // sofort neu aufbauen und ansonsten den Frame-Fortschritt prüfen — steht er,
  // wird komplett neu verbunden (WebRTC zuerst, HLS-Fallback wie beim Start).
  let healthTimer: ReturnType<typeof setTimeout> | null = null;
  function checkAliveAndReconnect() {
    // MoQ heilt sich über den internen Retry des Readers selbst
    if (mode === 'moq') return;
    if (!live || !videoEl || document.visibilityState !== 'visible') return;
    const v = videoEl;
    void tryPlay(v);
    // Im Hintergrund abgerissen ⇒ komplett neu aufbauen (beginnt wieder mit WebRTC)
    if (reconnectOnReturn) {
      reconnectOnReturn = false;
      void connect();
      return;
    }
    if (mode === 'webrtc') {
      const state = pc?.connectionState;
      if (!pc || state === 'failed' || state === 'closed' || state === 'disconnected') {
        void connect();
        return;
      }
    }
    const before = v.currentTime;
    if (healthTimer) clearTimeout(healthTimer);
    healthTimer = setTimeout(() => {
      healthTimer = null;
      if (!live || !videoEl || document.visibilityState !== 'visible') return;
      // currentTime läuft bei WebRTC UND (nativem) HLS nur weiter, wenn
      // wirklich Frames ankommen — eingefroren ⇒ Verbindung neu aufbauen
      if (videoEl.currentTime === before) void connect();
    }, 1500);
  }

  /**
   * Dauer-Wächter gegen eingefrorene Wiedergabe.
   *
   * `checkAliveAndReconnect` greift nur beim Zurückkehren in den Tab — friert
   * das Bild WÄHREND des Zuschauens ein (WHEP-Strecke tot ohne Statuswechsel,
   * MediaMTX hat die Session abgeräumt, HLS-Playlist steht), passierte bisher
   * gar nichts: Der Zuschauer sah ein Standbild und musste selbst neu laden.
   *
   * `currentTime` läuft bei WebRTC UND HLS nur weiter, wenn wirklich Frames
   * ankommen — steht er über zwei Runden, wird komplett neu verbunden. Der
   * Neuaufbau beginnt wieder mit WebRTC (connect setzt triedHls zurück), ein
   * einmaliger HLS-Fallback bleibt also nicht für immer kleben.
   */
  const STALL_TICK_MS = 5000;
  $effect(() => {
    if (!live) return;
    let lastTime = -1;
    let strikes = 0;
    const timer = setInterval(() => {
      if (mode === 'moq') return; // kein <video> — der Reader überwacht sich selbst
      const v = videoEl;
      if (!v || document.visibilityState !== 'visible') return; // Hintergrund: Chromium hält an
      // Bewusst pausiert oder noch im Verbindungsaufbau ⇒ kein Stillstand
      if (v.paused || !hasFrame || connecting) {
        strikes = 0;
        lastTime = -1;
        return;
      }
      if (v.currentTime === lastTime) {
        strikes += 1;
        if (strikes >= 2) {
          strikes = 0;
          lastTime = -1;
          void connect();
        }
        return;
      }
      strikes = 0;
      lastTime = v.currentTime;
    }, STALL_TICK_MS);
    return () => clearInterval(timer);
  });

  // ── Rechtsklick-Kontextmenü ──────────────────────────────────────────
  function onContextMenu(event: MouseEvent) {
    event.preventDefault();
    const c = containerEl;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const menuW = 220;
    const menuH = 80;
    let x = event.clientX - rect.left;
    let y = event.clientY - rect.top;
    if (x + menuW > rect.width) x = Math.max(4, x - menuW);
    if (y + menuH > rect.height) y = Math.max(4, y - menuH);
    ctxX = x;
    ctxY = y;
    ctxOpen = true;
  }

  function onDocumentClick(event: MouseEvent) {
    if (ctxOpen && ctxEl && !ctxEl.contains(event.target as Node)) ctxOpen = false;
  }
  // Zurück-Taste (Fernbedienung) schließt das Menü (wie im normalen Player)
  $effect(() => {
    if (ctxOpen) return registerDismiss(() => (ctxOpen = false));
  });

  // ── Statistiken für Nerds (client-seitige Wiedergabe-Metadaten) ──────
  async function updateStats() {
    const v = videoEl;
    if (!v) return;
    const rows: { label: string; value: string }[] = [];
    rows.push({
      label: t('live.statsMode'),
      value: mode === 'moq' ? 'MoQ (WebTransport)' : mode === 'webrtc' ? 'WebRTC (WHEP)' : 'HLS',
    });
    // MoQ rendert in ein Canvas — Auflösung kommt von dessen Bitmap-Maßen
    const moqCanvas = mode === 'moq' ? moqEl?.querySelector('canvas') : null;
    rows.push({
      label: t('live.statsResolution'),
      value: moqCanvas?.width
        ? `${moqCanvas.width}×${moqCanvas.height}`
        : v.videoWidth
          ? `${v.videoWidth}×${v.videoHeight}`
          : '—',
    });

    if (mode === 'webrtc' && pc) {
      const reports = await pc.getStats();
      let bytes = 0;
      let ts = 0;
      let fps = 0;
      let jitter = 0;
      let lost = 0;
      let codecId = '';
      const codecs: Record<string, string> = {};
      reports.forEach((report) => {
        const r = report as unknown as Record<string, unknown>;
        if (r.type === 'codec') {
          codecs[r.id as string] = String(r.mimeType ?? '').replace('video/', '');
        }
        if (r.type === 'inbound-rtp' && r.kind === 'video') {
          bytes = (r.bytesReceived as number) ?? 0;
          ts = (r.timestamp as number) ?? 0;
          fps = (r.framesPerSecond as number) ?? 0;
          jitter = (r.jitter as number) ?? 0;
          lost = (r.packetsLost as number) ?? 0;
          codecId = (r.codecId as string) ?? '';
        }
      });
      let kbps = 0;
      if (prevInbound && ts > prevInbound.ts) {
        kbps = ((bytes - prevInbound.bytes) * 8) / ((ts - prevInbound.ts) / 1000) / 1000;
      }
      prevInbound = { bytes, ts };
      rows.push({ label: t('live.statsCodec'), value: codecs[codecId] ?? '—' });
      rows.push({
        label: t('live.statsBitrate'),
        value: kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbit/s` : `${Math.round(kbps)} kbit/s`,
      });
      rows.push({ label: t('live.statsFps'), value: String(Math.round(fps)) });
      rows.push({ label: t('live.statsPacketLoss'), value: String(lost) });
      rows.push({ label: t('live.statsJitter'), value: `${Math.round(jitter * 1000)} ms` });
    } else if (mode === 'hls') {
      let buffer = 0;
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.buffered.start(i) <= v.currentTime && v.currentTime <= v.buffered.end(i)) {
          buffer = v.buffered.end(i) - v.currentTime;
        }
      }
      rows.push({ label: t('live.statsBuffer'), value: `${buffer.toFixed(1)} s` });
      if (hls) {
        rows.push({
          label: t('live.statsBandwidth'),
          value: `${(hls.bandwidthEstimate / 1_000_000).toFixed(1)} Mbit/s`,
        });
      }
    }

    const quality = v.getVideoPlaybackQuality?.();
    if (quality) {
      rows.push({
        label: t('live.statsDroppedFrames'),
        value: `${quality.droppedVideoFrames} / ${quality.totalVideoFrames}`,
      });
    }
    rows.push({ label: t('live.statsViewers'), value: formatViews(viewers) });
    if (uptime) rows.push({ label: t('live.statsUptime'), value: uptime });
    statsRows = rows;
  }

  $effect(() => {
    if (!statsOpen) return;
    void updateStats();
    const timer = setInterval(() => void updateStats(), 1000);
    return () => clearInterval(timer);
  });

  // Im Vollbild bleibt die Fokus-Navigation auf der Bühne (sonst wanderte sie
  // zu den verdeckten Elementen der Seite), und „Zurück" beendet es zuerst.
  $effect(() => {
    const el = fsTarget();
    if (!isFullscreen || !el) return;
    el.setAttribute('data-tv-trap', '');
    const unregister = registerDismiss(() => {
      if (tvFull) setTvFullscreen(false);
      else if (document.fullscreenElement) void document.exitFullscreen();
    });
    return () => {
      el.removeAttribute('data-tv-trap');
      unregister();
    };
  });

  // Fernbedienung: In der Seitenansicht ist der Player eine Kachel — OK öffnet
  // das Vollbild. Im Vollbild holen OK und ↑/↓ die Steuerleiste; aus ihr führt
  // ↓ zurück aufs Bild.
  let firstControlEl: HTMLButtonElement | undefined = $state();
  function onKeydown(event: KeyboardEvent) {
    if (!tv.active) return;
    const target = event.target as HTMLElement;
    const onSurface = target === containerEl;
    bumpActivity();
    if (!isFullscreen) {
      if (onSurface && event.key === 'Enter' && live) {
        event.preventDefault();
        setTvFullscreen(true);
      }
      return;
    }
    if (onSurface && ['Enter', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      requestAnimationFrame(() => firstControlEl?.focus({ preventScroll: true }));
      return;
    }
    if (event.key === 'ArrowDown' && target.closest('[data-controls-row]')) {
      event.preventDefault();
      containerEl?.focus({ preventScroll: true });
    }
  }

  // Blendet sich die Steuerleiste aus, während ein Knopf darin fokussiert ist,
  // zurück aufs Bild — OK löste sonst einen unsichtbaren Knopf aus.
  $effect(() => {
    if (!tv.active || controlsVisible) return;
    const active = document.activeElement;
    if (containerEl && active instanceof HTMLElement && active !== containerEl) {
      if (containerEl.contains(active)) containerEl.focus({ preventScroll: true });
    }
  });

  onMount(() => {
    const onFs = () => {
      isFullscreen = !!document.fullscreenElement && document.fullscreenElement === fsTarget();
      onFullscreenChange?.(isFullscreen);
      if (isFullscreen) {
        bumpActivity(); // Vollbild: 3-s-Auto-Ausblende-Timer starten
      } else {
        userActive = true; // Fenstermodus: Controls dauerhaft sichtbar
        if (idleTimer) clearTimeout(idleTimer);
        if (autoHide) bumpActivity(); // laufende Einbettung blendet weiter aus
      }
    };
    document.addEventListener('fullscreenchange', onFs);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkAliveAndReconnect();
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Safari-Back-Forward-Cache: Seite kommt ohne visibilitychange zurück
    const onPageShow = () => checkAliveAndReconnect();
    window.addEventListener('pageshow', onPageShow);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      if (healthTimer) clearTimeout(healthTimer);
      if (idleTimer) clearTimeout(idleTimer);
      clearRecovery();
      destroyed = true;
      connectEpoch++;
      teardown();
    };
  });
</script>

<svelte:document onclick={onDocumentClick} />

<!-- Fokussierbar nur auf dem Fernseher: dort ist der Player per Fernbedienung
     eine Kachel (OK = Vollbild), wie Player/ShortPlayer mit role=application -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  bind:this={containerEl}
  role="application"
  aria-label={t('live.playerAria')}
  tabindex={tv.active ? 0 : undefined}
  data-tv-autofocus={tv.active && !embed ? '' : undefined}
  onkeydown={onKeydown}
  oncontextmenu={onContextMenu}
  onpointermove={bumpActivity}
  onpointerdown={bumpActivity}
  onpointerleave={(e) => {
    // Nur echtes Maus-Verlassen blendet sofort aus. Touch „verlässt" die Fläche
    // nach JEDEM Tap (Pointer-Events-Spec) — sonst verschwänden die gerade
    // eingeblendeten Controls, bevor der Tap sie trifft (siehe Player.svelte).
    if (e.pointerType === 'touch') return;
    if (autoHide && !isFullscreen) {
      if (idleTimer) clearTimeout(idleTimer);
      userActive = false;
    }
  }}
  class="theme-dark group relative w-full overflow-hidden bg-black {stageFullscreen || embed
    ? 'h-full'
    : 'aspect-video rounded-2xl'} {autoHide && !userActive ? 'cursor-none' : ''}"
>
  <video
    bind:this={videoEl}
    playsinline
    autoplay
    {muted}
    onloadeddata={() => (hasFrame = true)}
    onplaying={() => {
      hasFrame = true;
      castPlayerChanged();
    }}
    onpause={castPlayerChanged}
    onvolumechange={() => {
      if (videoEl) {
        volume = videoEl.volume;
        muted = videoEl.muted;
      }
      castPlayerChanged();
    }}
    class="h-full w-full object-contain"
    class:hidden={!live}
  ></video>

  <!-- MoQ-Bühne: der Reader hängt hier sein Canvas ein (WebGL2/2D) -->
  <div
    bind:this={moqEl}
    class="moq-stage absolute inset-0"
    class:hidden={mode !== 'moq' || !live}
  ></div>

  {#if !live}
    <!-- Offline-Zustand (solides Schwarz — verdeckt den nativen Play-Placeholder des Browsers) -->
    <div
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black text-center text-zinc-300"
    >
      <svg
        class="h-12 w-12 text-zinc-500"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
      >
        <rect x="2.5" y="6" width="19" height="12" rx="2" />
        <path stroke-linecap="round" d="m3 3 18 18" />
      </svg>
      <p class="font-semibold">{t('live.offlineTitle')}</p>
      <p class="text-sm text-zinc-500">{t('live.offlineHint')}</p>
    </div>
  {:else if !started}
    <!-- Klick-zum-Abspielen (Embed ?autoplay=0): Standbild bzw. Avatar mit
         Startknopf. Erst der Klick baut die Verbindung auf. -->
    <button
      type="button"
      onclick={() => {
        // Der Klick ist eine Nutzergeste — wer bewusst startet, will Ton
        // (wie bei YouTube). Die gespeicherte Wahl bleibt unberührt.
        wantMuted = false;
        started = true;
      }}
      class="absolute inset-0 z-10 flex items-center justify-center bg-black"
      aria-label={t('live.play')}
    >
      {#if poster && posterOk}
        <img src={resolveUrl(poster)} alt="" class="absolute inset-0 h-full w-full object-cover" />
        <span class="absolute inset-0 bg-black/30"></span>
      {:else if channelAvatarUrl}
        <span
          class="from-surface-3 to-surface-2 absolute inset-0 flex items-center justify-center bg-gradient-to-br"
        >
          <img
            src={resolveUrl(channelAvatarUrl)}
            alt=""
            class="h-24 w-24 rounded-full object-cover opacity-60 ring-2 ring-white/10"
          />
        </span>
      {/if}
      <span
        class="relative flex h-16 w-16 items-center justify-center rounded-full bg-red-600 text-white shadow-lg transition-transform hover:scale-105"
      >
        <svg class="ml-1 h-7 w-7" viewBox="0 0 24 24" fill="currentColor">
          <path
            d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11.14-6.86a1 1 0 0 0 0-1.72L9.5 4.28A1 1 0 0 0 8 5.14z"
          />
        </svg>
      </span>
    </button>
  {:else if failed}
    <div
      class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 px-6 text-center"
    >
      <p class="font-semibold text-white">{t('live.connectionFailed')}</p>
      {#if failReason === 'noFallback'}
        <p class="max-w-md text-sm text-zinc-300">{t('live.hlsFallbackDisabled')}</p>
      {/if}
      <button
        onclick={retry}
        class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white"
      >
        {t('live.retry')}
      </button>
    </div>
  {:else if !hasFrame}
    <!-- Eigener Loader bis zum ersten Frame — deckt den nativen Video-Placeholder des Browsers
         vollständig ab (solider Hintergrund, optional das Stream-Thumbnail). -->
    <div class="absolute inset-0 bg-black">
      {#if poster && posterOk}
        <!-- Stream-Thumbnail als Hintergrund; leichte Abdunklung für Spinner-Kontrast -->
        <img src={resolveUrl(poster)} alt="" class="h-full w-full object-cover" />
        <div class="absolute inset-0 bg-black/40"></div>
      {:else}
        <!-- Placeholder wie auf den Live-Karten: Avatar mittig auf dunklem Verlauf -->
        <div
          class="from-surface-3 to-surface-2 absolute inset-0 flex items-center justify-center bg-gradient-to-br"
        >
          {#if channelAvatarUrl}
            <img
              src={resolveUrl(channelAvatarUrl)}
              alt=""
              class="h-24 w-24 rounded-full object-cover opacity-90 ring-2 ring-white/10"
            />
          {:else if channelName}
            <span
              class="from-accent flex h-24 w-24 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-3xl font-bold text-white"
            >
              {channelName.slice(0, 1).toUpperCase()}
            </span>
          {/if}
        </div>
      {/if}
      <div
        class="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <div
          class="h-10 w-10 animate-spin rounded-full border-2 border-white/20 border-t-white"
        ></div>
        {#if reconnecting}
          <p class="text-sm font-medium text-white" role="status">
            {t('live.streamerReconnecting')}
          </p>
        {:else if recovering}
          <p class="text-sm font-medium text-white" role="status">{t('live.reconnecting')}</p>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Vollbild-Overlay (Twitch-Stil): Kanal, Titel und Kategorie stehen im
       Vollbild sonst nirgends — die Metadaten der Seite sind dann ausgeblendet.
       Nur im Vollbild, damit es im Fenstermodus nichts doppelt. -->
  {#if (isFullscreen || embed) && (channelName || streamTitle)}
    <!-- In der Einbettung steht die Leiste auch offline im Bild (dort ohne
         Zuschauerzeile) und führt per Klick auf die Live-Seite der Instanz —
         in einem NEUEN Tab, der iframe der fremden Seite bleibt, wie er ist.
         Klickbar NUR, solange sichtbar, und nur so breit wie ihr Inhalt: ein
         unsichtbarer Link über die volle Breite fing sonst jeden Tipp ab, mit
         dem man die Bedienung einblenden will. -->
    <div
      class="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/80 to-transparent px-4 pt-3 pb-10 transition-opacity {controlsVisible
        ? 'opacity-100'
        : 'opacity-0'}"
    >
      <svelte:element
        this={embed && channelHandle ? 'a' : 'div'}
        href={embed && channelHandle ? `/live/@${channelHandle}` : undefined}
        target={embed && channelHandle ? '_blank' : undefined}
        rel={embed && channelHandle ? 'noopener' : undefined}
        class="items-start gap-3 {embed && channelHandle
          ? `group/info inline-flex max-w-full ${controlsVisible ? 'pointer-events-auto' : ''}`
          : 'flex'}"
      >
        {#if channelAvatarUrl}
          <img
            src={resolveUrl(channelAvatarUrl)}
            alt=""
            class="h-10 w-10 shrink-0 rounded-full object-cover {live ? 'ring-2 ring-red-500' : ''}"
          />
        {:else if channelName}
          <span
            class="from-accent flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 font-bold text-white {live
              ? 'ring-2 ring-red-500'
              : ''}"
          >
            {channelName.slice(0, 1).toUpperCase()}
          </span>
        {/if}
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-semibold text-white group-hover/info:underline">
            {channelName}{#if channelHandle}<span class="ml-1 font-normal text-white/60"
                >@{channelHandle}</span
              >{/if}
          </p>
          {#if streamTitle}
            <p class="truncate text-sm text-white/85">{streamTitle}</p>
          {/if}
          {#if live}
            <p class="mt-0.5 truncate text-xs text-white/60">
              {#if category}{t('live.playingCategory', {
                  category,
                  count: formatViews(viewers),
                })}{:else}{t('live.viewersCount', { count: formatViews(viewers) })}{/if}
              {#if uptime}<span class="ml-2 tabular-nums">{uptime}</span>{/if}
            </p>
          {/if}
        </div>
      </svelte:element>
    </div>
  {/if}

  <!-- LIVE-Marke: NUR im Fenstermodus. Im Vollbild steht alles bereits in der
       Info-Leiste oben — ein zweiter Streifen darunter wäre dieselbe Aussage
       ein zweites Mal. -->
  {#if live && !isFullscreen && !embed}
    <div
      class="pointer-events-none absolute top-3 left-3 z-20 flex items-center gap-2 transition-opacity {controlsVisible
        ? 'opacity-100'
        : 'opacity-0'}"
    >
      <span
        class="flex items-center gap-1.5 rounded-md bg-red-600 px-2 py-1 text-xs font-bold tracking-wide text-white uppercase"
      >
        <span class="live-pulse h-1.5 w-1.5 rounded-full bg-white"></span>
        {t('nav.live')}
      </span>
      {#if mode === 'hls'}
        <span class="rounded-md bg-black/60 px-2 py-1 text-[10px] font-medium text-amber-300">
          {t('live.hlsFallback')}
        </span>
      {/if}
    </div>
  {/if}

  <!-- Statistiken für Nerds -->
  {#if statsOpen}
    <div
      class="absolute top-3 right-3 z-30 max-w-xs rounded-lg bg-black/85 p-3 font-mono text-[11px] text-zinc-200 backdrop-blur"
    >
      <div class="mb-1.5 flex items-center justify-between gap-4">
        <span class="font-semibold text-white">{t('live.statsTitle')}</span>
        <button
          onclick={() => (statsOpen = false)}
          class="rounded p-0.5 hover:bg-white/10"
          aria-label={t('live.statsClose')}
        >
          <svg
            class="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <dl class="space-y-0.5">
        {#each statsRows as row (row.label)}
          <div class="flex justify-between gap-4">
            <dt class="text-zinc-400">{row.label}</dt>
            <dd class="tabular-nums">{row.value}</dd>
          </div>
        {/each}
      </dl>
    </div>
  {/if}

  <!-- Rechtsklick-Kontextmenü -->
  {#if ctxOpen}
    <div
      bind:this={ctxEl}
      class="border-line bg-surface-2/95 absolute z-40 w-56 rounded-xl border py-1.5 text-sm shadow-xl backdrop-blur"
      style="left: {ctxX}px; top: {ctxY}px;"
    >
      <button
        onclick={() => {
          statsOpen = !statsOpen;
          ctxOpen = false;
        }}
        class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-1.5 text-left"
      >
        <svg
          class="h-4 w-4 shrink-0 text-zinc-400"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path stroke-linecap="round" d="M4 19V10M9 19V5M14 19v-7M19 19v-4" />
        </svg>
        {statsOpen ? t('live.statsHide') : t('live.statsForNerds')}
      </button>
    </div>
  {/if}

  <!-- Steuerleiste -->
  {#if live}
    <div
      data-controls-row
      data-tv-skip={tv.active && !isFullscreen ? '' : undefined}
      class="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/70 to-transparent px-3 pt-10 pb-2 transition-opacity {controlsVisible
        ? 'opacity-100'
        : 'pointer-events-none opacity-0'}"
    >
      <button
        bind:this={firstControlEl}
        onclick={toggleMute}
        class="rounded-md p-1.5 text-white hover:bg-white/10"
        aria-label={muted ? t('live.unmute') : t('live.mute')}
      >
        {#if muted || volume === 0}
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linejoin="round" d="M11 5 6 9H3v6h3l5 4z" />
            <path stroke-linecap="round" d="m16 9 5 6m0-6-5 6" />
          </svg>
        {:else}
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linejoin="round" d="M11 5 6 9H3v6h3l5 4z" />
            <path stroke-linecap="round" d="M15.5 8.5a5 5 0 0 1 0 7" />
            <path stroke-linecap="round" d="M18.5 6a9 9 0 0 1 0 12" />
          </svg>
        {/if}
      </button>
      <input
        type="range"
        min="0"
        max="1"
        step="0.05"
        value={muted ? 0 : volume}
        oninput={onVolumeInput}
        data-tv-hide
        class="accent-accent hidden h-1 w-20 cursor-pointer sm:block"
        aria-label={t('live.volume')}
      />
      {#if embed && mode === 'hls'}
        <!-- Die Marke oben links entfällt im Embed (sie verdeckte die
             Kanal-Leiste) — der Fallback-Hinweis steht deshalb hier. Eine
             eigene LIVE-Marke braucht es nicht: roter Avatar-Ring und
             Zuschauerzeile oben sagen es schon. -->
        <span class="rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-medium text-amber-300">
          {t('live.hlsFallback')}
        </span>
      {/if}
      <span class="ml-auto"></span>
      {#if embed && channelHandle}
        <!-- Herkunft sichtbar machen (wie „Auf YouTube ansehen") -->
        <a
          href="/live/@{channelHandle}"
          target="_blank"
          rel="noopener"
          class="hidden truncate rounded-md px-2 py-1 text-xs font-semibold text-white/90 hover:bg-white/10 hover:text-white min-[360px]:block"
        >
          {t('embed.watchOn', { instance: instanceName() })}
        </a>
      {/if}
      {#if chatAvailable && isFullscreen}
        <button
          onclick={() => onToggleChat?.(!chatVisible)}
          class="rounded-md p-1.5 text-white hover:bg-white/10"
          aria-label={chatVisible ? t('live.hideChat') : t('live.showChat')}
          title={chatVisible ? t('live.hideChat') : t('live.showChat')}
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H9l-4 3v-4.2A7.5 7.5 0 0 1 12.5 4 7.5 7.5 0 0 1 20 11.5z"
            />
            {#if !chatVisible}
              <path stroke-linecap="round" d="M4 4l16 16" />
            {/if}
          </svg>
        </button>
      {/if}
      <button
        onclick={toggleFullscreen}
        class="rounded-md p-1.5 text-white hover:bg-white/10"
        aria-label={isFullscreen ? t('live.exitFullscreen') : t('live.fullscreen')}
      >
        {#if isFullscreen}
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M9 4v4a1 1 0 0 1-1 1H4" />
            <path stroke-linecap="round" d="M4 15h4a1 1 0 0 1 1 1v4" />
            <path stroke-linecap="round" d="M15 20v-4a1 1 0 0 1 1-1h4" />
            <path stroke-linecap="round" d="M20 9h-4a1 1 0 0 1-1-1V4" />
          </svg>
        {:else}
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M4 9V5a1 1 0 0 1 1-1h4" />
            <path stroke-linecap="round" d="M15 4h4a1 1 0 0 1 1 1v4" />
            <path stroke-linecap="round" d="M20 15v4a1 1 0 0 1-1 1h-4" />
            <path stroke-linecap="round" d="M9 20H5a1 1 0 0 1-1-1v-4" />
          </svg>
        {/if}
      </button>
    </div>
  {/if}
</div>

<style>
  /* Das Canvas des MoQ-Readers füllt die Bühne wie das <video> (Letterboxing) */
  .moq-stage :global(canvas) {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
</style>
