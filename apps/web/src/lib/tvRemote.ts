// Fernbedienung (Android TV): verdrahtet Steuerkreuz, OK und Menü-Taste mit
// der räumlichen Navigation (tvNav.ts) und hält den Fokus dort, wo man ihn
// erwartet — nach Seitenwechseln, beim Öffnen/Schließen von Dialogen und wenn
// das fokussierte Element verschwindet.
//
// Reihenfolge der Tasten-Handler: Komponenten, die Pfeile/OK selbst verarbeiten
// (Player, Shorts-Feed, Auswahllisten, Suchvorschläge), hängen am ELEMENT oder
// am `document` und rufen preventDefault(). Dieser Handler sitzt am `window` —
// er läuft also als letzter und lässt vorbehandelte Ereignisse in Ruhe. Ein
// Handler am window würde je nach Registrierungsreihenfolge vor diesem laufen
// oder nach ihm (dann bewegten sich Fokus UND Feed).

import { isApp } from './api';
import { dismissTopOverlay } from './backButton';
import { t } from './i18n/index.svelte';
import { nativeShowKeyboard } from './native';
import {
  activeScope,
  focusInitial,
  isNavigable,
  isVisible,
  navigableIn,
  navigate,
  setBeforeFocus,
  TRAP_SELECTOR,
  type Direction,
} from './tvNav';
import { toast } from './ui.svelte';

const ARROWS: Record<string, Direction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/** OK länger halten = Kontextmenü (wie YouTube auf dem Fernseher) */
const LONG_PRESS_MS = 550;

const TEXT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

function isTextField(el: HTMLElement): el is HTMLInputElement | HTMLTextAreaElement {
  return (
    el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_TYPES.has(el.type))
  );
}

// ── Textfelder in der Android-TV-WebView ─────────────────────────────────────
// Landet der Fokus auf einem Textfeld, klappt die WebView SOFORT die
// Bildschirmtastatur auf — und die fängt ab dann das Steuerkreuz ab. Beim
// Durchnavigieren (Suche in der Topbar, Formulare) sprang sie so bei jedem Feld
// auf. Deshalb sind Felder beim Betreten schreibgeschützt; erst OK gibt sie frei
// und holt die Tastatur, wie in nativen TV-Apps. Nur so kommt OK überhaupt an:
// Auf einem EDITIERBAREN Feld schluckt die WebView DPAD_CENTER (kein keydown),
// auf einem schreibgeschützten kommt es als Enter. `inputmode="none"` hält die
// Tastatur zwar auch zu, verschluckt OK aber ebenfalls — getestet im
// Android-TV-Emulator (API 36, WebView 143).
const GUARD = 'data-tv-readonly';

/** Zeitpunkt des letzten Zeiger-Drucks (Touch, Air-Mouse-Fernbedienung). */
let pointerAt = -Infinity;
function onPointerDown(): void {
  pointerAt = performance.now();
}

function guardField(el: HTMLElement): void {
  if (!isApp() || !isTextField(el) || el.readOnly || el.disabled) return;
  // Direkt angetippt/angeklickt: Da will jemand tippen — kein Schutz, sonst
  // käme ohne OK-Taste gar keine Tastatur
  if (performance.now() - pointerAt < 800) return;
  el.readOnly = true;
  el.setAttribute(GUARD, '');
}

function releaseField(el: HTMLElement): boolean {
  if (!el.hasAttribute(GUARD) || !isTextField(el)) return false;
  el.removeAttribute(GUARD);
  el.readOnly = false;
  return true;
}

/**
 * Behält ein Eingabefeld die Pfeiltaste für sich? ←/→ bewegen den Cursor, bis er
 * am Rand steht; ↑/↓ verlassen einzeilige Felder sofort, mehrzeilige erst in
 * der ersten/letzten Zeile. Schieberegler verstellen mit ←/→ ihren Wert.
 * Ein geschütztes Feld (noch nicht mit OK betreten) behält nichts.
 */
