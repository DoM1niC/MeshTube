// Gemeinsam ansehen (Watch Party) — Client-Seite.
//
// Den Wiedergabestand hält der Server (apps/server/src/services/watchParties.ts):
// Position zum Zeitpunkt `at` (Serverzeit), läuft `playing`, zählt die Zeit
// seitdem mit. Dieses Modul hält die WebSocket-Verbindung, gleicht die Uhr mit
// dem Server ab (ping/pong, beste Messung zählt) und zieht den Player nach:
// weicht er zu weit ab, wird gespult; pausiert/spielt die Party, folgt er.
//
// Der Player meldet sich über registerPartyPlayer() an und gibt seine
// Ereignisse über partyPlayerEvent() weiter. Ob ein Ereignis vom Nutzer kommt
// oder vom eigenen Nachziehen, entscheidet der Vergleich mit dem Party-Stand:
// Ein „play", während die Party ohnehin spielt, ist ein Echo. Nur echte
// Abweichungen werden zu Befehlen — und nur, wenn der Nutzer steuern darf.
// Zuschauer ohne Steuerrecht dürfen trotzdem pausieren: Das bleibt lokal
// („hold"), bis sie wieder auf Play drücken und sich anschließen.
//
// Die Sitzung liegt im sessionStorage: Neuladen setzt sie fort, ein zweiter Tab
// tritt NICHT automatisch bei (sonst wechselte das Stöbern dort das Video für alle).
import { untrack } from 'svelte';
import { goto } from '$app/navigation';
import { apiFetch, wsUrl } from '#lib/api.ts';
import { t } from '#lib/i18n/index.svelte.ts';
import { toast } from '#lib/ui.svelte.ts';
import { PARTY_STORAGE_KEY, partyPresence } from './presence.svelte';
import type {
  PartyChatMessage,
  PartyControlMode,
  PartyInfo,
  PartyMember,
  PartyPlayback,
  PartyServerEvent,
  PartyVideoKind,
} from '@meshtube/shared';

const STORAGE_KEY = PARTY_STORAGE_KEY;
/** Weicht der Player beim Abspielen weiter ab, wird gespult. */
const DRIFT_MAX_S = 1.2;
/** Nach einem eigenen Spulen so lange nicht erneut korrigieren (Puffern). */
const SEEK_GRACE_MS = 3000;
/** „seeked" so kurz nach eigenem Spulen gilt als Echo, nicht als Nutzeraktion. */
const OWN_SEEK_WINDOW_MS = 4000;
const SYNC_EVERY_MS = 1000;
const PING_EVERY_MS = 15_000;
const CHAT_KEEP = 100;

/** Griff auf den Player der Watch-Seite. */
export interface PartyPlayerHandle {
  videoId: string;
  time(): number;
  paused(): boolean;
  rate(): number;
  duration(): number;
  /** Spielen lassen; false = der Browser verlangt erst eine Geste (Autoplay-Sperre) */
  play(): Promise<boolean>;
  pause(): void;
  seek(seconds: number): void;
  setRate(rate: number): void;
  /** Etwas davor verlangt Pause (Warnschirm, Dialog) — dann nicht losspielen */
  blocked(): boolean;
}

export interface PartyState {
  id: string;
  code: string;
  hostId: string;
  controlMode: PartyControlMode;
  playback: PartyPlayback;
  members: PartyMember[];
  messages: PartyChatMessage[];
  connected: boolean;
}

export const party = $state({
  current: null as PartyState | null,
  /** Der Browser hat das Abspielen verweigert — ein Klick muss es anstoßen */
  needsInteraction: false,
  /** Zuschauer ohne Steuerrecht hat selbst pausiert — die Synchronisierung ruht */
  hold: false,
  /** Videowechsel ist unterwegs (die Watch-Seite des neuen Videos gehört schon dazu) */
  pendingVideoId: null as string | null,
  /** Zeitstempel: Panel kurz aufleuchten lassen (gestartet / aktiver Knopf angetippt) */
  flash: 0,
});

let userId: string | null = null;

