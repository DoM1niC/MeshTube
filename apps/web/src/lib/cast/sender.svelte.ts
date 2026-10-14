// Handy-Seite von „Auf dem Fernseher abspielen" (Cast): welche Fernseher sich
// steuern lassen, die Verbindung zu EINEM davon (WebSocket) und die Befehle
// der Fernbedienung. Die Oberfläche (Auswahl, Fernbedienung auf der
// Watch-Seite, Leiste unten) liest nur den Zustand `cast`.
//
// Eine laufende Verbindung überlebt das Neuladen (localStorage), aber nur,
// wenn der Fernseher dann noch erreichbar ist — sonst hinge die Watch-Seite
// in der Fernbedienung, obwohl dort niemand mehr zuschaut. Aus demselben Grund
// endet die Verbindung von selbst, wenn der Fernseher länger weg ist.

import type {
  CastCommand,
  CastControllerEvent,
  CastItemRef,
  CastScreenInfo,
  CastState,
} from '@meshtube/shared';
import { apiFetch, wsUrl } from '#lib/api.ts';
import { t } from '#lib/i18n/index.svelte.ts';
import { miniClose } from '#lib/miniplayer.svelte.ts';
import { toast } from '#lib/ui.svelte.ts';
import { castRefKey, sameCastRef } from './common';

const SESSION_KEY = 'mt_cast_session';
/** So lange darf der Fernseher weg sein, bevor die Verbindung endet. */
const OFFLINE_GRACE_MS = 45_000;
/** Liste der Fernseher höchstens so oft beim Zurückkehren in die App auffrischen. */
const REFRESH_MIN_MS = 30_000;
/** Ein Befehl „Laden" gilt so lange als unterwegs (Anzeige „Wird geladen …"). */
const LOADING_TIMEOUT_MS = 20_000;

export interface CastSession {
  screenId: string;
  name: string;
  /** WebSocket steht und der Server hat die Verbindung angenommen */
  ready: boolean;
  /** Der Fernseher selbst ist verbunden (MeshTube dort geöffnet) */
  online: boolean;
  state: CastState | null;
  /** performance.now() beim Eingang von `state` — Basis der Positions-Hochrechnung */
  stateAt: number;
  /** Eben gestartet, der Fernseher hat es noch nicht gemeldet */
  loading: CastItemRef | null;
}

export const cast = $state({
  screens: [] as CastScreenInfo[],
  /** Liste mindestens einmal geladen */
  loaded: false,
  session: null as CastSession | null,
  /** So viele Fernbedienungen (CastRemote) sind gerade im Bild */
  remotesVisible: 0,
  picker: {
    open: false,
    /** Soll nach der Auswahl sofort abgespielt werden (Cast-Knopf im Player) */
    item: null as CastItemRef | null,
    startAt: undefined as number | undefined,
    /** Liste, aus der das Element kommt (playContextQuery) */
    list: null as string | null,
  },
});

let userId: string | null = null;
let socket: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryCount = 0;
let offlineTimer: ReturnType<typeof setTimeout> | null = null;
let loadingTimer: ReturnType<typeof setTimeout> | null = null;
let lastRefresh = 0;
let pending: CastCommand[] = [];
let lastErrorKey = '';
// Inhalt der gerade offenen Seite (Watch/Remote/Live) — verbindet man sich über
// den Knopf in der Kopfleiste, wandert er zum Fernseher, sofern dort nichts läuft
let pageItem: { item: CastItemRef; startAt: () => number; list: string | null } | null = null;
let loadPageItemOnWelcome = false;

// ── gemerkte Verbindung ─────────────────────────────────────────────

function loadSaved(): { screenId: string; userId: string } | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    const parsed = raw ? (JSON.parse(raw) as { screenId?: unknown; userId?: unknown }) : null;
    return typeof parsed?.screenId === 'string' && typeof parsed.userId === 'string'
      ? { screenId: parsed.screenId, userId: parsed.userId }
      : null;
  } catch {
    return null;
  }
}

function saveSaved(value: { screenId: string; userId: string } | null): void {
  try {
    if (value) localStorage.setItem(SESSION_KEY, JSON.stringify(value));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* ohne localStorage endet die Verbindung eben beim Neuladen */
  }
}

// ── Liste der Fernseher ─────────────────────────────────────────────