function fieldKeepsArrow(el: HTMLElement, dir: Direction): boolean {
  const horizontal = dir === 'left' || dir === 'right';
  if (el instanceof HTMLInputElement && el.type === 'range') return horizontal;
  if (el.isContentEditable) return horizontal;
  if (!isTextField(el) || el.hasAttribute(GUARD)) return false;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  // email/number kennen keine Cursorposition → ←/→ bleiben im Feld
  if (start === null || end === null) return horizontal;
  if (start !== end) return true;
  if (dir === 'left') return start > 0;
  if (dir === 'right') return end < el.value.length;
  if (!(el instanceof HTMLTextAreaElement)) return false;
  return dir === 'up'
    ? el.value.lastIndexOf('\n', start - 1) !== -1
    : el.value.indexOf('\n', end) !== -1;
}

/** Element mit Kontextmenü (Karten: data-menu-toggle="context", siehe pressMenu). */
function menuHolder(el: HTMLElement | null): HTMLElement | null {
  return el?.matches('[data-menu-toggle="context"]') ? el : null;
}

/**
 * Kontextmenü öffnen wie per Rechtsklick: pressMenu hört auf `contextmenu` und
 * öffnet das Popover an der Position — hier die Mitte des Thumbnails.
 */
function openContextMenu(el: HTMLElement): void {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: r.left + r.width / 2,
      clientY: r.top + Math.min(r.height / 2, 90),
    }),
  );
}

/** Element aktiviert sich bei OK von selbst (Links, Knöpfe, Formularfelder)? */
function activatesNatively(el: HTMLElement): boolean {
  return (
    el.matches('a[href], button, summary, textarea, [contenteditable]') ||
    (el instanceof HTMLInputElement && el.type !== 'checkbox' && el.type !== 'radio')
  );
}

// ── Zustand ────────────────────────────────────────────────────────────────

let pressTarget: HTMLElement | null = null;
let pressTimer: ReturnType<typeof setTimeout> | null = null;
let pressFired = false;
let enterHeld = false;
let lastEnterAt = 0;

/** Felder, in die seit dem Fokussieren getippt wurde (OK schickt dann ab). */
const typedSinceFocus = new WeakSet<HTMLElement>();

/**
 * Zuletzt fokussiertes Element je Seite — „Zurück" landet wieder auf der Karte.
 * Dazu die Position im Dokument: Empfehlungs-Feeds laden beim Zurück NEU, die
 * Karte gibt es dann oft nicht mehr — der Fokus soll trotzdem dort bleiben, wo
 * man war (SvelteKit stellt die Scroll-Position wieder her), statt nach oben zu
 * springen.
 */
interface FocusMemo {
  href: string | null;
  x: number;
  y: number;
}
const lastFocusByUrl = new Map<string, FocusMemo>();

let navigating = false;
let keyPressedSinceNav = false;
let autofocusTimer: ReturnType<typeof setTimeout> | null = null;

const urlKey = () => location.pathname + location.search;

// ── Tasten ─────────────────────────────────────────────────────────────────

function onKeydown(event: KeyboardEvent): void {
  keyPressedSinceNav = true;
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target instanceof HTMLElement ? event.target : null;

  const dir = ARROWS[event.key];
  if (dir) {
    if (target && fieldKeepsArrow(target, dir)) return;
    event.preventDefault();
    navigate(dir, { instant: event.repeat });
    return;
  }

  if (event.key === 'Enter') {
    onEnter(event, target);
    return;
  }

  if (event.key === 'ContextMenu') {
    const holder = menuHolder(target);
    if (holder) {
      event.preventDefault();
      openContextMenu(holder);
    }
    return;
  }

  // Browser auf dem Fernseher: „Zurück" kommt dort als Taste an (in der App
  // übernimmt das die native Zurück-Taste, initBackButton). Schließt dasselbe
  // wie dort — auch das Player-Vollbild, das auf Escape sonst nicht hört.
  if (event.key === 'Escape' || event.key === 'GoBack' || event.key === 'BrowserBack') {
    if (dismissTopOverlay()) event.preventDefault();
  }
}