// Das Root-Layout lädt dieses Modul nicht selbst — es erfährt so, dass eine
// Seite es geladen hat, und ruft dann initParty() (siehe presence.svelte.ts)
if (typeof window !== 'undefined') partyPresence.loaded = true;
let socket: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryCount = 0;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;
let handle: PartyPlayerHandle | null = null;
let seekGraceUntil = 0;
let ownSeekAt = 0;
let playPending = false;
let noticeAt = 0;

// ── Uhrabgleich ─────────────────────────────────────────────────────
// offset = Serverzeit − Client-Zeit. Solange keine Messung da ist, grob aus
// dem welcome (ohne Laufzeit); danach die Messung mit der kürzesten Laufzeit.
let clockOffset = 0;
let clockSamples: { rtt: number; offset: number }[] = [];

function serverNow(): number {
  return Date.now() + clockOffset;
}

function coarseClock(serverTime: number): void {
  if (clockSamples.length === 0) clockOffset = serverTime - Date.now();
}

function onPong(sentAt: number, serverTime: number): void {
  const rtt = Math.max(0, Date.now() - sentAt);
  clockSamples.push({ rtt, offset: serverTime - (sentAt + rtt / 2) });
  if (clockSamples.length > 8) clockSamples = clockSamples.slice(-8);
  clockOffset = clockSamples.reduce((best, s) => (s.rtt < best.rtt ? s : best)).offset;
}

// ── Speicher ────────────────────────────────────────────────────────
interface Stored {
  id: string;
  userId: string;
  /** Zuletzt bekanntes Party-Video — nach dem Neuladen zieht man mit, falls weiter */
  videoId: string;
  kind?: PartyVideoKind;
}

function loadStored(): Stored | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Stored>) : null;
    return parsed?.id && parsed.userId && parsed.videoId ? (parsed as Stored) : null;
  } catch {
    return null;
  }
}

function saveStored(): void {
  try {
    const p = party.current;
    if (p && userId) {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          id: p.id,
          userId,
          videoId: p.playback.videoId,
          kind: p.playback.kind,
        } satisfies Stored),
      );
    } else {
      sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* sessionStorage nicht verfügbar */
  }
}

// ── Abfragen ────────────────────────────────────────────────────────

/** Eigene Konto-ID (für „bin ich Gastgeber?" in der Oberfläche). */
export function partyUserId(): string | null {
  return userId;
}

export function isPartyHost(): boolean {
  return !!party.current && party.current.hostId === userId;
}

/** Darf ich steuern? Gastgeber, Modus „alle" — oder der Gastgeber ist gerade weg. */
export function canControlParty(): boolean {
  const p = party.current;
  if (!p || !userId) return false;
  return (
    p.hostId === userId || p.controlMode === 'all' || !p.members.some((m) => m.id === p.hostId)
  );
}

/** Soll-Position (Sekunden) des Party-Stands — jetzt. */
export function partyPosition(pb: PartyPlayback | undefined = party.current?.playback): number {
  if (!pb) return 0;
  if (!pb.playing) return pb.position;
  return pb.position + (Math.max(0, serverNow() - pb.at) / 1000) * pb.rate;
}

/** Seite, auf der ein Party-Video läuft: lokal /watch, föderiert (PeerTube …) /remote. */
export function partyVideoPath(video: { kind: PartyVideoKind; videoId: string }): string {
  return `/${video.kind === 'remote' ? 'remote' : 'watch'}/${video.videoId}`;
}

/** Panel kurz aufleuchten lassen — es steht oft schon im Bild und wird übersehen. */
export function flashPartyPanel(): void {
  party.flash = Date.now();
}

/** Gehört die Watch-Seite dieses Videos gerade zur Party? */
export function isPartyVideo(videoId: string): boolean {
  const p = party.current;
  return !!p && (p.playback.videoId === videoId || party.pendingVideoId === videoId);
}

// ── Verbindung ──────────────────────────────────────────────────────

function send(message: unknown): boolean {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}

function ping(): void {
  send({ type: 'ping', t: Date.now() });
}

