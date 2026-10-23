// Fernseher-Seite von „Auf dem Fernseher abspielen" (Cast).
//
// Läuft, solange die Fernseher-Oberfläche aktiv ist (tv.active): meldet dieses
// Gerät beim Server als Bildschirm an (ID + Geheimnis im localStorage), hält
// eine WebSocket-Verbindung, führt die Befehle der Handys aus und meldet den
// Zustand des laufenden Players zurück.
//
// Die Player (Player, ShortPlayer, LivePlayer) melden sich selbst über
// registerCastPlayer() an, sobald sie auf dem Fernseher laufen — der Empfänger
// kennt sie nicht direkt, nur ihre Griffe (play/pause/seek …).
//
// Ist die Seite im Hintergrund (HOME-Taste), trennt der Fernseher die Verbindung:
// Er gilt dann als „nicht erreichbar", statt Befehle anzunehmen, die niemand
// sieht. Ablauf und Protokoll: docs/cast.md.

import { untrack } from 'svelte';
import { goto } from '$app/navigation';
import { page } from '$app/state';
import type {
  CastItem,
  CastItemRef,
  CastPlaybackStatus,
  CastReport,
  CastScreenCommand,
  CastScreenEvent,
  CastUserInfo,
} from '@meshtube/shared';
import { CAST_QUEUE_LIMIT } from '@meshtube/shared/constants';
import { apiFetch, wsUrl } from '#lib/api.ts';
import { readPlayContext, withPlayContext } from '#lib/playContext.ts';
import { t } from '#lib/i18n/index.svelte.ts';
import { clearQueue, enqueueItem, queue, removeFromQueue } from '#lib/queue.svelte.ts';
import { toast } from '#lib/ui.svelte.ts';
import { castItemPath, castRefKey, sameCastRef } from './common';

const STORAGE_KEY = 'mt_cast_screen';
/** Während der Wiedergabe meldet der Fernseher spätestens in diesem Takt seine Position. */
const HEARTBEAT_MS = 5000;
/** So lange darf ein per Cast geladener Player nach dem Seitenwechsel noch „selbst starten". */
const AUTOPLAY_WINDOW_MS = 30_000;
/** Nach dem Verbinden melden die Server-Instanzen die Handys erneut — keine Toasts dafür. */
const WELCOME_QUIET_MS = 3000;

export interface CastPlayerSnapshot {
  status: Extract<CastPlaybackStatus, 'playing' | 'paused' | 'buffering' | 'ended'>;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  canSeek: boolean;
  canNext: boolean;
  canPrevious: boolean;
  /** Warnschirm (sensibler Inhalt) liegt davor — Abspielen erst nach Bestätigung am Fernseher */
  blocked?: boolean;
}

/** Griff, über den der Empfänger einen Player steuert. */
export interface CastPlayerHandle {
  item: CastItemRef;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  skip(seconds: number): void;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  next?(): void;
  previous?(): void;
  snapshot(): CastPlayerSnapshot;
}

interface StoredScreen {
  id: string;
  secret: string;
}

export const castReceiver = $state({
  /** WebSocket steht und der Server hat diesen Fernseher angenommen */
  connected: false,
  screenId: null as string | null,
  name: '',
  /** Konten, die gerade eine Fernbedienung offen haben (je Konto einmal) */
  controllers: [] as CastUserInfo[],
});

// ── Zugangsdaten dieses Fernsehers ──────────────────────────────────

function loadStored(): StoredScreen | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredScreen> | null;
    return typeof parsed?.id === 'string' && typeof parsed.secret === 'string'
      ? { id: parsed.id, secret: parsed.secret }
      : null;
  } catch {
    return null;
  }
}

function saveStored(screen: StoredScreen | null): void {
  try {
    if (screen) localStorage.setItem(STORAGE_KEY, JSON.stringify(screen));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ohne localStorage registriert sich der Fernseher bei jedem Start neu */
  }
}