function onEnter(event: KeyboardEvent, target: HTMLElement | null): void {
  if (!target || target === document.body) {
    // Nichts markiert: OK markiert erst einmal etwas, statt ins Leere zu gehen
    event.preventDefault();
    navigate('down');
    return;
  }
  const holder = menuHolder(target);
  if (holder) {
    // Aktivieren erst beim Loslassen — sonst navigierte der Link, bevor ein
    // langer Druck überhaupt erkennbar ist. Der Timer fängt Tastaturen ab, die
    // gar nicht wiederholen.
    event.preventDefault();
    if (pressTimer) clearTimeout(pressTimer);
    pressTarget = holder;
    pressFired = false;
    pressTimer = setTimeout(firePress, LONG_PRESS_MS);
    return;
  }
  if (isTextField(target)) {
    // OK auf einem geschützten Feld: freigeben und Tastatur holen (statt das
    // Formular abzuschicken). Ist schon getippt, schickt Enter ab — so kommt
    // auch die „Los"-Taste der Bildschirmtastatur an.
    if (isApp() && (releaseField(target) || !typedSinceFocus.has(target))) {
      event.preventDefault();
      nativeShowKeyboard();
    }
    return;
  }
  if (target instanceof HTMLSelectElement) {
    event.preventDefault();
    try {
      target.showPicker();
    } catch {
      target.click();
    }
    return;
  }
  if (!activatesNatively(target)) {
    // div[role=button], Checkboxen (Enter schickte sonst das Formular ab) …
    event.preventDefault();
    target.click();
  }
}

/**
 * Gehaltenes OK: Die Fernbedienung wiederholt das keydown, solange die Taste
 * unten ist — die Android-WebView setzt dabei aber KEIN `repeat` (geprüft im
 * TV-Emulator). Ohne Sperre löste jede Wiederholung erneut aus: ein Knopf
 * mehrfach, der Player schaltete im Takt an und aus. Deshalb erreicht eine
 * Wiederholung niemanden (Capture-Phase am window, vor allen Komponenten) —
 * und sie IST der lange Druck: Android schickt die erste Wiederholung genau
 * nach dem Long-Press-Timeout (≤ 500 ms), danach im 50-ms-Takt.
 * Der Takt zählt mit: Öffnet OK die Bildschirmtastatur, bekommt SIE das keyup —
 * ohne Zeitgrenze gälte das nächste echte OK (die „Los"-Taste) als Wiederholung.
 */
function onKeydownCapture(event: KeyboardEvent): void {
  if (event.key !== 'Enter') {
    enterHeld = false;
    return;
  }
  const repeat = enterHeld && event.timeStamp - lastEnterAt < 700;
  lastEnterAt = event.timeStamp;
  if (!repeat) {
    enterHeld = true;
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (pressTarget && !pressFired) firePress();
}

function onKeyupCapture(event: KeyboardEvent): void {
  if (event.key === 'Enter') enterHeld = false;
}

function firePress(): void {
  if (pressTimer) clearTimeout(pressTimer);
  pressTimer = null;
  if (!pressTarget || pressFired) return;
  pressFired = true;
  openContextMenu(pressTarget);
}

function onKeyup(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || !pressTarget) return;
  event.preventDefault();
  const el = pressTarget;
  pressTarget = null;
  if (pressTimer) clearTimeout(pressTimer);
  pressTimer = null;
  if (!pressFired) el.click();
}

// ── Fokus ──────────────────────────────────────────────────────────────────

function onFocusIn(event: FocusEvent): void {
  const el = event.target;
  if (!(el instanceof HTMLElement)) return;
  typedSinceFocus.delete(el);
  // Fokus aus anderer Quelle (autofocus, Komponente) — die Navigation schützt
  // Felder schon VOR dem Fokussieren (setBeforeFocus), das hier ist der Rest
  guardField(el);
  // Den Tipp zum langen Drücken erst zeigen, wenn er etwas nützt: auf der
  // ersten Karte mit Menü — nicht über einem laufenden Video.
  if (menuHolder(el)) showHintOnce();
  if (el.closest('main')) {
    const r = el.getBoundingClientRect();
    lastFocusByUrl.set(urlKey(), {
      href: el.getAttribute('href'),
      x: r.left + r.width / 2,
      y: r.top + r.height / 2 + window.scrollY,
    });
  }
}

function onInput(event: Event): void {
  if (event.target instanceof HTMLElement) typedSinceFocus.add(event.target);
}

/**
 * Verschwindet das fokussierte Element (Eintrag gelöscht, Menü-Ansicht
 * gewechselt, Liste neu geladen), stünde der Fokus auf <body> — und die
 * Fernbedienung ohne Bezugspunkt. Dann das nächstgelegene Element nehmen.
 */
