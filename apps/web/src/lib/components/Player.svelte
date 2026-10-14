<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { Snippet } from 'svelte';
  import type HlsType from 'hls.js';
  import { loadHls } from '#lib/hls.ts';
  import { playerPrefs, setAutoplay } from '#lib/playerPrefs.svelte.ts';
  import { apiFetch, hlsAuthConfig, isApp } from '#lib/api.ts';
  import { formatDuration } from '#lib/format.ts';
  import { isIOS } from '#lib/platform.ts';
  import {
    ensureNotificationPermission,
    lockLandscape,
    nativeMediaSession,
    nativeSetBackgroundPlayback,
    nativeSetPip,
    setImmersive,
    unlockOrientation,
  } from '#lib/native.ts';
  import { beforeNavigate } from '$app/navigation';
  import { chapterAt, type Chapter } from '#lib/chapters.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { miniAdopt, miniHolds, miniTakeOver } from '#lib/miniplayer.svelte.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import type { CastItemRef } from '@meshtube/shared';
  import {
    castPlaybackFailed,
    castPlayerChanged,
    castWantsAutoAdvance,
    consumeCastAutoplay,
    registerCastPlayer,
  } from '#lib/cast/receiver.svelte.ts';
  import CastButton from '#lib/components/CastButton.svelte';
  import { partyPlayerEvent, registerPartyPlayer } from '#lib/party/party.svelte.ts';

  let {
    src,
    fallbackSrc = null,
    onSourceFailed,
    poster = null,
    onFirstPlay,
    onReport,
    onEnded,
    onNext,
    onPrevious,
    hasNext = false,
    hasPrevious = false,
    theater = $bindable(false),
    showTheaterButton = true,
    portrait = false,
    fill = false,
    mediaSession = true,
    resumeKey = null,
    title = null,
    channelName = null,
    channelHandle = null,
    artworkUrl = null,
    trackProgress = false,
    resumeFrom = null,
    fullscreenActions,
    paused = false,
    currentTime = $bindable(0),
    chapters = [],
    captions = [],
    compact = false,
    tvPrimary = false,
    castItem = null,
    partyVideoId = null,
  }: {
    src: string;
    /**
     * Ausweichquelle für föderierte Videos: Scheitert der Direktabruf bei der
     * fremden Instanz (kaputte CORS-Header, Hotlink-Schutz, http unter https),
     * wird EINMAL auf diese URL umgeschaltet — den Proxy der eigenen Instanz.
     */
    fallbackSrc?: string | null;
    /** Wird beim Umschalten gerufen: meldet der Instanz, dass die Quelle klemmt */
    onSourceFailed?: () => void;
    poster?: string | null;
    onFirstPlay?: () => void;
    /** „Melden" aus dem Kontextmenü — öffnet den Report-Dialog der Elternseite */
    onReport?: () => void;
    /** Video zu Ende gespielt — wird nur bei aktivem Autoplay aufgerufen (nächstes Video) */
    onEnded?: () => void;
    /** Zum nächsten Video springen (⏭ + MediaSession nexttrack) */
    onNext?: () => void;
    /** Zum vorherigen Video springen (⏮ + MediaSession previoustrack) */
    onPrevious?: () => void;
    /** Steuert Sichtbarkeit/Aktivierung der Vor-/Zurück-Buttons */
    hasNext?: boolean;
    hasPrevious?: boolean;
    theater?: boolean;
    showTheaterButton?: boolean;
    /** Hochformat-Videos (Shorts) im 9:16-Rahmen statt 16:9 anzeigen */
    portrait?: boolean;
    /**
     * Fläche vollständig ausfüllen statt ein eigenes Seitenverhältnis zu
     * erzwingen — für das Embed-<iframe>, dessen Maße der Einbetter vorgibt
     * (oEmbed). Ohne das rahmt sich der Player im iframe selbst ein: das Video
     * schrumpft in die Mitte und die Steuerleiste sitzt irgendwo im Nichts.
     */
    fill?: boolean;
    /**
     * System-Wiedergabesteuerung anmelden (Media-Notification/Lockscreen in der
     * App, Media-Hub im Browser). Aus bei Shorts und in Vorschau-/Werkzeug-
     * Flächen: dort ist die Benachrichtigung nur Störung, und ein Short läuft
     * ohnehin in Endlosschleife.
     */
    mediaSession?: boolean;
    /** Video-ID zum Merken der Wiedergabeposition (localStorage) */
    resumeKey?: string | null;
    /** MediaSession-Metadaten (Media-Notification, Lockscreen-Steuerung) */
    title?: string | null;
    channelName?: string | null;
    /** Kanal-Handle für den Kanal-Link im Vollbild-Overlay */
    channelHandle?: string | null;
    /** Bereits aufgelöste (absolute bzw. Web-relative) Artwork-URL */
    artworkUrl?: string | null;
    /** Wiedergabe-Fortschritt serverseitig speichern (sitzungsübergreifend). Nur Videos! */
    trackProgress?: boolean;
    /** Startposition vom Server (Sekunden) — hat Vorrang vor localStorage, aber nicht vor ?t= */
    resumeFrom?: number | null;
    /** Aktionsleiste (Like/Speichern/Teilen …) fürs Vollbild — von der Elternseite */
    fullscreenActions?: Snippet;
    /** Externe Pause (z. B. offener Dialog): pausiert und setzt bei Freigabe fort */
    paused?: boolean;
    /** Aktuelle Wiedergabezeit (Sekunden) — bindbar, z. B. fürs Teilen mit ?t= */
    currentTime?: number;
    /** Kapitel (sortiert): Marker auf der Zeitleiste + Name im Seek-Tooltip */
    chapters?: Chapter[];
    /** Untertitel-Spuren (WebVTT); URLs bereits aufgelöst wie src/poster */
    captions?: { lang: string; label: string; url: string }[];
    /** Schmale Einbettung (z. B. Studio-Vorschaukarte): ±10s, Volume-Slider
     * und Miniplayer-Button ausblenden, damit die Leiste nicht abschneidet */
    compact?: boolean;
    /**
     * Hauptplayer der Seite (Watch): Auf dem Fernseher geht er beim ersten
     * Abspielen ins Vollbild (wie YouTube) und hört auf die Medientasten der
     * Fernbedienung. Nie für Vorschau-Player — die Tasten liefen sonst doppelt.
     */
    tvPrimary?: boolean;
    /**
     * Was dieser Player zeigt („Auf dem Fernseher abspielen"): Auf dem
     * Fernseher meldet er sich damit als steuerbar an, am Handy bekommt die
     * Steuerleiste den Cast-Knopf. null = weder noch (Vorschau, Studio).
     */
    castItem?: CastItemRef | null;
    /**
     * Dieses Video läuft in einer Watch Party (#lib/party): Die Party bestimmt
     * Start, Position, Pause und Tempo — Autostart und gemerkte Position
     * entfallen, Bedienungen gehen als Befehle an die Party.
     */
    partyVideoId?: string | null;
  } = $props();

  const VOLUME_STORAGE = 'mt_player_volume';
  const POSITION_PREFIX = 'mt_pos_';

  // Autoplay „nächstes Video" — zentrale Nutzer-Einstellung (playerPrefs), auch in
  // den Einstellungen umschaltbar; hier nur der Player-interne Menü-Toggle.
  function toggleAutoplay(): void {
    setAutoplay(!playerPrefs.autoplayNext);
  }

  // Wiedergabe-Fortschritt sitzungsübergreifend auf dem Server speichern
  // (nur echte Videos, keine Shorts — Elternseite setzt trackProgress).
  let lastServerProgress = 0;
  function progressBody(): string | null {
    const v = videoEl;
    if (!trackProgress || !resumeKey || !v) return null;
    const position = Math.floor(v.currentTime);
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? Math.floor(v.duration) : null;
    return JSON.stringify({ position, duration: dur });
  }

  function pushServerProgress(force = false): void {
    if (!force && Date.now() - lastServerProgress < 10_000) return;
    const body = progressBody();
    if (!body) return;
    lastServerProgress = Date.now();
    void apiFetch(`/api/v1/videos/${resumeKey}/progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }).catch(() => {
      /* offline / nicht eingeloggt → egal */
    });
  }

  // Beim harten Verlassen (F5, Tab schließen, externer Link) den letzten Stand
  // zuverlässig sichern: normales fetch wird beim Unload abgebrochen. Web →
  // sendBeacon (Cookie-Auth reist mit), App → keepalive-fetch (Bearer via apiFetch).
  function flushServerProgress(): void {
    const body = progressBody();
    if (!body) return;
    lastServerProgress = Date.now();
    if (!isApp() && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      try {
        navigator.sendBeacon(
          `/api/v1/videos/${resumeKey}/progress`,
          new Blob([body], { type: 'application/json' }),
        );
        return;
      } catch {
        /* Fallback unten */
      }
    }
    void apiFetch(`/api/v1/videos/${resumeKey}/progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  }

  function handleEnded(): void {
    pushServerProgress(true); // Position ≈ Dauer → Server markiert „fertig geschaut"
    castPlayerChanged();
    // Eine vom Handy gefüllte Warteschlange läuft auch ohne Autoplay durch
    if (playerPrefs.autoplayNext || castWantsAutoAdvance()) onEnded?.();
  }

  // Auto-Start: Video von alleine starten, wenn Autoplay aktiv ist. Nur einmal je
  // Player-Instanz (canplay feuert auch nach Buffering/Seek erneut). Blockiert die
  // Browser-/WebView-Policy die Wiedergabe (kein User-Gesture), bleibt es pausiert.
  let autoStarted = false;
  // Auf dem Fernseher per Handy gestartet („Auf dem Fernseher abspielen"):
  // spielt sofort, unabhängig von der Autoplay-Einstellung des Fernsehers.
  let castStart = false;
  function tryAutoStart(): void {
    // In der Watch Party bestimmt die Party, wann es losgeht
    if (autoStarted || partyVideoId || !(playerPrefs.autoplayNext || castStart)) return;
    // Warnschirm/Dialog davor: nicht dahinter losspielen — nach der Freigabe
    // startet der paused-Effekt unten den Autostart erneut
    if (paused) return;
    autoStarted = true;
    const v = videoEl;
    void v?.play().catch(() => {
      // Autoplay-Policy blockiert → Play-Overlay bleibt sichtbar. Per Cast
      // gestartet (Browser mit Fernseher-Oberfläche): stumm ist besser als
      // gar nicht — das Handy sieht „stumm" und kann den Ton einschalten.
      if (castStart && v && !v.muted) {
        v.muted = true;
        void v.play().catch(() => {});
      }
    });
  }

  function loadStoredVolume(): { volume: number; muted: boolean } | null {
    try {
      const raw = localStorage.getItem(VOLUME_STORAGE);
      return raw ? (JSON.parse(raw) as { volume: number; muted: boolean }) : null;
    } catch {
      return null;
    }
  }

  function persistVolume(v: HTMLVideoElement): void {
    try {
      localStorage.setItem(VOLUME_STORAGE, JSON.stringify({ volume: v.volume, muted: v.muted }));
    } catch {
      /* localStorage nicht verfügbar */
    }
  }

  function persistPosition(v: HTMLVideoElement): void {
    if (!resumeKey || !v.duration) return;
    try {
      // Nahe am Anfang/Ende nicht merken
      if (v.currentTime < 5 || v.currentTime > v.duration - 15) {
        localStorage.removeItem(POSITION_PREFIX + resumeKey);
      } else {
        localStorage.setItem(POSITION_PREFIX + resumeKey, String(Math.floor(v.currentTime)));
      }
    } catch {
      /* ignore */
    }
  }

  function storedPosition(): number {
    if (!resumeKey) return 0;
    try {
      return Number(localStorage.getItem(POSITION_PREFIX + resumeKey)) || 0;
    } catch {
      return 0;
    }
  }

  let containerEl: HTMLDivElement | undefined = $state();
  let videoEl: HTMLVideoElement | undefined = $state();
  // Externe Pause (z. B. Speichern-/Melden-Dialog offen): pausieren und bei
  // Freigabe fortsetzen, sofern vorher gespielt wurde.
  let wasPlayingBeforePause = false;
  $effect(() => {
    const v = videoEl;
    if (!v) return;
    if (paused) {
      if (!v.paused) wasPlayingBeforePause = true;
      v.pause();
    } else if (wasPlayingBeforePause) {
      wasPlayingBeforePause = false;
      void v.play().catch(() => {});
    } else if (v.readyState >= 3) {
      // Autostart, der wegen der Pause (z. B. Warnschirm) zurückgehalten wurde.
      // untrack: Das Umschalten der Autoplay-Einstellung soll hier NICHTS starten.
      untrack(tryAutoStart);
    }
    castPlayerChanged();
  });
  let barEl: HTMLDivElement | undefined = $state();
  let playButtonEl: HTMLButtonElement | undefined = $state();
  let settingsWrapEl: HTMLDivElement | undefined = $state();
  let ctxEl: HTMLDivElement | undefined = $state();

  let hls: HlsType | null = null;
  let isNativeHls = false;

  // Wiedergabe-Zustand
  let playing = $state(false);
  // Puffert gerade (waiting ohne folgendes playing) — nur für die Cast-Meldung
  let buffering = false;
  let duration = $state(0);
  let bufferedEnd = $state(0);
  let volume = $state(1);
  let muted = $state(false);
  let playbackRate = $state(1);
  let loop = $state(false);
  let isFullscreen = $state(false);
  // Fernseher-Vollbild: Der Player deckt per CSS den ganzen Bildschirm ab. Die
  // Fullscreen-API bräuchte eine frische Nutzergeste (das automatische Vollbild
  // beim Start hat keine) und bringt nichts, was die App dort nicht schon hat —
  // sie läuft auf dem Fernseher ohnehin randlos.
  let tvFull = $state(false);
  const fullscreen = $derived(isFullscreen || tvFull);
  let pipSupported = $state(false);

  // Qualitätsstufen (nur hls.js, Safari spielt HLS nativ ohne Selector)
  let levels = $state<{ height: number }[]>([]);
  let selectedLevel = $state(-1);

  // UI-Zustand
  let userActive = $state(true);
  let settingsOpen = $state(false);
  let settingsView = $state<'main' | 'speed' | 'quality' | 'captions'>('main');

  // Untertitel: aktive Spur (null = aus). Die <track>-Elemente werden über
  // textTracks geschaltet — 'hidden' statt 'disabled', damit der Browser die
  // Cues lädt, sobald der Nutzer eine Sprache wählt.
  let activeCaptionLang = $state<string | null>(null);
  $effect(() => {
    const v = videoEl;
    if (!v) return;
    for (const track of Array.from(v.textTracks)) {
      track.mode = track.language === activeCaptionLang ? 'showing' : 'hidden';
    }
  });
  const captionLabelActive = $derived(
    activeCaptionLang === null
      ? t('player.captionsOff')
      : (captions.find((c) => c.lang === activeCaptionLang)?.label ?? activeCaptionLang),
  );
  // Das Einstellungsmenü klappt nach oben auf; auf kleinen/mobilen Playern würde
  // es sonst über den Bildschirmrand hinausragen. Beim Öffnen die Höhe auf den
  // Platz bis knapp unter den oberen Rand begrenzen — der Rest wird scrollbar.
  let settingsMenuMaxH = $state<number | null>(null);
  // true = nach oben aufklappen (bottom-full), false = nach unten (top-full).
  // Beim Öffnen dorthin, wo mehr Platz ist — sonst wird das Menü abgeschnitten.
  let settingsMenuUp = $state(true);
  let statsOpen = $state(false);
  let statsRows = $state<{ label: string; value: string }[]>([]);
  let ctxOpen = $state(false);
  let ctxX = $state(0);
  let ctxY = $state(0);

  // Fortschrittsbalken
  let dragging = $state(false);
  let hoverX = $state<number | null>(null);
  let hoverTime = $state(0);
  // Kapitel unterm Cursor (fürs Seek-Tooltip) — chapters sind sortiert
  const hoverChapter = $derived(chapters.length > 0 ? chapterAt(chapters, hoverTime) : null);

  let firedFirstPlay = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;

  const playbackRates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

  const controlsVisible = $derived(!playing || userActive || settingsOpen || ctxOpen || dragging);
  const playedPct = $derived(duration > 0 ? (currentTime / duration) * 100 : 0);
  const bufferedPct = $derived(duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0);
  const rateLabel = $derived(playbackRate === 1 ? t('player.speedNormal') : `${playbackRate}×`);
  const qualityLabel = $derived(
    selectedLevel === -1 ? t('player.qualityAuto') : `${levels[selectedLevel]?.height ?? '?'}p`,
  );

  function bumpActivity() {
    userActive = true;
    if (idleTimer) clearTimeout(idleTimer);
    // Mit der Fernbedienung braucht das Zielen länger als mit der Maus
    idleTimer = setTimeout(
      () => {
        userActive = false;
      },
      tv.active ? 5000 : 2500,
    );
  }

  function handlePlay() {
    playing = true;
    castPlayerChanged();
    if (partyVideoId) partyPlayerEvent('play');
    // Auch hier die Maße nachziehen: `loadedmetadata` kann sie noch mit 0
    // melden, wenn die Quelle erst spät eine Auflösung liefert — bei
    // föderierten Videos über hls.js und den Medien-Proxy der Regelfall.
    updateVideoDims();
    bumpActivity();
    if (firedFirstPlay) return;
    firedFirstPlay = true;
    // Fernseher: Das Video gehört auf den ganzen Bildschirm; die Seite mit
    // Beschreibung und Empfehlungen liegt eine „Zurück"-Taste dahinter.
    if (tv.active && tvPrimary) enterTvFullscreen();
    ensureNotificationPermission(); // beim ersten Play, damit die Notification sichtbar ist
    onFirstPlay?.();
  }

  function handlePause() {
    playing = false;
    castPlayerChanged();
    // Pausieren wegen eines Dialogs/Warnschirms (Prop `paused`) ist lokal —
    // es soll nicht die ganze Party anhalten
    if (partyVideoId && !paused) partyPlayerEvent('pause');
    if (idleTimer) clearTimeout(idleTimer);
    userActive = true;
    pushServerProgress(true); // beim Pausieren sofort sichern
  }

  function togglePlay() {
    const v = videoEl;
    if (!v) return;
    if (v.paused || v.ended) void v.play();
    else v.pause();
  }

  function skip(seconds: number) {
    const v = videoEl;
    if (!v) return;
    v.currentTime = Math.min(Math.max(0, v.currentTime + seconds), v.duration || Infinity);
  }

  // Von außen an eine Stelle springen (Studio-Editor: Timeline-Klick, Kapitel) —
  // das currentTime-Binding ist eine Einbahnstraße nach außen, deshalb Methode.
  export function seek(seconds: number) {
    const v = videoEl;
    if (!v) return;
    v.currentTime = Math.min(Math.max(0, seconds), v.duration || Infinity);
    currentTime = v.currentTime;
  }

  function toggleMute() {
    const v = videoEl;
    if (!v) return;
    v.muted = !v.muted;
  }

  function changeVolume(delta: number) {
    const v = videoEl;
    if (!v) return;
    v.volume = Math.min(1, Math.max(0, v.volume + delta));
    if (v.volume > 0) v.muted = false;
  }

  function onVolumeInput(event: Event) {
    const v = videoEl;
    if (!v) return;
    const value = Number((event.currentTarget as HTMLInputElement).value);
    v.volume = value;
    v.muted = value === 0;
  }

  function enterTvFullscreen() {
    tvFull = true;
    bumpActivity();
    containerEl?.focus({ preventScroll: true });
  }

  /** Läuft die Wiedergabe gerade? (Watch Party startet am Stand des Gastgebers) */
  export function isPlaying(): boolean {
    return playing;
  }

  /** Vollbild verlassen (auch das des Fernsehers) — z. B. „Zu den Kommentaren". */
  export function leaveFullscreen() {
    if (tvFull) {
      tvFull = false;
      containerEl?.scrollIntoView({ block: 'nearest' });
    }
    if (document.fullscreenElement === containerEl) void document.exitFullscreen();
  }

  function toggleFullscreen() {
    if (tv.active) {
      if (tvFull) leaveFullscreen();
      else enterTvFullscreen();
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    // iPhone-Safari kennt kein Element-Fullscreen (requestFullscreen fehlt am
    // Container) — dort auf das native Video-Fullscreen ausweichen (iOS-Controls).
    const v = videoEl as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | undefined;
    if (containerEl && typeof containerEl.requestFullscreen === 'function') {
      void containerEl.requestFullscreen();
    } else if (v && typeof v.webkitEnterFullscreen === 'function') {
      v.webkitEnterFullscreen();
    }
  }

  async function togglePip() {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await videoEl?.requestPictureInPicture();
    } catch {
      // PiP nicht möglich → still ignorieren
    }
  }

  function setRate(rate: number) {
    playbackRate = rate;
    if (videoEl) videoEl.playbackRate = rate;
    settingsView = 'main';
  }

  function setQuality(level: number) {
    selectedLevel = level;
    if (hls) hls.currentLevel = level;
    settingsView = 'main';
  }

  // Standard-Qualität aus den Nutzer-Einstellungen (playerPrefs) auf die
  // geladenen HLS-Levels anwenden: 'auto' → adaptives ABR (-1), 'high' →
  // höchste, 'saver' → niedrigste Stufe. Im Player jederzeit überschreibbar.
  function applyQualityPref(): void {
    const ls = hls?.levels ?? [];
    if (playerPrefs.quality === 'auto' || ls.length === 0) {
      setQuality(-1);
      return;
    }
    let idx = 0;
    for (let i = 1; i < ls.length; i++) {
      const better =
        playerPrefs.quality === 'high'
          ? ls[i].height > ls[idx].height
          : ls[i].height < ls[idx].height;
      if (better) idx = i;
    }
    setQuality(idx);
  }

  function toggleLoop() {
    loop = !loop;
    if (videoEl) videoEl.loop = loop;
    ctxOpen = false;
  }

  async function copyUrl(withTime: boolean) {
    ctxOpen = false;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('t');
      if (withTime && videoEl) url.searchParams.set('t', String(Math.round(videoEl.currentTime)));
      await navigator.clipboard.writeText(url.toString());
      toast(t('share.linkCopied'), 'success');
    } catch {
      toast(t('player.copyFailed'), 'error');
    }
  }

  function updateBuffered() {
    const v = videoEl;
    if (!v) return;
    const b = v.buffered;
    let end = 0;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= v.currentTime + 0.1 && b.end(i) > end) end = b.end(i);
    }
    bufferedEnd = end;
  }

  let lastPersist = 0;
  function handleTimeUpdate() {
    const v = videoEl;
    if (!v) return;
    currentTime = v.currentTime;
    updateBuffered();
    // Position höchstens alle 5 s speichern
    if (Date.now() - lastPersist > 5000) {
      lastPersist = Date.now();
      persistPosition(v);
    }
    pushServerProgress(); // self-throttled (~10 s)
    // Native Notification-Position höchstens ~1×/s aktualisieren
    if (nativeMediaReady && Date.now() - lastNativePos > 1000) {
      lastNativePos = Date.now();
      pushNativePosition();
    }
  }

  function handleVolumeChange() {
    const v = videoEl;
    if (!v) return;
    volume = v.volume;
    muted = v.muted;
    persistVolume(v);
    castPlayerChanged();
  }

  // ── Watch Party: der Party die Wiedergabe überlassen ──
  $effect(() => {
    const v = videoEl;
    const id = partyVideoId;
    if (!v || !id) return;
    autoStarted = true; // ein ausstehender Autostart darf die Party nicht überholen
    // untrack: Beim Anmelden gleicht die Party den Player sofort an und liest
    // dabei ihren Zustand (hold, playback …). Ohne untrack hinge dieser Effekt
    // daran — jedes lokale Pausieren meldete den Player neu an und hob es auf.
    return untrack(() =>
      registerPartyPlayer({
        videoId: id,
        time: () => v.currentTime,
        paused: () => v.paused,
        rate: () => v.playbackRate,
        duration: () => (Number.isFinite(v.duration) ? v.duration : 0),
        play: () =>
          v.play().then(
            () => true,
            () => false,
          ),
        pause: () => v.pause(),
        seek: (seconds) => seek(seconds),
        setRate: (rate) => {
          v.playbackRate = rate;
        },
        blocked: () => paused,
      }),
    );
  });

  // ── „Auf dem Fernseher abspielen": auf dem Fernseher steuerbar machen ──
  // Der Empfänger (#lib/cast/receiver) kennt den Player nur über diesen Griff.
  $effect(() => {
    const v = videoEl;
    const item = castItem;
    if (!tv.active || !item || !v) return;
    return registerCastPlayer({
      item,
      play: () => {
        // Warnschirm davor: Die Richtlinie des Fernseher-Kontos gilt — das
        // Handy kann sie nicht übergehen (Meldung CONFIRM_ON_TV)
        if (paused) return;
        void v.play().catch(() => {});
      },
      pause: () => {
        // Ein noch ausstehender Autostart (canplay kommt erst) darf das
        // Pausieren nicht überholen
        autoStarted = true;
        v.pause();
      },
      seek: (seconds) => seek(seconds),
      skip: (seconds) => skip(seconds),
      setVolume: (value) => {
        v.volume = Math.min(1, Math.max(0, value));
        if (value > 0) v.muted = false;
      },
      setMuted: (value) => {
        v.muted = value;
      },
      next: () => {
        if (onNext && hasNext) onNext();
      },
      previous: () => {
        if (onPrevious && hasPrevious) onPrevious();
      },
      snapshot: () => {
        const dur = Number.isFinite(v.duration) ? v.duration : 0;
        return {
          status: v.ended ? 'ended' : v.paused ? 'paused' : buffering ? 'buffering' : 'playing',
          currentTime: v.currentTime,
          duration: dur,
          volume: v.volume,
          muted: v.muted,
          canSeek: dur > 0,
          canNext: !!onNext && hasNext,
          canPrevious: !!onPrevious && hasPrevious,
          blocked: paused,
        };
      },
    });
  });

  // ── Fortschrittsbalken (Klick + Drag, Touch via Pointer Events) ──
  function barFraction(event: PointerEvent): number {
    if (!barEl) return 0;
    const rect = barEl.getBoundingClientRect();
    if (rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  }

  function seekToFraction(fraction: number) {
    const v = videoEl;
    if (!v || !duration) return;
    v.currentTime = fraction * duration;
    currentTime = v.currentTime;
  }

  function onBarPointerDown(event: PointerEvent) {
    if (!duration) return;
    event.preventDefault();
    dragging = true;
    barEl?.setPointerCapture(event.pointerId);
    seekToFraction(barFraction(event));
  }

  function onBarPointerMove(event: PointerEvent) {
    if (!barEl || !duration) return;
    const fraction = barFraction(event);
    hoverX = fraction * barEl.getBoundingClientRect().width;
    hoverTime = fraction * duration;
    if (dragging) seekToFraction(fraction);
  }

  function onBarPointerUp() {
    dragging = false;
  }

  function onBarPointerLeave() {
    if (!dragging) hoverX = null;
  }

  // ── Klick auf die Videofläche: Einfachklick Play/Pause, Doppelklick Vollbild ──
  function onSurfaceClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest('[data-controls]')) return;
    if (ctxOpen) {
      ctxOpen = false;
      return;
    }
    if (settingsOpen) return; // Dokument-Handler schließt das Menü
    if (clickTimer !== null) {
      clearTimeout(clickTimer);
      clickTimer = null;
      return;
    }
    clickTimer = setTimeout(() => {
      clickTimer = null;
      togglePlay();
    }, 250);
  }

  function onSurfaceDblClick(event: MouseEvent) {
    if ((event.target as HTMLElement).closest('[data-controls]')) return;
    toggleFullscreen();
  }

  function onContextMenu(event: MouseEvent) {
    event.preventDefault();
    settingsOpen = false;
    const c = containerEl;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    // Geschätzte Menügröße; bei Platzmangel nach oben/links umklappen
    const menuWidth = 288;
    const menuHeight = 200;
    let x = event.clientX - rect.left;
    let y = event.clientY - rect.top;
    if (x + menuWidth > rect.width) x = Math.max(4, x - menuWidth);
    if (y + menuHeight > rect.height) y = Math.max(4, y - menuHeight);
    ctxX = x;
    ctxY = y;
    ctxOpen = true;
    bumpActivity();
  }

  // ── Fernbedienung (Fernseher) ──
  // Seitenansicht: Der Player ist EINE große Kachel — OK öffnet das Vollbild
  // (und spielt ab), die Pfeile gehören der Fokus-Navigation der Seite.
  // Vollbild: OK = Pause, ←/→ = spulen, ↑/↓ = Steuerleiste; aus der Knopfzeile
  // führt ↓ zurück aufs Bild. Die Lautstärke regelt der Fernseher selbst.
  // true = erledigt (die Browser-Tastenbelegung unten greift nicht).
  function onTvKey(event: KeyboardEvent, target: HTMLElement): boolean {
    const onSurface = target === containerEl;
    const arrow = event.key.startsWith('Arrow');
    if (!tvFull) {
      if (onSurface && event.key === 'Enter') {
        event.preventDefault();
        enterTvFullscreen();
        if (videoEl?.paused) void videoEl.play().catch(() => {});
        return true;
      }
      return arrow || event.key === 'Enter';
    }
    if (onSurface) {
      if (event.key === 'Enter') {
        event.preventDefault();
        togglePlay();
        return true;
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        bumpActivity();
        // Erst nach dem Einblenden fokussieren — ausgeblendet (opacity 0) ist
        // die Leiste für die Fokus-Navigation unsichtbar
        requestAnimationFrame(() => playButtonEl?.focus({ preventScroll: true }));
        return true;
      }
      return false;
    }
    if (event.key === 'ArrowDown' && target.closest('[data-controls-row]')) {
      event.preventDefault();
      containerEl?.focus({ preventScroll: true });
      return true;
    }
    // ↑/↓ auf der Zeitleiste: weiter navigieren statt Lautstärke
    return event.key === 'ArrowUp' || event.key === 'ArrowDown';
  }

  // Medientasten der Fernbedienung (nur der Hauptplayer, siehe tvPrimary)
  function onMediaKey(event: KeyboardEvent): void {
    const v = videoEl;
    if (!v) return;
    switch (event.key) {
      case 'MediaPlayPause':
        togglePlay();
        break;
      case 'MediaPlay':
        void v.play().catch(() => {});
        break;
      case 'MediaPause':
      case 'MediaStop':
        v.pause();
        break;
      case 'MediaFastForward':
        skip(playerPrefs.seekSeconds);
        break;
      case 'MediaRewind':
        skip(-playerPrefs.seekSeconds);
        break;
      case 'MediaTrackNext':
        if (!onNext || !hasNext) return;
        onNext();
        break;
      case 'MediaTrackPrevious':
        if (!onPrevious || !hasPrevious) return;
        onPrevious();
        break;
      default:
        return;
    }
    // preventDefault: sonst reicht die WebView die Taste zusätzlich an die
    // native Media-Session weiter — Play/Pause schaltete doppelt
    event.preventDefault();
    bumpActivity();
  }

  // ── Tastatur (Fokus im Player-Container) ──
  function onKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    const onControl = target.closest('button, input') !== null;
    bumpActivity();
    if (tv.active && onTvKey(event, target)) return;
    switch (event.key) {
      case ' ':
        if (onControl) return; // Space auf Buttons/Slidern nicht kapern
        event.preventDefault();
        togglePlay();
        break;
      case 'k':
      case 'K':
        event.preventDefault();
        togglePlay();
        break;
      case 'ArrowLeft':
        if (onControl) return;
        event.preventDefault();
        skip(-playerPrefs.seekSeconds);
        break;
      case 'ArrowRight':
        if (onControl) return;
        event.preventDefault();
        skip(playerPrefs.seekSeconds);
        break;
      case 'ArrowUp':
        if (onControl) return;
        event.preventDefault();
        changeVolume(0.1);
        break;
      case 'ArrowDown':
        if (onControl) return;
        event.preventDefault();
        changeVolume(-0.1);
        break;
      case 'm':
      case 'M':
        event.preventDefault();
        toggleMute();
        break;
      case 'f':
      case 'F':
        event.preventDefault();
        toggleFullscreen();
        break;
      case 't':
      case 'T':
        if (showTheaterButton) {
          event.preventDefault();
          theater = !theater;
        }
        break;
      case 'i':
      case 'I':
        event.preventDefault();
        statsOpen = !statsOpen;
        break;
      case 'Escape':
        settingsOpen = false;
        ctxOpen = false;
        break;
    }
  }

  // ── Menüs bei Klick außerhalb / Escape schließen ──
  function onDocumentClick(event: MouseEvent) {
    // composedPath() statt contains(target): Der Untermenü-Wechsel (Geschwindigkeit/
    // Qualität) entfernt den geklickten Button noch im selben Klick aus dem DOM →
    // contains(target) wäre dann fälschlich false und würde das Menü sofort schließen.
    // Der Pfad wird beim Dispatch erfasst, also VOR der DOM-Mutation.
    const path = event.composedPath();
    if (settingsOpen && settingsWrapEl && !path.includes(settingsWrapEl)) settingsOpen = false;
    if (ctxOpen && ctxEl && !path.includes(ctxEl)) ctxOpen = false;
  }

  function onDocumentKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      settingsOpen = false;
      ctxOpen = false;
    }
    if (tv.active && tvPrimary) onMediaKey(event);
  }

  // Zurück-Geste/-Taste: erst Menüs, dann das Fernseher-Vollbild schließen
  $effect(() => {
    if (tvFull) return registerDismiss(() => leaveFullscreen());
  });
  $effect(() => {
    if (settingsOpen) return registerDismiss(() => (settingsOpen = false));
  });
  $effect(() => {
    if (ctxOpen) return registerDismiss(() => (ctxOpen = false));
  });

  // Fernseher: HOME heißt „ich schaue nicht mehr". Die native Schicht lässt die
  // WebView dort nicht im Hintergrund weiterlaufen (setBackgroundPlayback) —
  // Chromium hält dann nur intern an, `paused` bliebe false und die
  // „Läuft gerade"-Kachel des Fernsehers zeigte weiter „spielt". Also richtig
  // pausieren; zurück in der App geht es mit OK weiter.
  $effect(() => {
    if (!tv.active) return;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') videoEl?.pause();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  });

  // Fernseher: Blendet sich die Steuerleiste aus, während der Fokus auf einem
  // ihrer Knöpfe steht, zurück aufs Bild — sonst löste OK einen unsichtbaren
  // Knopf aus statt Play/Pause.
  $effect(() => {
    if (!tv.active || controlsVisible) return;
    const active = document.activeElement;
    if (containerEl && active instanceof HTMLElement && active !== containerEl) {
      if (containerEl.contains(active)) containerEl.focus({ preventScroll: true });
    }
  });

  function onFullscreenChange() {
    isFullscreen = document.fullscreenElement === containerEl;
    // In der App: System-Leisten im Vollbild ausblenden (immersiv) …
    setImmersive(isFullscreen);
    // … und Querformat-Videos ins Landscape drehen
    if (isFullscreen && !portrait) lockLandscape();
    else unlockOrientation();
  }

  // ── Statistiken für Nerds: Aktualisierung im Sekundentakt solange offen ──
  function updateStats() {
    const v = videoEl;
    const c = containerEl;
    if (!v || !c) return;
    const rows: { label: string; value: string }[] = [];
    rows.push({ label: t('player.statsResolution'), value: `${v.videoWidth}×${v.videoHeight}` });
    if (!isNativeHls && hls) {
      const idx = hls.currentLevel;
      const height = idx >= 0 ? hls.levels[idx]?.height : undefined;
      rows.push({
        label: t('player.quality'),
        value:
          height !== undefined
            ? `${height}p${hls.autoLevelEnabled ? ` (${t('player.qualityAuto')})` : ''}`
            : t('player.qualityAutoDetecting'),
      });
      rows.push({
        label: t('player.statsBandwidth'),
        value: `${(hls.bandwidthEstimate / 1_000_000).toFixed(1)} Mbit/s`,
      });
    }
    let bufferAhead = 0;
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime && v.currentTime <= v.buffered.end(i)) {
        bufferAhead = v.buffered.end(i) - v.currentTime;
        break;
      }
    }
    rows.push({ label: t('player.statsBuffer'), value: `${bufferAhead.toFixed(1)} s` });
    const quality = v.getVideoPlaybackQuality?.();
    if (quality) {
      rows.push({
        label: t('player.statsDroppedFrames'),
        value: `${quality.droppedVideoFrames} / ${quality.totalVideoFrames}`,
      });
    }
    rows.push({ label: t('player.speed'), value: `${v.playbackRate}×` });
    rows.push({
      label: t('player.volume'),
      value: v.muted ? t('player.muted') : `${Math.round(v.volume * 100)} %`,
    });
    rows.push({ label: t('player.statsViewport'), value: `${c.clientWidth}×${c.clientHeight}` });
    statsRows = rows;
  }

  $effect(() => {
    if (!statsOpen) return;
    updateStats();
    const interval = setInterval(updateStats, 1000);
    return () => clearInterval(interval);
  });

  // ── Web-MediaSession (Desktop/Browser: Chrome-Media-Hub, GNOME/MPRIS) ──────
  function setupMediaSession(v: HTMLVideoElement): (() => void) | null {
    if (!mediaSession || !('mediaSession' in navigator)) return null;
    const ms = navigator.mediaSession;
    if (title) {
      ms.metadata = new MediaMetadata({
        title,
        artist: channelName ?? '',
        // sizes/type angeben — sonst zeigen Chrome/GNOME (MPRIS) kein Cover
        artwork: artworkUrl ? [{ src: artworkUrl, sizes: '1280x720', type: 'image/webp' }] : [],
      });
    }
    ms.playbackState = 'paused';
    const actions = [
      'play',
      'pause',
      'seekbackward',
      'seekforward',
      'seekto',
      'previoustrack',
      'nexttrack',
    ] as const;
    ms.setActionHandler('play', () => void v.play());
    ms.setActionHandler('pause', () => v.pause());
    ms.setActionHandler('seekbackward', (details) =>
      skip(-(details.seekOffset ?? playerPrefs.seekSeconds)),
    );
    ms.setActionHandler('seekforward', (details) =>
      skip(details.seekOffset ?? playerPrefs.seekSeconds),
    );
    ms.setActionHandler('seekto', (details) => {
      if (details.seekTime != null && Number.isFinite(details.seekTime)) {
        v.currentTime = details.seekTime;
        currentTime = v.currentTime;
      }
    });
    // Vor/Zurück (Lockscreen/Media-Hub) — nur wenn die Elternseite sie bereitstellt
    if (onPrevious) ms.setActionHandler('previoustrack', () => onPrevious?.());
    if (onNext) ms.setActionHandler('nexttrack', () => onNext?.());
    return () => {
      if (title && ms.metadata) ms.metadata = null;
      ms.playbackState = 'none';
      for (const action of actions) {
        try {
          ms.setActionHandler(action, null);
        } catch {
          /* Action vom Browser nicht unterstützt */
        }
      }
    };
  }

  $effect(() => {
    if (mediaSession && 'mediaSession' in navigator) {
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    }
  });
  $effect(() => {
    if (!mediaSession || !('mediaSession' in navigator) || !navigator.mediaSession.setPositionState)
      return;
    if (!(duration > 0 && Number.isFinite(duration) && currentTime <= duration)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        position: Math.max(0, currentTime),
        playbackRate,
      });
    } catch {
      /* ungültige Werte (z. B. Live/NaN) ignorieren */
    }
  });

  // ── Native Media-Notification (App/Android) ───────────────────────────────
  // Die Android-WebView zeigt die Web-MediaSession NICHT im System. Das native
  // Plugin wird deshalb DIREKT aus den Wiedergabe-Handlern gefüttert.
  // WICHTIG: Alle Action-Handler müssen registriert (und der Aufruf abgewartet)
  // sein, BEVOR setPlaybackState läuft — sonst baut das Plugin den PlaybackState
  // ohne Actions (actions=0 → Buttons in der Notification tot). Deshalb ein
  // memoisiertes Init-Promise, das pushNativeState zuerst abwartet.
  let nativeMediaReady = false;
  let nativeMetaSent = false;
  let lastNativePos = 0;

  // WICHTIG: setActionHandler nutzt Capacitors keepAlive-Callback — sein Promise
  // resolved NIE (der Callback bleibt für künftige Button-Presses am Leben).
  // Daher NICHT awaiten. Die Aufrufe gehen fire-and-forget, aber in Reihenfolge
  // an die Bridge (seriell verarbeitet) — Handler ZUERST, damit setPlaybackState
  // danach den PlaybackState MIT Actions baut (sonst tote Buttons).
  function ensureNativeMedia() {
    if (!mediaSession || nativeMediaReady) return;
    const native = nativeMediaSession();
    const v = videoEl;
    if (!native || !v) return; // noch nicht bereit → beim nächsten Effect-Lauf erneut
    nativeMediaReady = true;
    // Ab jetzt gibt es eine Media-Notification → die App darf im Hintergrund
    // weiterspielen (sonst pausiert Chromium beim Bildschirm-Aus).
    nativeSetBackgroundPlayback(true);
    // setActionHandler ist eine keepAlive-Callback-Methode und gibt KEIN Promise
    // zurück (undefined) — deshalb `?.catch?.` (optional), sonst wirft `.catch`.
    void native.setActionHandler({ action: 'play' }, () => void v.play())?.catch?.(() => {});
    void native.setActionHandler({ action: 'pause' }, () => v.pause())?.catch?.(() => {});
    void native
      .setActionHandler({ action: 'seekbackward' }, () => skip(-playerPrefs.seekSeconds))
      ?.catch?.(() => {});
    void native
      .setActionHandler({ action: 'seekforward' }, () => skip(playerPrefs.seekSeconds))
      ?.catch?.(() => {});
    void native
      .setActionHandler({ action: 'seekto' }, (d) => {
        if (d.seekTime != null && Number.isFinite(d.seekTime) && videoEl) {
          videoEl.currentTime = d.seekTime;
          currentTime = videoEl.currentTime;
        }
      })
      ?.catch?.(() => {});
    // Vor/Zurück in der Media-Notification (nur wenn bereitgestellt)
    if (onPrevious)
      void native
        .setActionHandler({ action: 'previoustrack' }, () => onPrevious?.())
        ?.catch?.(() => {});
    if (onNext)
      void native.setActionHandler({ action: 'nexttrack' }, () => onNext?.())?.catch?.(() => {});
  }
  function pushNativePosition() {
    if (!nativeMediaReady) return;
    if (!(duration > 0 && Number.isFinite(duration) && currentTime <= duration)) return;
    void nativeMediaSession()
      ?.setPositionState({ duration, position: Math.max(0, currentTime), playbackRate })
      ?.catch?.(() => {});
  }
  function pushNativeState(state: 'playing' | 'paused') {
    ensureNativeMedia();
    if (!nativeMediaReady) return;
    const native = nativeMediaSession();
    if (!native) return;
    // State NACH den Handlern (Actions), Metadaten (Cover-Fetch) zuletzt & einmal
    void native.setPlaybackState({ playbackState: state }).catch(() => {});
    pushNativePosition();
    if (!nativeMetaSent && title) {
      nativeMetaSent = true;
      void native
        .setMetadata({
          title,
          artist: channelName ?? '',
          artwork: artworkUrl ? [{ src: artworkUrl, sizes: '1280x720', type: 'image/webp' }] : [],
        })
        .catch(() => {});
    }
  }
  function teardownNativeMedia() {
    if (!nativeMediaReady) return;
    nativeMediaReady = false;
    nativeMetaSent = false;
    nativeSetBackgroundPlayback(false);
    const native = nativeMediaSession();
    void native?.setPlaybackState({ playbackState: 'none' })?.catch?.(() => {});
    for (const action of [
      'play',
      'pause',
      'seekbackward',
      'seekforward',
      'seekto',
      'previoustrack',
      'nexttrack',
    ] as const) {
      void native?.setActionHandler({ action }, null)?.catch?.(() => {});
    }
  }

  // Reaktiv: läuft erneut, sobald videoEl/Plugin bereit sind (der Kaltstart-
  // 'play' feuert evtl. bevor die Bindings stehen).
  $effect(() => {
    if (playing && videoEl && nativeMediaSession()) pushNativeState('playing');
  });
  $effect(() => {
    if (!playing && nativeMediaReady) pushNativeState('paused');
  });

  // Picture-in-Picture (App): dem Native melden, ob ein Video läuft — dann
  // wechselt die App bei der Home-Geste automatisch ins PiP-Fenster (mit dem
  // Seitenverhältnis der Quelle). $effect statt Event-Handler → kaltstart-fest.
  // Die Maße kommen aus reaktivem State (nicht direkt vom DOM), damit der Effekt
  // auch neu läuft, wenn erst nach dem play()-Event die Metadaten eintreffen
  // oder ABR die Auflösung wechselt.
  let videoDims = $state({ w: 0, h: 0 });
  function updateVideoDims() {
    const v = videoEl;
    if (v && v.videoWidth > 0) videoDims = { w: v.videoWidth, h: v.videoHeight };
  }
  $effect(() => {
    if (!isApp()) return;
    // Nur wenn Bild-in-Bild in den Einstellungen aktiv ist — sonst dem nativen
    // Layer melden, dass NICHT ins PiP gewechselt werden soll.
    // Die Maße sind KEINE Voraussetzung, sondern nur das Seitenverhältnis des
    // PiP-Fensters — MainActivity.clampRatio() fällt bei 0 selbst auf 16:9
    // zurück. Sie hier zur Bedingung zu machen hieß: Meldet eine Quelle ihre
    // Auflösung spät oder gar nicht (föderierte Videos über hls.js und den
    // Medien-Proxy), blieb der PiP-Wunsch dauerhaft aus und die Home-Geste
    // schloss die App einfach — bei lokalen Videos fiel das nie auf.
    if (playerPrefs.pip && playing && videoEl) {
      nativeSetPip(true, videoDims.w, videoDims.h);
    } else {
      nativeSetPip(false);
    }
  });

  // Beim Wegnavigieren mit laufendem Video die Wiedergabe an den globalen
  // Miniplayer übergeben (beforeNavigate feuert VOR dem Unmount — das Video ist
  // noch intakt). Ein evtl. offenes natives PiP-Fenster wird beendet: Chromium
  // schließt es bei SPA-DOM-Umbauten ohnehin unzuverlässig, der Miniplayer
  // übernimmt sichtbar in der App.
  beforeNavigate((nav) => {
    const v = videoEl;
    if (!v || !resumeKey) return;
    // Fernseher: kein schwebender Miniplayer — „Zurück" beendet das Video wie
    // bei YouTube auf dem Fernseher; ein Fenster in der Ecke wäre dort nur im Weg
    if (tv.active) return;
    // Watch Party: auch nicht — im Miniplayer liefe das Video ungesteuert
    // weiter, während die anderen pausieren oder spulen. Zurück geht es über
    // die Party-Leiste, dort ist man sofort wieder synchron.
    if (partyVideoId) return;
    const pipActive = document.pictureInPictureElement === v;
    if (v.paused && !pipActive) return; // nichts läuft → normal aufräumen
    if (pipActive) void document.exitPictureInPicture().catch(() => {});
    // Bild-in-Bild in den Einstellungen aus → KEINE Übergabe an den Miniplayer;
    // das Video stoppt beim Seitenwechsel wie ohne PiP.
    if (!playerPrefs.pip) return;
    const activeHls = hls;
    const kept = miniTakeOver({
      videoEl: v,
      videoId: resumeKey,
      // Herkunftsseite statt einer aus der ID gebauten Route: /watch/ gilt nur
      // für lokale Videos, föderierte liegen unter /remote/. `nav.from` ist die
      // Seite, die wir gerade verlassen — also genau die, die das Video zeigt.
      href: nav.from?.url.pathname ?? location.pathname,
      title: title ?? '',
      trackProgress,
      cleanup: () => activeHls?.destroy(),
    });
    if (kept) hls = null;
  });

  onMount(() => {
    const v = videoEl;
    let teardownMediaSession: (() => void) | null = null;
    // Abgebaut, während hls.js noch lud (erster Import der Sitzung)? Dann keine
    // Instanz mehr anlegen — der Abbau unten hat sie verpasst, sie puffert sonst
    // ungebremst in ein Video, das niemand mehr sieht.
    let disposed = false;
    // Fortschritt beim harten Verlassen sichern (Svelte-Teardown läuft dabei ggf. nicht)
    const onPageHide = () => flushServerProgress();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushServerProgress();
    };
    if (trackProgress) {
      window.addEventListener('pagehide', onPageHide);
      document.addEventListener('visibilitychange', onVisibility);
    }
    if (v) {
      teardownMediaSession = setupMediaSession(v);
      pipSupported = document.pictureInPictureEnabled ?? false;

      // Gemerkte Lautstärke wiederherstellen
      const storedVolume = loadStoredVolume();
      if (storedVolume) {
        v.volume = storedVolume.volume;
        v.muted = storedVolume.muted;
        volume = storedVolume.volume;
        muted = storedVolume.muted;
      }

      // Per Handy auf dem Fernseher gestartet? Dann gleich abspielen.
      castStart = tv.active && consumeCastAutoplay(castItem);

      // Evtl. laufenden Miniplayer beenden; kehrt man zum SELBEN Video zurück,
      // dessen Position nahtlos übernehmen (und direkt weiterspielen).
      // In der Watch Party zählt allein deren Position — weder ?t= noch die
      // gemerkte Stelle (der Miniplayer wird trotzdem beendet: kein Doppelton).
      const inParty = !!partyVideoId;
      const miniPos = miniAdopt(resumeKey);
      const adoptedPos = inParty ? null : miniPos;

      // Startposition: Miniplayer-Rückkehr > ?t=<sekunden> aus der URL > server-
      // seitig gemerkte Position (sitzungsübergreifend) > lokaler Fallback.
      const tParam = new URLSearchParams(window.location.search).get('t');
      const tNum = tParam !== null ? Number(tParam) : NaN;
      // WICHTIG: nicht `t` nennen — das würde die i18n-Funktion t() shadowen
      const startAt = inParty
        ? 0
        : (adoptedPos ??
          (Number.isFinite(tNum) && tNum > 0 ? tNum : (resumeFrom ?? storedPosition())));
      if (Number.isFinite(startAt) && startAt > 0) {
        const jump = () => {
          // Der Sprung wartet oft auf die Metadaten. Hat inzwischen die Watch
          // Party übernommen (Gastgeber wechselt per Link hierher — sie meldet
          // sich erst nach dem Einbinden an), zählt deren Position: Der späte
          // Sprung an die gemerkte Stelle ginge sonst als Spulen an alle.
          if (partyVideoId) return;
          v.currentTime = Math.min(startAt, v.duration || startAt);
          if (adoptedPos !== null) void v.play().catch(() => {});
        };
        if (v.readyState >= 1) jump();
        else v.addEventListener('loadedmetadata', jump, { once: true });
      }

      // hls.js ZUERST (via MSE) — funktioniert in Chromium, Firefox und der
      // Android-WebView. canPlayType('application/vnd.apple.mpegurl') meldet in
      // Chromium-basierten WebViews fälschlich „maybe", spielt den m3u8 dann aber
      // NICHT ab (Error 4 = SRC_NOT_SUPPORTED). Nur wo hls.js NICHT unterstützt
      // wird (iOS/Safari), spielen wir HLS nativ über das <video>-Element.
      void (async () => {
        const Hls = await loadHls(src);
        if (disposed) return;
        const nativeHls = v.canPlayType('application/vnd.apple.mpegurl') !== '';
        // Fremde Instanz nicht ladbar → einmalig auf die Ausweichquelle wechseln.
        // Nur EINMAL: Scheitert auch der Proxy, ist die Quelle wirklich weg, und
        // ein Ping-Pong zwischen beiden URLs würde den Fehler nur verschleiern.
        let usedFallback = false;
        const switchSource = (apply: (url: string) => void): boolean => {
          if (usedFallback || !fallbackSrc) return false;
          usedFallback = true;
          onSourceFailed?.();
          // Zustand mitnehmen: Wer auf Play gedrückt hat, hat den Player nicht
          // deshalb angefasst, damit er nach dem Quellenwechsel stumm steht —
          // und die Steuerleiste zeigte sonst „läuft", während nichts läuft.
          const resumeAt = v.currentTime;
          const wasPlaying = !v.paused;
          playing = false;
          apply(fallbackSrc);
          v.addEventListener(
            'loadedmetadata',
            () => {
              if (resumeAt > 1) v.currentTime = resumeAt;
              if (wasPlaying) void v.play().catch(() => {});
            },
            { once: true },
          );
          return true;
        };
        // iOS-Safari: HLS nativ — hls.js über ManagedMediaSource (iOS 17.1+) ist
        // dort fragil und lässt das Video teils gar nicht erscheinen.
        if (isIOS() && nativeHls) {
          isNativeHls = true;
          v.addEventListener('error', () => {
            switchSource((url) => {
              v.src = url;
              v.load();
              void v.play().catch(() => {});
            });
          });
          v.src = src;
        } else if (Hls.isSupported()) {
          // In der App trägt kein Cookie die Anmeldung — der Bearer-Token muss an
          // jede Playlist-/Segment-Anfrage, sonst blockt der /media-Zugriffsschutz
          // eingeschränkte Inhalte (nur an die eigene Instanz, nie an Fremd-Hosts).
          hls = new Hls(hlsAuthConfig());
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            levels = (hls?.levels ?? []).map((l) => ({ height: l.height }));
            applyQualityPref();
          });
          // Fatale Fehler kontrolliert behandeln statt still zu scheitern
          let recovery = 0;
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal || !hls) return;
            if (recovery >= 3) {
              hls.destroy();
              hls = null;
              toast(t('player.playbackFailed'), 'error');
              if (castItem) castPlaybackFailed(castItem);
              return;
            }
            // Netzfehler bei einer fremden Instanz: Wiederholen bringt nichts,
            // wenn der Browser die Antwort gar nicht annehmen darf (CORS). Erst
            // die Ausweichquelle probieren, dann erst die üblichen Retries.
            if (
              data.type === Hls.ErrorTypes.NETWORK_ERROR &&
              switchSource((url) => {
                hls?.loadSource(url);
                hls?.startLoad();
              })
            ) {
              recovery = 0;
              return;
            }
            recovery++;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
            else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
            else {
              hls.destroy();
              hls = null;
              toast(t('player.playbackFailed'), 'error');
            }
          });
          hls.loadSource(src);
          hls.attachMedia(v);
        } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
          isNativeHls = true;
          v.addEventListener('error', () => {
            switchSource((url) => {
              v.src = url;
              v.load();
              void v.play().catch(() => {});
            });
          });
          v.src = src;
        }
      })();
    }
    return () => {
      disposed = true;
      flushServerProgress(); // beim (SPA-)Verlassen letzten Stand sichern
      if (trackProgress) {
        window.removeEventListener('pagehide', onPageHide);
        document.removeEventListener('visibilitychange', onVisibility);
      }
      teardownMediaSession?.();
      teardownNativeMedia();
      // PiP-Wunsch zurücknehmen: übernimmt der Miniplayer das Video (er trägt
      // kein .mt-player-root), soll die Home-Geste kein leeres PiP-Fenster mehr
      // öffnen.
      if (isApp()) nativeSetPip(false);
      // Hat der Miniplayer das Video übernommen (beforeNavigate), gehört ihm
      // auch die hls-Instanz — sonst normal aufräumen.
      const activeHls = hls;
      if (!miniHolds(v)) activeHls?.destroy();
      hls = null;
      if (idleTimer) clearTimeout(idleTimer);
      if (clickTimer) clearTimeout(clickTimer);
    };
  });