/** Name für neue Fernseher: das Gerätemodell aus dem User-Agent (wie beim Anmeldecode). */
function defaultScreenName(): string {
  if (typeof navigator !== 'undefined') {
    const model = /Android [\d.]+; ([^;)]+?)(?: Build\/|\))/.exec(navigator.userAgent)?.[1]?.trim();
    if (model && model.length <= 60) return model;
  }
  return t('cast.defaultScreenName');
}

let registering: Promise<StoredScreen | null> | null = null;

/** Zugangsdaten — registriert den Fernseher beim ersten Aufruf. */
function ensureScreen(): Promise<StoredScreen | null> {
  const stored = loadStored();
  if (stored) return Promise.resolve(stored);
  registering ??= (async () => {
    try {
      const res = await apiFetch('/api/v1/cast/screens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: defaultScreenName() }),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { screenId: string; secret: string; name: string };
      const screen = { id: body.screenId, secret: body.secret };
      saveStored(screen);
      castReceiver.screenId = screen.id;
      castReceiver.name = body.name;
      return screen;
    } catch {
      return null;
    } finally {
      registering = null;
    }
  })();
  return registering;
}

/** Zugangsdaten für Anfragen des Fernsehers selbst (Kopplungsseite). */
export async function castScreenAuth(): Promise<{ screenId: string; secret: string } | null> {
  const screen = await ensureScreen();
  return screen ? { screenId: screen.id, secret: screen.secret } : null;
}

/** Der Server kennt den Fernseher nicht mehr (DB zurückgesetzt) → neu registrieren. */
export function forgetCastScreen(): void {
  saveStored(null);
  castReceiver.screenId = null;
}

// eslint-disable-next-line svelte/prefer-svelte-reactivity -- Rückruf-Liste, kein reaktiver State
const linkedListeners = new Set<() => void>();

/** Benachrichtigung, sobald sich ein Handy per Code gekoppelt hat (Kopplungsseite). */
export function onCastLinked(listener: () => void): () => void {
  linkedListeners.add(listener);
  return () => linkedListeners.delete(listener);
}

// ── Player ──────────────────────────────────────────────────────────

let player: CastPlayerHandle | null = null;
/** Element, das gerade geladen wird (Seitenwechsel läuft, Player noch nicht da) */
let loading: CastItemRef | null = null;
let loadError: CastReport['error'] = null;
let pendingAutoplay: { key: string; at: number } | null = null;

/** Player meldet sich an (auf dem Fernseher). Rückgabe: abmelden. */
export function registerCastPlayer(handle: CastPlayerHandle): () => void {
  player = handle;
  if (sameCastRef(loading, handle.item)) loading = null;
  loadError = null;
  scheduleReport();
  return () => {
    if (player !== handle) return;
    player = null;
    scheduleReport();
  };
}

/** Player meldet eine Änderung (Play/Pause/Seek/Lautstärke …). */
export function castPlayerChanged(): void {
  scheduleReport();
}

/** Wiedergabe gescheitert (Quelle nicht ladbar) — das Handy soll es erfahren. */
export function castPlaybackFailed(item: CastItemRef): void {
  if (!sameCastRef(player?.item, item)) return;
  loadError = 'PLAYBACK_FAILED';
  scheduleReport();
}

/**
 * Player fragt beim Start: Wurde ich eben per Cast gestartet? Dann spielt er
 * sofort — unabhängig von der Autoplay-Einstellung des Fernsehers.
 */
export function consumeCastAutoplay(item: CastItemRef | null | undefined): boolean {
  if (!item || !pendingAutoplay) return false;
  if (pendingAutoplay.key !== castRefKey(item)) return false;
  const fresh = Date.now() - pendingAutoplay.at < AUTOPLAY_WINDOW_MS;
  pendingAutoplay = null;
  return fresh;
}

/** Wie consumeCastAutoplay, aber nur über die ID (Art egal) — für den Shorts-Feed. */
export function consumeCastAutoplayId(id: string | null | undefined): boolean {
  if (!id || !pendingAutoplay || !pendingAutoplay.key.endsWith(`:${id}`)) return false;
  const fresh = Date.now() - pendingAutoplay.at < AUTOPLAY_WINDOW_MS;
  pendingAutoplay = null;
  return fresh;
}

/**
 * Nach dem Ende weiter, auch wenn Autoplay aus ist? Ja, solange ein Handy
 * steuert und etwas in der Warteschlange liegt — eine vom Handy gefüllte
 * Warteschlange soll durchlaufen (wie bei YouTube).
 */
export function castWantsAutoAdvance(): boolean {
  return castReceiver.connected && castReceiver.controllers.length > 0 && queue.items.length > 0;
}

// ── Zustandsmeldung ─────────────────────────────────────────────────

let socket: WebSocket | null = null;
let reportTimer: ReturnType<typeof setTimeout> | null = null;

function seconds(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.min(value, 7 * 24 * 3600) : 0;
}

function buildReport(): CastReport {
  const snap = player?.snapshot() ?? null;
  const item = player?.item ?? loading;
  let status: CastPlaybackStatus = snap?.status ?? (loading ? 'loading' : 'idle');
  if (loadError) status = 'error';
  return {
    status,
    item: item ? { kind: item.kind, id: item.id } : null,
    currentTime: seconds(snap?.currentTime ?? 0),
    duration: seconds(snap?.duration ?? 0),
    volume: Math.min(1, Math.max(0, snap?.volume ?? 1)),
    muted: snap?.muted ?? false,
    queue: queue.items.slice(0, CAST_QUEUE_LIMIT).map((entry) => entry.id),
    canSeek: snap?.canSeek ?? false,
    canNext: snap?.canNext ?? false,
    canPrevious: snap?.canPrevious ?? false,
    error: loadError ?? (snap?.blocked ? 'CONFIRM_ON_TV' : null),
  };
}

function sendReport(): void {
  if (reportTimer) clearTimeout(reportTimer);
  reportTimer = null;
  if (!socket || socket.readyState !== WebSocket.OPEN || !castReceiver.connected) return;
  try {
    socket.send(JSON.stringify({ type: 'state', state: buildReport() }));
  } catch {
    /* Verbindung bricht gerade ab — onclose verbindet neu */
  }
}

/**
 * Kurz gebündelt melden — ein Sprung feuert seeking, timeupdate, seeked …
 * untrack: Die Player rufen das auch aus ihren $effects; ohne untrack hinge
 * jeder dieser Effekte am Verbindungsstatus und liefe bei jedem Verbinden neu.
 */
function scheduleReport(): void {
  if (reportTimer || !untrack(() => castReceiver.connected)) return;
  reportTimer = setTimeout(sendReport, 150);
}

// ── Befehle ─────────────────────────────────────────────────────────

async function loadItem(item: CastItem, startAt?: number, list?: string): Promise<void> {
  loadError = null;
  // Läuft genau das schon? Dann nur springen und weiterspielen.
  if (player && sameCastRef(player.item, item)) {
    if (startAt !== undefined && player.snapshot().canSeek) player.seek(startAt);
    player.play();
    return;
  }
  loading = { kind: item.kind, id: item.id };
  pendingAutoplay = { key: castRefKey(item), at: Date.now() };
  sendReport();
  // Aus einer Liste gestartet (Playlist/Tag/Suche): Die Seite am Fernseher
  // spielt sie dann der Reihe nach — geladen mit den Rechten DES FERNSEHERS.
  // Nur die bekannten Listen-Parameter übernehmen, nie beliebige Query-Teile.
  const context = list && item.kind !== 'live' ? readPlayContext(new URLSearchParams(list)) : null;
  const path = withPlayContext(castItemPath(item), context);
  // Startzeit über ?t= — die liest der Player beim Start selbst (Shorts/Live
  // haben keine sinnvolle Startzeit)
  const withTime = startAt !== undefined && startAt >= 1 && item.kind !== 'live' && !item.isShort;
  try {
    await goto(
      withTime ? `${path}${path.includes('?') ? '&' : '?'}t=${Math.floor(startAt)}` : path,
    );
  } catch {
    /* Navigation abgelöst (schon der nächste Befehl) */
  }
  // Seite nicht ladbar: Der Fernseher darf das Video nicht sehen (privat,
  // Kreis) oder es ist weg. Das Handy soll es erfahren statt ewig zu warten.
  if (page.error && sameCastRef(loading, item)) {
    loadError = 'NOT_AVAILABLE';
    sendReport();
  }
}

async function runCommand(command: CastScreenCommand, from: CastUserInfo): Promise<void> {
  switch (command.action) {
    case 'load':
      await loadItem(command.item, command.startAt, command.list);
      return;
    case 'enqueue': {
      const { item } = command;
      // Läuft gerade nichts, gleich starten — die Warteschlange würde sonst
      // auf ein Videoende warten, das nie kommt
      if (!player && !loading) {
        await loadItem(item);
        return;
      }
      const added = enqueueItem({
        id: item.id,
        title: item.title,
        thumbnailUrl: item.thumbnailUrl,
        durationSeconds: item.durationSeconds,
        isShort: item.isShort,
        channelName: item.channelName,
        channelHandle: item.channelHandle ?? '',
      });
      if (added) toast(t('cast.tvQueued', { name: from.name, title: item.title }), 'info');
      return;
    }
    case 'dequeue':
      removeFromQueue(command.id);
      return;
    case 'clearQueue':
      clearQueue();
      return;
    case 'play':
      player?.play();
      return;
    case 'pause':
      pendingAutoplay = null;
      player?.pause();
      return;
    case 'seek':
      player?.seek(command.time);
      return;
    case 'skip':
      player?.skip(command.seconds);
      return;
    case 'volume':
      player?.setVolume(command.volume);
      return;
    case 'mute':
      player?.setMuted(command.muted);
      return;
    case 'next':
      player?.next?.();
      return;
    case 'previous':
      player?.previous?.();
      return;
    case 'stop':
      pendingAutoplay = null;
      loading = null;
      loadError = null;
      player?.pause();
      await goto('/');
      return;
  }
}

// ── Verbindung ──────────────────────────────────────────────────────

let stopped = true;
let connecting = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 1000;
let heartbeat: ReturnType<typeof setInterval> | null = null;
let welcomeAt = 0;
let currentUserId: string | null = null;
let stopQueueWatch: (() => void) | null = null;
// Befehle strikt nacheinander: Ein „Pause" direkt nach „Laden" darf den
// Seitenwechsel nicht überholen.
let commandChain: Promise<void> = Promise.resolve();
// Zählt Verbindungen je Konto (zwei Tabs = ein Handy in der Anzeige). Reaktiv
// ist nur die daraus abgeleitete Liste castReceiver.controllers.
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- interner Zähler, kein reaktiver State
const controllerCounts = new Map<string, { info: CastUserInfo; count: number }>();

function syncControllers(): void {
  castReceiver.controllers = [...controllerCounts.values()].map((entry) => entry.info);
}

function resetConnectionState(): void {
  castReceiver.connected = false;
  controllerCounts.clear();
  syncControllers();
}

function onEvent(event: CastScreenEvent): void {
  switch (event.type) {
    case 'welcome':
      retryDelay = 1000;
      welcomeAt = Date.now();
      castReceiver.connected = true;
      castReceiver.screenId = event.screen.id;
      castReceiver.name = event.screen.name;
      controllerCounts.clear();
      syncControllers();
      scheduleReport();
      return;
    case 'error':
      // Der Server schließt gleich; beim nächsten Versuch neu registrieren
      if (event.code === 'UNKNOWN_SCREEN') forgetCastScreen();
      return;
    case 'controller': {
      const entry = controllerCounts.get(event.user.id);
      const quiet = Date.now() - welcomeAt < WELCOME_QUIET_MS;
      if (event.event === 'joined') {
        if (entry) entry.count++;
        else {
          controllerCounts.set(event.user.id, { info: event.user, count: 1 });
          if (!quiet) toast(t('cast.tvControllerJoined', { name: event.user.name }), 'info');
        }
        // Das neue Handy soll sofort den echten Stand sehen
        scheduleReport();
      } else if (entry) {
        entry.count--;
        if (entry.count <= 0) {
          controllerCounts.delete(event.user.id);
          toast(t('cast.tvControllerLeft', { name: event.user.name }), 'info');
        }
      }
      syncControllers();
      return;
    }
    case 'linked':
      toast(t('cast.tvLinked', { name: event.user.name }), 'success');
      for (const listener of linkedListeners) listener();
      return;
    case 'command': {
      const { command, from } = event;
      commandChain = commandChain
        .then(() => runCommand(command, from))
        .catch(() => {})
        .then(() => scheduleReport());
      return;
    }
  }
}

async function connect(): Promise<void> {
  if (stopped || socket || connecting) return;
  if (document.visibilityState === 'hidden') return;
  connecting = true;
  const creds = await ensureScreen();
  connecting = false;
  if (stopped || socket) return;
  if (!creds) {
    scheduleReconnect();
    return;
  }
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl('/api/v1/cast/screen'));
  } catch {
    scheduleReconnect();
    return;
  }
  socket = ws;
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'hello', screenId: creds.id, secret: creds.secret }));
  };
  ws.onmessage = (message) => {
    if (socket !== ws) return;
    let event: CastScreenEvent;
    try {
      event = JSON.parse(String(message.data)) as CastScreenEvent;
    } catch {
      return;
    }
    onEvent(event);
  };
  ws.onclose = () => {
    // Bewusst ersetzte/geschlossene Verbindungen räumen selbst auf
    if (socket !== ws) return;
    socket = null;
    resetConnectionState();
    scheduleReconnect();
  };
}