function onFocusOut(event: FocusEvent): void {
  // Schreibschutz gehört nur zum fokussierten Feld — beim Verlassen zurück
  if (event.target instanceof HTMLElement) releaseField(event.target);
  if (event.relatedTarget || navigating) return;
  const el = event.target;
  // <body> ist kein Navigationsziel: SvelteKit fokussiert ihn nach jedem
  // Seitenwechsel kurz (mit tabindex, das es gleich wieder entfernt — die
  // WebView nimmt ihm dann den Fokus). Als „verschwundenes Element" gewertet,
  // landete der Fokus auf der Karte nächst der Seitenmitte, weit unten.
  if (!(el instanceof HTMLElement) || el === document.body) return;
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  setTimeout(() => {
    if (navigating) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    // Fenster verlor nur den Fokus (App im Hintergrund, Tastatur) → nichts tun
    if (el.isConnected && isNavigable(el)) return;
    const scope = activeScope();
    const root = scope === document.body ? (document.querySelector('main') ?? scope) : scope;
    let best: HTMLElement | null = null;
    let bestDist = Infinity;
    for (const candidate of navigableIn(root)) {
      const b = candidate.getBoundingClientRect();
      const d = Math.hypot(b.left + b.width / 2 - cx, b.top + b.height / 2 - cy);
      if (d < bestDist) {
        bestDist = d;
        best = candidate;
      }
    }
    if (best) best.focus({ preventScroll: true });
    else focusInitial(scope);
  }, 0);
}

// ── Fallen (Dialoge, Menüs, Vollbild-Player) ──────────────────────────────

interface TrapEntry {
  trap: HTMLElement;
  returnTo: HTMLElement | null;
}
const trapStack: TrapEntry[] = [];
let scopeCheckQueued = false;

function queueScopeCheck(): void {
  if (scopeCheckQueued) return;
  scopeCheckQueued = true;
  requestAnimationFrame(() => {
    scopeCheckQueued = false;
    checkScope();
  });
}

/** Noch offen? (Eine Falle UNTER einem Menü bleibt offen, nur nicht zuoberst.) */
function isOpenTrap(el: HTMLElement): boolean {
  return el.isConnected && el.matches(TRAP_SELECTOR) && isVisible(el);
}

/**
 * Neue Falle offen → Fokus hinein (der Auslöser wird gemerkt). Falle zu →
 * Fokus zurück auf den Auslöser. Ohne das stünde der Fokus nach dem Öffnen
 * eines Menüs weiter auf der Karte dahinter; ein zweites OK öffnete das Menü
 * erneut, statt einen Eintrag zu wählen.
 */
function checkScope(): void {
  let restore: HTMLElement | null = null;
  let closed = false;
  for (let i = trapStack.length - 1; i >= 0; i--) {
    if (isOpenTrap(trapStack[i].trap)) continue;
    // Das zuletzt geöffnete der geschlossenen bestimmt, wohin der Fokus zurückgeht
    if (!closed) restore = trapStack[i].returnTo;
    closed = true;
    trapStack.splice(i, 1);
  }
  const scope = activeScope();
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (scope !== document.body && !trapStack.some((e) => e.trap === scope)) {
    const outside = active && active !== document.body && !scope.contains(active) ? active : null;
    trapStack.push({ trap: scope, returnTo: outside ?? restore });
    if (!active || !scope.contains(active)) focusIntoTrap(scope, 0);
    return;
  }
  if (!closed) return;
  const lost =
    !active || active === document.body || !active.isConnected || !scope.contains(active);
  if (!lost) return;
  if (restore && restore.isConnected && scope.contains(restore) && isNavigable(restore)) {
    restore.focus({ preventScroll: true });
  } else {
    focusInitial(scope === document.body ? (document.querySelector('main') ?? scope) : scope);
  }
}

/** Menüs positionieren sich erst im nächsten Frame — bis dahin nachfassen. */
function focusIntoTrap(trap: HTMLElement, attempt: number): void {
  if (!trap.isConnected) return;
  const active = document.activeElement;
  if (active && trap.contains(active)) return;
  if (focusInitial(trap)) return;
  if (attempt < 6) setTimeout(() => focusIntoTrap(trap, attempt + 1), 50 * (attempt + 1));
}