</script>

<svelte:document
  onclick={onDocumentClick}
  onkeydown={onDocumentKeydown}
  onfullscreenchange={onFullscreenChange}
/>

<!-- data-tv-trap: Im Fernseher-Vollbild bleibt die Fokus-Navigation im Player -->
<!-- Die Player-Fläche ist ein eigenes Bedien-Widget: fokussierbar, damit
     Leertaste/k/m/Pfeile ankommen; role="application" lässt Screenreader die
     Tasten durchreichen. Sveltes Prüfung kennt die Rolle nicht als interaktiv. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  bind:this={containerEl}
  role="application"
  aria-label={t('player.videoPlayer')}
  tabindex="0"
  data-tv-trap={tvFull ? '' : undefined}
  data-tv-autofocus={tvPrimary ? '' : undefined}
  class="mt-player-root theme-dark group bg-black outline-none {settingsOpen
    ? 'overflow-visible'
    : 'overflow-hidden'} {tvFull
    ? 'fixed inset-0 z-[55] h-dvh w-screen'
    : fill
      ? 'relative h-full w-full'
      : portrait
        ? 'relative mx-auto aspect-[9/16] max-h-[75vh] rounded-2xl'
        : theater
          ? 'relative aspect-video max-h-[calc(100dvh-7rem)] w-full rounded-2xl'
          : 'relative aspect-video w-full rounded-2xl'} {controlsVisible ? '' : 'cursor-none'}"
  onclick={onSurfaceClick}
  ondblclick={onSurfaceDblClick}
  oncontextmenu={onContextMenu}
  onkeydown={onKeydown}
  onpointermove={(e) => {
    // Touch-Move (winzige Bewegungen beim Tap/Scroll) triggert die Maus-Idle-Logik
    // NICHT — sonst flackern die Controls auf iOS. Touch nutzt Tap + Idle-Timer.
    if (e.pointerType !== 'touch') bumpActivity();
  }}
  onpointerdown={bumpActivity}
  onpointerleave={(e) => {
    // Touch: nach einem Tap „verlässt" der Finger die Fläche sofort — dann dürfen
    // die Controls NICHT verschwinden (das erledigt der Idle-Timer). Nur echtes
    // Maus-Verlassen blendet sofort aus.
    if (e.pointerType === 'touch') return;
    if (playing) {
      if (idleTimer) clearTimeout(idleTimer);
      userActive = false;
    }
    hoverX = null;
  }}