function connect(): void {
  const p = party.current;
  if (!p || socket) return;
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl(`/api/v1/parties/${encodeURIComponent(p.id)}/ws`));
  } catch {
    scheduleRetry();
    return;
  }
  socket = ws;
  ws.onopen = () => {
    if (socket !== ws) return;
    // Drei schnelle Messungen für einen brauchbaren Uhrabgleich von Anfang an
    ping();
    setTimeout(ping, 400);
    setTimeout(ping, 1200);
  };
  ws.onmessage = (message) => {
    if (socket !== ws) return;
    try {
      onEvent(JSON.parse(String(message.data)) as PartyServerEvent);
    } catch {
      /* defekte Nachricht ignorieren */
    }
  };
  ws.onclose = (close) => {
    if (socket !== ws) return;
    socket = null;
    if (party.current) party.current.connected = false;
    // Beendet (4410), verlassen/kein Mitglied (4403/4404), abgemeldet (4401)
    if (close.code === 4410) {
      finish(t('party.ended'));
      return;
    }
    if (close.code === 4401 || close.code === 4403 || close.code === 4404) {
      finish(close.code === 4403 ? null : t('party.gone'));
      return;
    }
    scheduleRetry();
  };
}

function scheduleRetry(): void {
  if (!party.current || retryTimer) return;
  const delay = Math.min(1000 * 2 ** retryCount, 15_000);
  retryCount++;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, delay);
}

function closeSocket(): void {
  const ws = socket;
  socket = null;
  if (ws) {
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      /* schon zu */
    }
  }
}

function clearTimers(): void {
  if (retryTimer) clearTimeout(retryTimer);
  if (pingTimer) clearInterval(pingTimer);
  if (syncTimer) clearInterval(syncTimer);
  retryTimer = pingTimer = syncTimer = null;
}

function startTimers(): void {
  if (!pingTimer) pingTimer = setInterval(ping, PING_EVERY_MS);
  if (!syncTimer) syncTimer = setInterval(() => syncPlayer(false), SYNC_EVERY_MS);
}

/** Party verlassen (lokal): Verbindung weg, Zustand weg. */
function finish(message: string | null = null): void {
  closeSocket();
  clearTimers();
  retryCount = 0;
  party.current = null;
  party.needsInteraction = false;
  party.hold = false;
  party.pendingVideoId = null;
  clockSamples = [];
  saveStored();
  if (message) toast(message, 'info');
}

function begin(info: PartyInfo): void {
  finish();
  party.current = {
    id: info.id,
    code: info.code,
    hostId: info.hostId,
    controlMode: info.controlMode,
    playback: info.playback,
    members: info.members,
    messages: [],
    connected: false,
  };
  saveStored();
  startTimers();
  connect();
}

// ── Ereignisse vom Server ───────────────────────────────────────────

function onEvent(event: PartyServerEvent): void {
  const p = party.current;
  if (!p) return;
  switch (event.type) {
    case 'welcome': {
      retryCount = 0;
      coarseClock(event.serverTime);
      // Bisher bekanntes Video: Ist die Party inzwischen weiter (Verbindung war
      // weg), zieht mit, wer noch auf der alten Seite steht
      const before = p.playback;
      p.hostId = event.party.hostId;
      p.controlMode = event.party.controlMode;
      p.members = event.party.members;
      p.messages = event.messages;
      p.connected = true;
      applyPlayback(event.party.playback, before, null, true);
      return;
    }
    case 'playback': {
      coarseClock(event.serverTime);
      // Veraltete Stände verwerfen (gleiche Nummer = Angleichung nach Ablehnung)
      if (event.playback.seq < p.playback.seq) return;
      applyPlayback(event.playback, p.playback, event.by, false);
      return;
    }
    case 'members':
      p.members = event.members;
      p.hostId = event.hostId;
      p.controlMode = event.controlMode;
      return;
    case 'chat':
      p.messages = [...p.messages, event.message].slice(-CHAT_KEEP);
      return;
    case 'pong':
      onPong(event.t, event.serverTime);
      return;
    case 'ended': {
      // Hat man selbst beendet, kommt das Ereignis auch zu einem selbst zurück
      const mine = event.reason === 'host' && isPartyHost();
      finish(
        mine
          ? t('party.endedByYou')
          : event.reason === 'host'
            ? t('party.endedByHost')
            : t('party.ended'),
      );
      return;
    }
    case 'error':
      if (event.code === 'NOT_ALLOWED') notice(t('party.hostControls'));
      else if (event.code !== 'RATE_LIMITED') toast(event.message, 'error');
      party.pendingVideoId = null;
      return;
  }
}