// ── Seitenwechsel (aus dem Root-Layout gerufen) ────────────────────────────

/** beforeNavigate: laufendes Nachfassen abbrechen, Fokusverlust ignorieren. */
export function tvBeforeNavigate(): void {
  navigating = true;
  if (autofocusTimer) clearTimeout(autofocusTimer);
  autofocusTimer = null;
}

/**
 * afterNavigate: Fokus auf die neue Seite setzen — nach „Zurück" auf die
 * zuletzt gewählte Karte, sonst auf das bevorzugte Ziel. Inhalte kommen oft
 * erst nach dem Rendern (Feeds laden nach), deshalb bis zu ~4 s nachfassen;
 * sobald der Nutzer selbst eine Taste drückt, übernimmt er.
 */
export function tvAfterNavigate(type: string | undefined): void {
  navigating = false;
  if (autofocusTimer) clearTimeout(autofocusTimer);
  autofocusTimer = null;
  if (!document.documentElement.classList.contains('tv')) return;
  keyPressedSinceNav = false;
  const memo = type === 'popstate' ? lastFocusByUrl.get(urlKey()) : undefined;
  let attempt = 0;
  const tryFocus = () => {
    autofocusTimer = null;
    if (keyPressedSinceNav) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const main = document.querySelector('main');
    if (memo && main) {
      const target = restoreTarget(main, memo);
      if (target) {
        target.focus({ preventScroll: true });
        const r = target.getBoundingClientRect();
        if (r.bottom < 0 || r.top > window.innerHeight) target.scrollIntoView({ block: 'center' });
        return;
      }
    }
    const scope = activeScope();
    const root = scope === document.body ? (document.querySelector('main') ?? scope) : scope;
    if (focusInitial(root)) return;
    if (++attempt < 16) autofocusTimer = setTimeout(tryFocus, 250);
  };
  autofocusTimer = setTimeout(tryFocus, 0);
}

/** Dieselbe Karte — oder, wenn der Feed neu geladen hat, die an derselben Stelle. */
function restoreTarget(main: HTMLElement, memo: FocusMemo): HTMLElement | null {
  const candidates = navigableIn(main);
  if (memo.href) {
    const same = candidates.find((el) => el.getAttribute('href') === memo.href);
    if (same) return same;
  }
  let best: HTMLElement | null = null;
  let bestDist = Infinity;
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    const d = Math.hypot(
      r.left + r.width / 2 - memo.x,
      r.top + r.height / 2 + window.scrollY - memo.y,
    );
    if (d < bestDist) {
      bestDist = d;
      best = el;
    }
  }
  return best;
}

// ── Start/Stopp ────────────────────────────────────────────────────────────

const HINT_KEY = 'mt_tv_hint';
let hintChecked = false;

function showHintOnce(): void {
  if (hintChecked) return;
  hintChecked = true;
  try {
    if (localStorage.getItem(HINT_KEY)) return;
    localStorage.setItem(HINT_KEY, '1');
  } catch {
    return;
  }
  setTimeout(() => toast(t('tv.longPressHint'), 'info'), 1200);
}

/** Verdrahtet die Fernbedienung; Rückgabe baut alles wieder ab. */
export function startRemoteControl(): () => void {
  window.addEventListener('keydown', onKeydownCapture, true);
  window.addEventListener('keyup', onKeyupCapture, true);
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('keyup', onKeyup);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);
  document.addEventListener('input', onInput, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  setBeforeFocus(guardField);
  const observer = new MutationObserver(queueScopeCheck);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    // class: Menüs werden erst nach dem Positionieren sichtbar (invisible → sichtbar)
    attributeFilter: ['data-tv-trap', 'aria-modal', 'class'],
  });
  queueScopeCheck();
  // Beim Start ist noch nichts markiert — nicht erst auf die erste Taste warten
  tvAfterNavigate(undefined);
  return () => {
    window.removeEventListener('keydown', onKeydownCapture, true);
    window.removeEventListener('keyup', onKeyupCapture, true);
    window.removeEventListener('keydown', onKeydown);
    window.removeEventListener('keyup', onKeyup);
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
    document.removeEventListener('input', onInput, true);
    document.removeEventListener('pointerdown', onPointerDown, true);
    setBeforeFocus(null);
    observer.disconnect();
    trapStack.length = 0;
  };
}