export async function refreshCastScreens(): Promise<void> {
  if (!userId) return;
  lastRefresh = Date.now();
  try {
    const res = await apiFetch('/api/v1/cast/screens');
    if (!res.ok) return;
    const body = (await res.json()) as { items: CastScreenInfo[] };
    if (!userId) return;
    cast.screens = body.items;
    cast.loaded = true;
    const session = cast.session;
    if (session) {
      const screen = body.items.find((s) => s.id === session.screenId);
      if (screen) session.name = screen.name;
      // Kopplung inzwischen gelöst (am Fernseher oder auf einem anderen Gerät)
      else endCastSession(t('cast.sessionRevoked'));
    }
  } catch {
    /* offline — die Liste bleibt, wie sie war */
  }
}

// ── Verbindung ──────────────────────────────────────────────────────

function clearTimers(): void {
  if (retryTimer) clearTimeout(retryTimer);
  if (offlineTimer) clearTimeout(offlineTimer);
  if (loadingTimer) clearTimeout(loadingTimer);
  retryTimer = offlineTimer = loadingTimer = null;
}

function closeSocket(): void {
  const ws = socket;
  socket = null;
  try {
    ws?.close(1000);
  } catch {
    /* schon zu */
  }
}

/** Verbindung beenden (Trennen, Kopplung gelöst, Fernseher weg). */
export function endCastSession(message?: string): void {
  const had = cast.session !== null;
  clearTimers();
  closeSocket();
  pending = [];
  cast.session = null;
  saveSaved(null);
  if (had && message) toast(message, 'info');
}

function updateOfflineTimer(): void {
  const session = cast.session;
  if (!session || session.online || !session.ready) {
    if (offlineTimer) clearTimeout(offlineTimer);
    offlineTimer = null;
    return;
  }
  if (offlineTimer) return;
  const name = session.name;
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    if (cast.session && !cast.session.online) {
      endCastSession(t('cast.sessionEndedOffline', { name }));
    }
  }, OFFLINE_GRACE_MS);
}

function setState(state: CastState | null): void {
  const session = cast.session;
  if (!session) return;
  session.state = state;
  session.stateAt = performance.now();
  if (state && session.loading && sameCastRef(state.item, session.loading)) {
    if (state.status !== 'loading') session.loading = null;
  }
  // Fehler am Fernseher einmal melden (nicht bei jeder Positionsmeldung)
  if (state?.status === 'error' && state.item) {
    const key = `${castRefKey(state.item)}:${state.error}`;
    if (key !== lastErrorKey) {
      lastErrorKey = key;
      session.loading = null;
      toast(
        state.error === 'NOT_AVAILABLE' ? t('cast.errorTvNoAccess') : t('cast.errorPlayback'),
        'error',
      );
    }
  } else if (state?.status !== 'loading') {
    lastErrorKey = '';
  }
}

function handleError(code: string): void {
  switch (code) {
    case 'SCREEN_OFFLINE':
      if (cast.session) cast.session.loading = null;
      toast(t('cast.errorOffline'), 'error');
      return;
    case 'NOT_AVAILABLE':
      if (cast.session) cast.session.loading = null;
      toast(t('cast.errorNotAvailable'), 'error');
      return;
    case 'QUEUE_UNSUPPORTED':
      toast(t('cast.errorQueueUnsupported'), 'error');
      return;
    case 'RATE_LIMITED':
      toast(t('cast.errorRateLimited'), 'error');
      return;
    case 'REVOKED':
    case 'NOT_FOUND':
    case 'UNAUTHORIZED':
      // Die Verbindung wird gleich geschlossen — onclose beendet die Sitzung
      return;
    default:
      toast(t('cast.errorGeneric'), 'error');
  }
}

function onEvent(event: CastControllerEvent): void {
  const session = cast.session;
  if (!session) return;
  switch (event.type) {
    case 'welcome': {
      retryCount = 0;
      session.ready = true;
      session.name = event.screen.name;
      session.online = event.online;
      setState(event.state);
      updateOfflineTimer();
      flushPending();
      // Über die Kopfleiste verbunden, während hier ein Video offen ist: Das
      // wandert zum Fernseher — aber nur, wenn dort gerade nichts läuft. Einen
      // laufenden Film der anderen ersetzt erst ein bewusster Tipp.
      const idle = !event.state || ['idle', 'ended', 'error'].includes(event.state.status);
      if (loadPageItemOnWelcome && pageItem && event.online && idle) {
        castLoad(pageItem.item, pageItem.startAt(), pageItem.list);
      }
      loadPageItemOnWelcome = false;
      return;
    }
    case 'state':
      setState(event.state);
      return;
    case 'presence':
      session.online = event.online;
      updateOfflineTimer();
      return;
    case 'error':
      handleError(event.code);
      return;
  }
}