function applyPlayback(
  pb: PartyPlayback,
  previous: Pick<PartyPlayback, 'kind' | 'videoId'>,
  by: PartyMember | null,
  force: boolean,
): void {
  const p = party.current;
  if (!p) return;
  p.playback = pb;
  if (party.pendingVideoId === pb.videoId) party.pendingVideoId = null;
  saveStored();
  if (pb.videoId !== previous.videoId) {
    followVideo(previous, pb, by);
    // Wer schon auf der Seite des neuen Videos steht (hat es selbst gewählt),
    // wird gleich angeglichen statt erst beim nächsten Takt
    syncPlayer(true);
    return;
  }
  if (by && by.id !== userId) {
    // Eine neue Anweisung von jemand anderem hebt ein lokales Pausieren auf
    party.hold = false;
  }
  syncPlayer(force || by !== null);
}

/** Die Party ist beim nächsten Video: wer gerade mitschaut, zieht mit. */
function followVideo(
  previous: Pick<PartyPlayback, 'kind' | 'videoId'>,
  next: Pick<PartyPlayback, 'kind' | 'videoId'>,
  by: PartyMember | null,
): void {
  party.hold = false;
  if (typeof location === 'undefined') return;
  if (location.pathname === partyVideoPath(previous)) {
    if (by && by.id !== userId) toast(t('party.videoChanged', { name: by.name }), 'info');
    void goto(partyVideoPath(next));
  }
}

function notice(message: string): void {
  // Nicht bei jedem Klick erneut — ein Hinweis alle paar Sekunden genügt
  if (Date.now() - noticeAt < 4000) return;
  noticeAt = Date.now();
  toast(message, 'info');
}

// ── Player nachziehen ───────────────────────────────────────────────

function seekPlayer(h: PartyPlayerHandle, seconds: number): void {
  seekGraceUntil = Date.now() + SEEK_GRACE_MS;
  ownSeekAt = Date.now();
  h.seek(seconds);
}

async function playPlayer(h: PartyPlayerHandle): Promise<void> {
  if (playPending) return;
  playPending = true;
  const ok = await h.play();
  playPending = false;
  if (handle === h) party.needsInteraction = !ok;
}

function atEnd(h: PartyPlayerHandle): boolean {
  const duration = h.duration();
  return duration > 0 && h.time() >= duration - 0.5;
}

function syncPlayer(force: boolean): void {
  const p = party.current;
  const h = handle;
  if (!p || !h || party.hold || h.videoId !== p.playback.videoId) return;
  const pb = p.playback;
  if (Math.abs(h.rate() - pb.rate) > 0.01) h.setRate(pb.rate);
  let target = partyPosition(pb);
  const duration = h.duration();
  if (duration > 0) target = Math.min(target, Math.max(0, duration - 0.25));
  const drift = h.time() - target;
  if (pb.playing) {
    const tooFar = Math.abs(drift) > DRIFT_MAX_S && Date.now() >= seekGraceUntil;
    if ((force && Math.abs(drift) > 0.4) || tooFar) seekPlayer(h, target);
    if (h.paused() && !h.blocked() && !(duration > 0 && target >= duration - 0.3)) {
      void playPlayer(h);
    }
  } else {
    if (!h.paused()) h.pause();
    if (Math.abs(drift) > 0.3) seekPlayer(h, target);
  }
}

/** Der Player der Watch-Seite meldet sich an. Rückgabe: abmelden. */
export function registerPartyPlayer(h: PartyPlayerHandle): () => void {
  handle = h;
  party.needsInteraction = false;
  party.hold = false;
  seekGraceUntil = 0;
  syncPlayer(true);
  return () => {
    if (handle !== h) return;
    handle = null;
    party.needsInteraction = false;
    party.hold = false;
  };
}