function scheduleReconnect(): void {
  if (stopped || retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void connect();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 30_000);
}

function closeSocket(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const ws = socket;
  socket = null;
  resetConnectionState();
  try {
    ws?.close(1000);
  } catch {
    /* schon zu */
  }
}

function onVisibility(): void {
  // Im Hintergrund (HOME) ist niemand vor dem Bild — dann lieber „nicht
  // erreichbar" als Befehle annehmen, die ins Leere laufen.
  if (document.visibilityState === 'hidden') closeSocket();
  else void connect();
}

/**
 * Konto am Fernseher gewechselt (An-/Abmelden): neu verbinden, damit der
 * Server erfährt, wessen Handys ihn ohne Kopplung sehen dürfen.
 */
export function setCastReceiverUser(userId: string | null): void {
  if (currentUserId === userId) return;
  currentUserId = userId;
  if (stopped) return;
  closeSocket();
  retryDelay = 1000;
  void connect();
}

/** Einmal im Root-Layout, solange die Fernseher-Oberfläche aktiv ist. */
export function startCastReceiver(userId: string | null): () => void {
  if (!stopped) return stopCastReceiver;
  stopped = false;
  currentUserId = userId;
  retryDelay = 1000;
  document.addEventListener('visibilitychange', onVisibility);
  // Positionsmeldung während der Wiedergabe — nur, wenn jemand zusieht
  heartbeat = setInterval(() => {
    if (castReceiver.controllers.length > 0 && player?.snapshot().status === 'playing') {
      sendReport();
    }
  }, HEARTBEAT_MS);
  // Warteschlange geändert (auch am Fernseher selbst) → melden
  stopQueueWatch = $effect.root(() => {
    $effect(() => {
      void queue.items.map((entry) => entry.id).join(',');
      scheduleReport();
    });
  });
  void connect();
  return stopCastReceiver;
}

export function stopCastReceiver(): void {
  if (stopped) return;
  stopped = true;
  document.removeEventListener('visibilitychange', onVisibility);
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  stopQueueWatch?.();
  stopQueueWatch = null;
  if (reportTimer) clearTimeout(reportTimer);
  reportTimer = null;
  closeSocket();
}