function connectSocket(): void {
  const session = cast.session;
  if (!session || socket) return;
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl(`/api/v1/cast/remote/${encodeURIComponent(session.screenId)}`));
  } catch {
    scheduleRetry();
    return;
  }
  socket = ws;
  ws.onmessage = (message) => {
    if (socket !== ws) return;
    try {
      onEvent(JSON.parse(String(message.data)) as CastControllerEvent);
    } catch {
      /* defekte Nachricht ignorieren */
    }
  };
  ws.onclose = (close) => {
    if (socket !== ws) return;
    socket = null;
    if (cast.session) cast.session.ready = false;
    // Keine Berechtigung (mehr): Kopplung gelöst, abgemeldet, Fernseher gelöscht
    if (close.code === 4401 || close.code === 4403 || close.code === 4404) {
      endCastSession(t('cast.sessionRevoked'));
      return;
    }
    scheduleRetry();
  };
}

function scheduleRetry(): void {
  if (!cast.session || retryTimer) return;
  // Server dauerhaft weg (Neustart dauert, Netz fehlt): nach einigen Versuchen aufgeben
  if (retryCount >= 6) {
    endCastSession(t('cast.sessionEndedOffline', { name: cast.session.name }));
    return;
  }
  const delay = Math.min(1000 * 2 ** retryCount, 15_000);
  retryCount++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connectSocket();
  }, delay);
}

function flushPending(): void {
  if (!socket || socket.readyState !== WebSocket.OPEN || !cast.session?.ready) return;
  const queued = pending;
  pending = [];
  for (const command of queued) socket.send(JSON.stringify({ type: 'command', command }));
}

function startSession(screenId: string, name: string): void {
  endCastSession();
  // Ein kleiner Player unten rechts spielt sonst parallel weiter
  miniClose();
  cast.session = {
    screenId,
    name,
    ready: false,
    online: false,
    state: null,
    stateAt: 0,
    loading: null,
  };
  if (userId) saveSaved({ screenId, userId });
  retryCount = 0;
  connectSocket();
}

// ── öffentliche Befehle ─────────────────────────────────────────────

/** Mit einem Fernseher verbinden — optional gleich etwas dort abspielen. */
export function connectCast(
  screenId: string,
  then?: { item: CastItemRef; startAt?: number; list?: string | null },
): void {
  if (cast.session?.screenId !== screenId) {
    const screen = cast.screens.find((s) => s.id === screenId);
    startSession(screenId, screen?.name ?? '');
    loadPageItemOnWelcome = !then;
  }
  if (then) castLoad(then.item, then.startAt, then.list);
}

/**
 * Seite meldet ihren Inhalt (Watch, föderiertes Video, Live). Rückgabe:
 * abmelden. `startAt` liefert die aktuelle Position des lokalen Players.
 */
export function setCastPageItem(
  item: CastItemRef,
  startAt: () => number = () => 0,
  /** Liste, aus der die Seite abspielt (playContextQuery) — der Fernseher übernimmt sie */
  list: string | null = null,
): () => void {
  const entry = { item, startAt, list };
  pageItem = entry;
  return () => {
    if (pageItem === entry) pageItem = null;
  };
}

export function castCommand(command: CastCommand): void {
  const session = cast.session;
  if (!session) return;
  applyOptimistic(session, command);
  if (socket?.readyState === WebSocket.OPEN && session.ready) {
    socket.send(JSON.stringify({ type: 'command', command }));
    return;
  }
  // Verbindung wird gerade (wieder) aufgebaut — kurz vormerken
  pending.push(command);
  if (pending.length > 10) pending.shift();
  if (!socket) connectSocket();
}

/**
 * Element auf dem Fernseher starten. `list`: die Liste, aus der es kommt
 * (playContextQuery) — der Fernseher spielt sie dann der Reihe nach weiter.
 */