function sendControl(action: 'play' | 'pause' | 'seek' | 'rate', position: number, rate?: number) {
  const p = party.current;
  if (!p) return;
  const pb = p.playback;
  // Sofort selbst übernehmen — sonst zöge der Sync-Takt den Player bis zur
  // Antwort des Servers auf den alten Stand zurück
  p.playback = {
    ...pb,
    playing: action === 'play' ? true : action === 'pause' ? false : pb.playing,
    position,
    at: serverNow(),
    rate: rate ?? pb.rate,
  };
  send({ type: 'control', action, videoId: pb.videoId, position, rate });
}

/** Ereignis des Players (Nutzer ODER eigenes Nachziehen — hier wird entschieden). */
export function partyPlayerEvent(kind: 'play' | 'pause' | 'seeked' | 'ratechange'): void {
  const p = party.current;
  const h = handle;
  if (!p || !h || h.videoId !== p.playback.videoId) return;
  const pb = p.playback;
  switch (kind) {
    case 'play':
      party.needsInteraction = false;
      if (party.hold) {
        // Zuschauer schließt sich wieder an
        party.hold = false;
        syncPlayer(true);
        return;
      }
      if (pb.playing) return; // Echo
      if (canControlParty()) sendControl('play', h.time());
      else {
        h.pause();
        notice(t('party.hostControls'));
      }
      return;
    case 'pause':
      if (!pb.playing || atEnd(h)) return; // Echo bzw. Video zu Ende
      if (canControlParty()) sendControl('pause', h.time());
      else party.hold = true; // nur lokal — Sync ruht, bis wieder Play
      return;
    case 'seeked': {
      if (party.hold || Date.now() - ownSeekAt < OWN_SEEK_WINDOW_MS) return;
      if (Math.abs(h.time() - partyPosition(pb)) < 1) return;
      if (canControlParty()) sendControl('seek', h.time());
      else {
        seekPlayer(h, partyPosition(pb));
        notice(t('party.hostControls'));
      }
      return;
    }
    case 'ratechange':
      if (Math.abs(h.rate() - pb.rate) < 0.01) return;
      if (canControlParty()) sendControl('rate', h.time(), h.rate());
      else {
        h.setRate(pb.rate);
        notice(t('party.hostControls'));
      }
      return;
  }
}

/** „Wieder synchron": lokales Pausieren aufheben (bzw. Autoplay-Sperre per Klick lösen). */
export function rejoinPartySync(): void {
  party.hold = false;
  const h = handle;
  syncPlayer(true);
  if (h && party.current?.playback.playing && h.paused()) void playPlayer(h);
}

// ── Befehle ─────────────────────────────────────────────────────────

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body.error?.message ?? t('party.failed');
  } catch {
    return t('party.failed');
  }
}

/** Party auf diesem Video starten — ab der aktuellen Position des Gastgebers. */
export async function startParty(
  kind: PartyVideoKind,
  videoId: string,
  position: number,
  playing: boolean,
): Promise<boolean> {
  const res = await apiFetch('/api/v1/parties', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, videoId, position: Math.max(0, position), playing }),
  }).catch(() => null);
  if (!res?.ok) {
    toast(res ? await errorMessage(res) : t('party.failed'), 'error');
    return false;
  }
  begin(((await res.json()) as { party: PartyInfo }).party);
  return true;
}

/** Über den Einladungscode beitreten. Rückgabe: die Party (für die Weiterleitung). */
export async function joinParty(code: string): Promise<PartyInfo | null> {
  const res = await apiFetch(`/api/v1/parties/join/${encodeURIComponent(code)}`, {
    method: 'POST',
  }).catch(() => null);
  if (!res?.ok) {
    toast(res ? await errorMessage(res) : t('party.failed'), 'error');
    return null;
  }
  const info = ((await res.json()) as { party: PartyInfo }).party;
  if (party.current?.id !== info.id) begin(info);
  return info;
}

export async function leaveParty(): Promise<void> {
  const p = party.current;
  if (!p) return;
  finish();
  await apiFetch(`/api/v1/parties/${encodeURIComponent(p.id)}/leave`, { method: 'POST' }).catch(
    () => {},
  );
}