>
  <video
    bind:this={videoEl}
    playsinline
    crossorigin="anonymous"
    poster={poster ?? undefined}
    onplay={handlePlay}
    onpause={handlePause}
    onended={handleEnded}
    oncanplay={tryAutoStart}
    ontimeupdate={handleTimeUpdate}
    ondurationchange={() => {
      duration = videoEl?.duration ?? 0;
      castPlayerChanged();
    }}
    onwaiting={() => {
      buffering = true;
      castPlayerChanged();
    }}
    onplaying={() => {
      buffering = false;
      castPlayerChanged();
    }}
    onseeked={() => {
      castPlayerChanged();
      if (partyVideoId) partyPlayerEvent('seeked');
    }}
    onratechange={() => {
      // Tempo kann auch von außen kommen (Watch Party) — Menü-Anzeige nachziehen
      if (videoEl) playbackRate = videoEl.playbackRate;
      if (partyVideoId) partyPlayerEvent('ratechange');
    }}
    onloadedmetadata={() => {
      duration = videoEl?.duration ?? 0;
      updateVideoDims();
    }}
    onresize={updateVideoDims}
    onprogress={updateBuffered}
    onvolumechange={handleVolumeChange}
    class="h-full w-full object-contain"
  >
    {#each captions as caption (caption.lang)}
      <track kind="subtitles" src={caption.url} srclang={caption.lang} label={caption.label} />
    {/each}
  </video>

  <!-- Großes Play-Overlay solange pausiert / noch nie abgespielt -->
  {#if !playing}
    <div class="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div class="bg-accent flex h-16 w-16 items-center justify-center rounded-full shadow-xl">
        <svg class="ml-1 h-8 w-8 text-white" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </div>
    </div>
  {/if}

  <!-- Statistiken für Nerds -->
  {#if statsOpen}
    <div
      data-controls
      class="absolute top-3 left-3 z-30 max-w-xs rounded-lg bg-black/85 p-3 font-mono text-[11px] text-zinc-200 backdrop-blur"
    >
      <div class="mb-1.5 flex items-center justify-between gap-4">
        <span class="font-semibold text-white">{t('player.statsForNerds')}</span>
        <button
          onclick={() => (statsOpen = false)}
          class="rounded p-0.5 hover:bg-white/10"
          aria-label={t('player.closeStats')}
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
            <dd>{row.value}</dd>
          </div>
        {/each}
      </dl>
    </div>
  {/if}

  <!-- Rechtsklick-Kontextmenü -->
  {#if ctxOpen}
    <div
      data-controls
      bind:this={ctxEl}
      class="border-line bg-surface-2/95 absolute z-40 w-72 rounded-xl border py-1.5 text-sm shadow-xl backdrop-blur"
      style="left: {ctxX}px; top: {ctxY}px;"
    >
      <button
        onclick={toggleLoop}
        class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-1.5 text-left"
      >
        {#if loop}
          <svg
            class="text-accent-text h-4 w-4 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="m5 13 4 4L19 7" />
          </svg>
        {:else}
          <span class="h-4 w-4 shrink-0"></span>
        {/if}
        {t('player.loop')}
      </button>
      <button
        onclick={() => copyUrl(false)}
        class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-1.5 text-left"
      >
        <span class="h-4 w-4 shrink-0"></span>
        {t('player.copyUrl')}
      </button>
      <button
        onclick={() => copyUrl(true)}
        class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-1.5 text-left"
      >
        <span class="h-4 w-4 shrink-0"></span>
        {t('player.copyUrlAtTime')}
      </button>
      <div class="border-line my-1.5 border-t"></div>
      <button
        onclick={() => {
          statsOpen = true;
          ctxOpen = false;
        }}
        class="hover:bg-surface-3 flex w-full items-center gap-2.5 px-3 py-1.5 text-left"
      >
        <span class="h-4 w-4 shrink-0"></span>
        {t('player.statsForNerds')}
      </button>
      {#if onReport}
        <button
          onclick={() => {
            ctxOpen = false;
            onReport?.();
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
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M5 21V4m0 0h11l-1.5 3.5L16 11H5"
            />
          </svg>
          {t('report.report')}
        </button>
      {/if}
    </div>
  {/if}

  <!-- Vollbild-Overlay: Titel/Kanal oben links + Aktionsleiste rechts -->
  {#if fullscreen}
    <div
      class="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/70 to-transparent px-6 pt-5 pb-12 transition-opacity duration-200 {controlsVisible
        ? 'opacity-100'
        : 'opacity-0'}"
    >
      {#if title}
        <p class="line-clamp-2 max-w-[70%] text-lg font-bold text-white drop-shadow">{title}</p>
      {/if}
      {#if channelName}
        {#if channelHandle}
          <a
            href="/channel/@{channelHandle}"
            class="pointer-events-auto mt-0.5 inline-block text-sm font-medium text-zinc-200 hover:text-white"
          >
            {channelName}
          </a>
        {:else}
          <span class="mt-0.5 inline-block text-sm font-medium text-zinc-300">{channelName}</span>
        {/if}
      {/if}
    </div>

    {#if fullscreenActions}
      <!-- Mobil (Landscape): über der Control-Bar verankert, wächst nach oben (kein
           Überlappen); ab sm vertikal zentriert. -->
      <div
        class="absolute right-2 bottom-20 z-20 flex flex-col items-center gap-2.5 transition-opacity duration-200 [@media(min-height:640px)]:top-1/2 [@media(min-height:640px)]:bottom-auto [@media(min-height:640px)]:-translate-y-1/2 [@media(min-height:640px)]:gap-4 {controlsVisible
          ? 'opacity-100'
          : 'pointer-events-none opacity-0'}"
      >
        {@render fullscreenActions()}
      </div>
    {/if}
  {/if}

  <!-- Control-Bar (im Vollbild größer skaliert). Fernseher-Seitenansicht:
       für die Fokus-Navigation ausgeblendet (data-tv-skip) — der Player ist
       dort EINE Kachel, OK öffnet das Vollbild mit der Leiste. -->
  <div
    data-controls
    data-tv-skip={tv.active && !tvFull ? '' : undefined}
    class="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/80 to-transparent transition-opacity duration-200 {fullscreen
      ? 'px-8 pt-14 pb-5 [&_button_svg]:h-7 [&_button_svg]:w-7 [&_input[type=range]]:w-32 [&_.time-display]:text-base'
      : 'px-3 pt-10 pb-2'} {controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'}"
  >
    <!-- Fortschrittsbalken -->
    <div
      bind:this={barEl}
      role="slider"
      aria-label={t('player.progress')}
      aria-valuemin="0"
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(currentTime)}
      aria-valuetext={t('player.progressValue', {
        current: formatDuration(currentTime),
        total: formatDuration(duration),
      })}
      tabindex="0"
      class="group/progress relative flex h-4 w-full cursor-pointer touch-none items-end outline-none"
      onpointerdown={onBarPointerDown}
      onpointermove={onBarPointerMove}
      onpointerup={onBarPointerUp}
      onpointercancel={onBarPointerUp}
      onpointerleave={onBarPointerLeave}
    >
      <div
        class="relative h-1 w-full overflow-hidden rounded-full bg-white/10 transition-[height] group-hover/progress:h-1.5"
      >
        <div class="absolute inset-y-0 left-0 bg-white/30" style="width: {bufferedPct}%"></div>
        <div class="bg-accent absolute inset-y-0 left-0" style="width: {playedPct}%"></div>
        <!-- Kapitel-Marker (Startpunkte, außer 0:00) -->
        {#if duration > 0}
          {#each chapters as chapter (chapter.start)}
            {#if chapter.start > 0 && chapter.start < duration}
              <div
                class="absolute inset-y-0 w-[3px] -translate-x-1/2 bg-white/80"
                style="left: {(chapter.start / duration) * 100}%"
              ></div>
            {/if}
          {/each}
        {/if}
      </div>
      {#if hoverX !== null && duration > 0}
        <div
          class="pointer-events-none absolute bottom-full mb-2 flex max-w-64 -translate-x-1/2 flex-col items-center rounded bg-black/85 px-2 py-1 text-center text-[11px] font-medium text-white"
          style="left: {hoverX}px"
        >
          {#if hoverChapter}
            <span class="line-clamp-2">{hoverChapter.title}</span>
          {/if}
          <span class="tabular-nums {hoverChapter ? 'text-zinc-400' : ''}"
            >{formatDuration(hoverTime)}</span
          >
        </div>
      {/if}
    </div>

    <div class="mt-1 flex items-center gap-0.5" data-controls-row>
      <!-- Vorheriges Video — nur zeigen, wenn technisch möglich -->
      {#if onPrevious && hasPrevious && !compact}
        <button
          onclick={() => onPrevious?.()}
          class="rounded-md p-1.5 hover:bg-white/10"
          aria-label={t('player.previousVideo')}
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 5v14H4V5zM20 5 9 12l11 7z" />
          </svg>
        </button>
      {/if}

      <!-- Play/Pause -->
      <button
        bind:this={playButtonEl}
        onclick={togglePlay}
        class="rounded-md p-1.5 hover:bg-white/10"
        aria-label={playing ? t('player.pause') : t('player.play')}
      >
        {#if playing}
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
          </svg>
        {:else}
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5.5v13l11-6.5z" />
          </svg>
        {/if}
      </button>

      <!-- -10s / +10s (in schmalen Einbettungen ausgeblendet; auf Mobile ebenfalls,
           damit die Leiste mit ⏮/⏭ nicht zu lang wird — die Zeitleiste bleibt) -->
      {#if !compact}
        <button
          onclick={() => skip(-playerPrefs.seekSeconds)}
          class="rounded-md p-1.5 hover:bg-white/10 max-sm:hidden"
          aria-label={t('player.seekBack')}
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M12 4.5A7.5 7.5 0 1 1 4.5 12" />
            <path stroke-linecap="round" d="M12 1.5 8.5 4.5 12 7.5" />
            <text
              x="12"
              y="15.5"
              text-anchor="middle"
              font-size="7.5"
              font-weight="700"
              fill="currentColor"
              stroke="none">10</text
            >
          </svg>
        </button>
        <button
          onclick={() => skip(playerPrefs.seekSeconds)}
          class="rounded-md p-1.5 hover:bg-white/10 max-sm:hidden"
          aria-label={t('player.seekForward')}
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M12 4.5a7.5 7.5 0 1 0 7.5 7.5" />
            <path stroke-linecap="round" d="m12 1.5 3.5 3L12 7.5" />
            <text
              x="12"
              y="15.5"
              text-anchor="middle"
              font-size="7.5"
              font-weight="700"
              fill="currentColor"
              stroke="none">10</text
            >
          </svg>
        </button>
      {/if}

      <!-- Nächstes Video (Warteschlange / Weitere-Videos / Verlauf) — nur wenn möglich -->
      {#if onNext && hasNext && !compact}
        <button
          onclick={() => onNext?.()}
          class="rounded-md p-1.5 hover:bg-white/10"
          aria-label={t('player.nextVideo')}
        >
          <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
            <path d="M18 5v14h2V5zM4 5l11 7L4 19z" />
          </svg>
        </button>
      {/if}

      <!-- Lautstärke -->
      <button
        onclick={toggleMute}
        class="rounded-md p-1.5 hover:bg-white/10"
        aria-label={muted || volume === 0 ? t('player.unmute') : t('player.mute')}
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
      <!-- Volume-Slider nur ab sm — auf schmalen Screens regelt das OS/Buttons,
           das schafft Platz, damit die Steuerleiste nicht umbricht -->
      <!-- Fernseher: Lautstärke regelt die Fernbedienung (data-tv-hide) -->
      <input
        type="range"
        min="0"
        max="1"
        step="0.05"
        value={muted ? 0 : volume}
        oninput={onVolumeInput}
        data-tv-hide
        class="accent-accent h-1 w-20 cursor-pointer {compact ? 'hidden' : 'hidden sm:block'}"
        aria-label={t('player.volume')}
      />

      <!-- Zeitanzeige (nie umbrechen) -->
      <span class="time-display px-2 text-xs whitespace-nowrap text-zinc-200 tabular-nums">
        {formatDuration(currentTime)} / {formatDuration(duration)}
      </span>

      <div class="ml-auto flex items-center gap-0.5">
        <!-- Auf dem Fernseher abspielen (nur wenn es einen gibt; nie auf dem Fernseher) -->
        {#if castItem && !compact}
          <CastButton
            place="player"
            item={castItem}
            startAt={() => videoEl?.currentTime ?? 0}
            class="rounded-md p-1.5 hover:bg-white/10"
          />
        {/if}
        <!-- Einstellungen -->
        <div class="relative" bind:this={settingsWrapEl}>
          <button
            onclick={() => {
              if (!settingsOpen && settingsWrapEl) {
                const rect = settingsWrapEl.getBoundingClientRect();
                const above = rect.top;
                const below = window.innerHeight - rect.bottom;
                settingsMenuUp = above >= below;
                settingsMenuMaxH = Math.max(160, Math.round((settingsMenuUp ? above : below) - 16));
              }
              settingsOpen = !settingsOpen;
              settingsView = 'main';
            }}
            class="rounded-md p-1.5 hover:bg-white/10 {settingsOpen ? 'bg-white/10' : ''}"
            aria-label={t('player.settings')}
            aria-expanded={settingsOpen}
          >
            <svg
              class="h-5 w-5 transition-transform {settingsOpen ? 'rotate-45' : ''}"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <circle cx="12" cy="12" r="3" />
              <path
                d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
              />
            </svg>
          </button>
          {#if settingsOpen}
            <div
              style="max-height: {settingsMenuMaxH ?? 320}px"
              class="border-line bg-surface-2/95 absolute right-0 z-30 w-60 overflow-y-auto rounded-xl border py-1.5 text-sm shadow-xl backdrop-blur {settingsMenuUp
                ? 'bottom-full mb-2'
                : 'top-full mt-2'}"
            >
              {#if settingsView === 'main'}
                <button
                  onclick={toggleAutoplay}
                  role="switch"
                  aria-checked={playerPrefs.autoplayNext}
                  class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-2 text-left"
                >
                  {t('player.autoplay')}
                  <span
                    class="ml-auto inline-flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors {playerPrefs.autoplayNext
                      ? 'bg-accent'
                      : 'bg-zinc-600'}"
                  >
                    <span
                      class="h-4 w-4 rounded-full bg-white transition-transform {playerPrefs.autoplayNext
                        ? 'translate-x-4'
                        : 'translate-x-0'}"
                    ></span>
                  </span>
                </button>
                <button
                  onclick={() => (settingsView = 'speed')}
                  class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-2 text-left"
                >
                  {t('player.speed')}
                  <span class="ml-auto flex items-center gap-1 text-xs text-zinc-400">
                    {rateLabel}
                    <svg
                      class="h-3.5 w-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <path stroke-linecap="round" d="m9 6 6 6-6 6" />
                    </svg>
                  </span>
                </button>
                {#if captions.length > 0}
                  <button
                    onclick={() => (settingsView = 'captions')}
                    class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-2 text-left"
                  >
                    {t('player.captions')}
                    <span class="ml-auto flex items-center gap-1 text-xs text-zinc-400">
                      {captionLabelActive}
                      <svg
                        class="h-3.5 w-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                      >
                        <path stroke-linecap="round" d="m9 6 6 6-6 6" />
                      </svg>
                    </span>
                  </button>
                {/if}
                {#if levels.length > 0}
                  <button
                    onclick={() => (settingsView = 'quality')}
                    class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-2 text-left"
                  >
                    {t('player.quality')}
                    <span class="ml-auto flex items-center gap-1 text-xs text-zinc-400">
                      {qualityLabel}
                      <svg
                        class="h-3.5 w-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                      >
                        <path stroke-linecap="round" d="m9 6 6 6-6 6" />
                      </svg>
                    </span>
                  </button>
                {/if}
              {:else if settingsView === 'captions'}
                <button
                  onclick={() => (settingsView = 'main')}
                  class="hover:bg-surface-3 border-line flex w-full items-center gap-2 border-b px-3 py-2 text-left font-medium"
                >
                  <svg
                    class="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path stroke-linecap="round" d="m15 6-6 6 6 6" />
                  </svg>
                  {t('player.captions')}
                </button>
                {#each [null, ...captions.map((c) => c.lang)] as lang (lang ?? 'off')}
                  <button
                    onclick={() => (activeCaptionLang = lang)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-1.5 text-left"
                  >
                    {#if activeCaptionLang === lang}
                      <svg
                        class="text-accent-text h-4 w-4 shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                      >
                        <path stroke-linecap="round" d="m5 13 4 4L19 7" />
                      </svg>
                    {:else}
                      <span class="h-4 w-4 shrink-0"></span>
                    {/if}
                    {lang === null
                      ? t('player.captionsOff')
                      : (captions.find((c) => c.lang === lang)?.label ?? lang)}
                  </button>
                {/each}
              {:else if settingsView === 'speed'}
                <button
                  onclick={() => (settingsView = 'main')}
                  class="hover:bg-surface-3 border-line flex w-full items-center gap-2 border-b px-3 py-2 text-left font-semibold"
                >
                  <svg
                    class="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path stroke-linecap="round" d="m15 6-6 6 6 6" />
                  </svg>
                  {t('player.speed')}
                </button>
                {#each playbackRates as rate (rate)}
                  <button
                    onclick={() => setRate(rate)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-1.5 text-left"
                  >
                    {#if playbackRate === rate}
                      <svg
                        class="text-accent-text h-4 w-4 shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                      >
                        <path stroke-linecap="round" d="m5 13 4 4L19 7" />
                      </svg>
                    {:else}
                      <span class="h-4 w-4 shrink-0"></span>
                    {/if}
                    {rate === 1 ? t('player.speedNormal') : `${rate}×`}
                  </button>
                {/each}
              {:else}
                <button
                  onclick={() => (settingsView = 'main')}
                  class="hover:bg-surface-3 border-line flex w-full items-center gap-2 border-b px-3 py-2 text-left font-semibold"
                >
                  <svg
                    class="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path stroke-linecap="round" d="m15 6-6 6 6 6" />
                  </svg>
                  {t('player.quality')}
                </button>
                <button
                  onclick={() => setQuality(-1)}
                  class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-1.5 text-left"
                >
                  {#if selectedLevel === -1}
                    <svg
                      class="text-accent-text h-4 w-4 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <path stroke-linecap="round" d="m5 13 4 4L19 7" />
                    </svg>
                  {:else}
                    <span class="h-4 w-4 shrink-0"></span>
                  {/if}
                  {t('player.qualityAuto')}
                </button>
                {#each levels as level, i (i)}
                  <button
                    onclick={() => setQuality(i)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-1.5 text-left"
                  >
                    {#if selectedLevel === i}
                      <svg
                        class="text-accent-text h-4 w-4 shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                      >
                        <path stroke-linecap="round" d="m5 13 4 4L19 7" />
                      </svg>
                    {:else}
                      <span class="h-4 w-4 shrink-0"></span>
                    {/if}
                    {level.height}p
                  </button>
                {/each}
              {/if}
            </div>
          {/if}
        </div>

        <!-- Bild-im-Bild (nur wenn in den Einstellungen aktiviert) -->
        {#if pipSupported && playerPrefs.pip && !compact}
          <button
            onclick={togglePip}
            data-tv-hide
            class="rounded-md p-1.5 hover:bg-white/10"
            aria-label={t('player.pip')}
          >
            <svg
              class="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <rect
                x="12.5"
                y="12"
                width="6"
                height="4.5"
                rx="1"
                fill="currentColor"
                stroke="none"
              />
            </svg>
          </button>
        {/if}

        <!-- Kinomodus (im Vollbild sinnlos → ausgeblendet) -->
        {#if showTheaterButton && !fullscreen}
          <button
            onclick={() => (theater = !theater)}
            class="hidden rounded-md p-1.5 hover:bg-white/10 lg:block"
            aria-label={theater ? t('player.theaterOff') : t('player.theater')}
            aria-pressed={theater}
          >
            {#if theater}
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="4" y="8" width="16" height="8" rx="1.5" />
              </svg>
            {:else}
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="2.5" y="6.5" width="19" height="11" rx="1.5" />
              </svg>
            {/if}
          </button>
        {/if}

        <!-- Vollbild -->
        <button
          onclick={toggleFullscreen}
          class="rounded-md p-1.5 hover:bg-white/10"
          aria-label={fullscreen ? t('player.fullscreenOff') : t('player.fullscreen')}
        >
          {#if fullscreen}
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
    </div>
  </div>
</div>