export function castLoad(item: CastItemRef, startAt?: number, list?: string | null): void {
  const session = cast.session;
  if (!session) return;
  session.loading = item;
  if (loadingTimer) clearTimeout(loadingTimer);
  loadingTimer = setTimeout(() => {
    loadingTimer = null;
    if (cast.session?.loading && sameCastRef(cast.session.loading, item))
      cast.session.loading = null;
  }, LOADING_TIMEOUT_MS);
  castCommand({
    action: 'load',
    item,
    startAt: startAt && startAt >= 1 ? startAt : undefined,
    ...(list ? { list } : {}),
  });
}

/** Video in die Warteschlange des Fernsehers legen. */
export function castEnqueue(item: CastItemRef): void {
  if (!cast.session) return;
  castCommand({ action: 'enqueue', item });
  toast(t('cast.queued'), 'success');
}

// Sofortige Rückmeldung am Handy — die echte Meldung des Fernsehers kommt
// einen Wimpernschlag später und korrigiert notfalls.
function applyOptimistic(session: CastSession, command: CastCommand): void {
  const state = session.state;
  if (!state) return;
  const position = castPosition(session);
  switch (command.action) {
    case 'play':
      state.status = 'playing';
      state.currentTime = position;
      session.stateAt = performance.now();
      return;
    case 'pause':
      state.status = 'paused';
      state.currentTime = position;
      session.stateAt = performance.now();
      return;
    case 'seek':
      state.currentTime = command.time;
      session.stateAt = performance.now();
      return;
    case 'skip':
      state.currentTime = Math.max(0, position + command.seconds);
      if (state.duration > 0) state.currentTime = Math.min(state.currentTime, state.duration);
      session.stateAt = performance.now();
      return;
    case 'volume':
      state.volume = command.volume;
      if (command.volume > 0) state.muted = false;
      return;
    case 'mute':
      state.muted = command.muted;
      return;
    case 'dequeue':
      state.queue = state.queue.filter((entry) => entry.id !== command.id);
      return;
    case 'clearQueue':
      state.queue = [];
      return;
  }
}

/** Aktuelle Position am Fernseher — während der Wiedergabe hochgerechnet. */
export function castPosition(session: CastSession | null, now = performance.now()): number {
  const state = session?.state;
  if (!session || !state) return 0;
  if (state.status !== 'playing') return state.currentTime;
  const value = state.currentTime + Math.max(0, now - session.stateAt) / 1000;
  return state.duration > 0 ? Math.min(value, state.duration) : value;
}

/** Läuft (oder lädt) genau dieses Element gerade auf dem Fernseher? */
export function castShowing(item: CastItemRef | null | undefined): boolean {
  const session = cast.session;
  if (!session || !item) return false;
  return sameCastRef(session.state?.item, item) || sameCastRef(session.loading, item);
}

export function openCastPicker(
  item?: CastItemRef | null,
  startAt?: number,
  list: string | null = null,
): void {
  cast.picker.item = item ?? null;
  cast.picker.startAt = startAt;
  cast.picker.list = list;
  cast.picker.open = true;
  void refreshCastScreens();
}

export function closeCastPicker(): void {
  cast.picker.open = false;
  cast.picker.item = null;
  cast.picker.startAt = undefined;
  cast.picker.list = null;
}

// ── Lebenszyklus ────────────────────────────────────────────────────

function restoreSession(): void {
  const saved = loadSaved();
  if (!saved || cast.session) return;
  if (saved.userId !== userId) {
    saveSaved(null);
    return;
  }
  const screen = cast.screens.find((s) => s.id === saved.screenId);
  if (!screen?.online) {
    saveSaved(null);
    return;
  }
  startSession(screen.id, screen.name);
}

function onFocus(): void {
  if (Date.now() - lastRefresh > REFRESH_MIN_MS) void refreshCastScreens();
  if (cast.session && !socket && !retryTimer) connectSocket();
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') onFocus();
}

/**
 * Einmal im Root-Layout (nicht auf dem Fernseher selbst): Liste laden,
 * gemerkte Verbindung fortsetzen. Läuft bei jedem Kontowechsel neu.
 */
export function initCastSender(uid: string | null): () => void {
  userId = uid;
  if (!uid) {
    endCastSession();
    cast.screens = [];
    cast.loaded = false;
    return () => {};
  }
  void refreshCastScreens().then(restoreSession);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisibility);
    // Verbindung trennen, gemerkte Sitzung aber stehen lassen — das nächste
    // init (derselbe Nutzer) setzt sie fort, ein anderes Konto verwirft sie
    clearTimers();
    closeSocket();
    cast.session = null;
    cast.screens = [];
    cast.loaded = false;
    userId = null;
  };
}