/** Gastgeber: für alle beenden. */
export async function endPartyForAll(): Promise<void> {
  const p = party.current;
  if (!p) return;
  const res = await apiFetch(`/api/v1/parties/${encodeURIComponent(p.id)}`, {
    method: 'DELETE',
  }).catch(() => null);
  if (!res?.ok) {
    toast(res ? await errorMessage(res) : t('party.failed'), 'error');
    return;
  }
  // Meist war das „ended" über den WebSocket schneller und hat schon aufgeräumt
  if (party.current?.id === p.id) finish(t('party.endedByYou'));
}

export async function setPartyControlMode(mode: PartyControlMode): Promise<void> {
  const p = party.current;
  if (!p) return;
  const previous = p.controlMode;
  p.controlMode = mode; // die Bestätigung kommt als Mitgliederliste
  const res = await apiFetch(`/api/v1/parties/${encodeURIComponent(p.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ controlMode: mode }),
  }).catch(() => null);
  if (!res?.ok && party.current) {
    party.current.controlMode = previous;
    toast(res ? await errorMessage(res) : t('party.failed'), 'error');
  }
}

/** Die Party auf ein anderes Video schicken (wer steuern darf, hat es geöffnet). */
export function changePartyVideo(kind: PartyVideoKind, videoId: string): void {
  const p = party.current;
  if (!p || p.playback.videoId === videoId || !canControlParty()) return;
  if (send({ type: 'video', kind, videoId })) party.pendingVideoId = videoId;
}

/**
 * Für afterNavigate der Watch- und Remote-Seite: Wer steuern darf und per Link
 * ein anderes (normales, abspielbares) Video öffnet, nimmt die Party mit.
 * Zurück/Vor im Browser nicht — das ist Stöbern.
 */
export function partyPageNavigated(
  navType: string,
  kind: PartyVideoKind,
  videoId: string,
  capable: boolean,
): void {
  if (navType !== 'link' && navType !== 'goto') return;
  if (!party.current || !capable || !canControlParty()) return;
  changePartyVideo(kind, videoId);
}

export function sendPartyChat(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return send({ type: 'chat', text: trimmed });
}

// ── Lebenszyklus ────────────────────────────────────────────────────

function onVisible(): void {
  if (document.visibilityState !== 'visible' || !party.current) return;
  if (!socket) {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    retryCount = 0;
    connect();
  }
  syncPlayer(true);
}

/**
 * Einmal im Root-Layout: gemerkte Party dieses Tabs fortsetzen. Läuft bei
 * jedem Kontowechsel neu; abgemeldet gibt es keine Party.
 *
 * untrack: Der Aufrufer ist ein $effect. Läse er hier `party.current` mit,
 * hinge er am Party-Zustand — begin() setzt ihn, der Effekt baut ab, stellt
 * wieder her, begin() … eine Endlosschleife, sobald eine Party gemerkt ist.
 */
export function initParty(uid: string | null): () => void {
  return untrack(() => restoreParty(uid));
}

function restoreParty(uid: string | null): () => void {
  userId = uid;
  if (!uid) {
    finish();
    return () => {};
  }
  const stored = loadStored();
  if (stored && stored.userId === uid && !party.current) {
    void apiFetch(`/api/v1/parties/${encodeURIComponent(stored.id)}`)
      .then(async (res) => {
        // Inzwischen abgemeldet — oder die Seite ist selbst schon einer Party
        // beigetreten (/party/<code>): Die gemerkte verdrängte sonst die neue.
        if (userId !== uid || party.current) return;
        if (!res.ok) {
          // Server gerade nicht da (Neustart): gemerkte Party behalten
          if (res.status < 500) finish();
          return;
        }
        const info = ((await res.json()) as { party: PartyInfo }).party;
        if (userId !== uid || party.current) return;
        begin(info);
        // Neu geladen, während die Party weitergezogen ist → mitziehen
        if (stored.videoId !== info.playback.videoId) {
          followVideo(
            { kind: stored.kind ?? 'video', videoId: stored.videoId },
            info.playback,
            null,
          );
        }
      })
      .catch(() => {});
  } else if (stored && stored.userId !== uid) {
    finish();
  }
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    // Verbindung trennen, gemerkte Party aber stehen lassen — das nächste init
    // (derselbe Nutzer, z. B. nach refreshAll) setzt sie fort
    closeSocket();
    clearTimers();
    party.current = null;
    userId = null;
  };
}
