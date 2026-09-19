// Räumliche Navigation für die Fernbedienung (Android TV).
//
// Ein Steuerkreuz kennt nur „hoch/runter/links/rechts" — welches Element in
// der gedrückten Richtung als nächstes dran ist, muss die Seite selbst
// ausrechnen. Tab-Reihenfolge taugt dafür nicht: Sie springt im Grid zeilenweise
// durch, und ein „runter" aus der zweiten Spalte landete in der dritten.
//
// Chromium bringt zwar eine eigene Spatial Navigation mit (die Android-WebView
// schaltet sie auf Geräten ohne Touchscreen ein), aber deren Verhalten wechselt
// mit der WebView-Version und kennt weder unsere Fallen (Dialoge, Vollbild-
// Player) noch die Ausnahmen (Player spult mit ←/→, Shorts blättern mit ↑/↓).
// Deshalb rechnet die App selbst und unterdrückt die Standardaktion.
//
// Stellschrauben im Markup:
//   data-tv-skip                Teilbaum ist für die Fernbedienung unsichtbar
//   data-tv-trap                begrenzt die Navigation auf sich (wie aria-modal)
//   data-tv-autofocus           bevorzugtes Ziel beim Betreten einer Seite/Falle;
//                               an einem Container: sein erstes Element
//   data-tv-up|down|left|right  feste Nachbarn (CSS-Selektor, „stop" = Wand);
//                               gilt auch für alle Nachfahren des Elements

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const FOCUSABLE = [
  'a[href]',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  'summary',
  '[tabindex]',
  '[contenteditable=""]',
  '[contenteditable="true"]',
].join(',');

/** Überlagerungen, die die Navigation auf sich begrenzen. */
export const TRAP_SELECTOR = '[aria-modal="true"], [data-tv-trap]';

const SKIP_SELECTOR = '[data-tv-skip], [inert], [aria-hidden="true"]';

type VisibilityOptions = {
  checkOpacity?: boolean;
  checkVisibilityCSS?: boolean;
  opacityProperty?: boolean;
  visibilityProperty?: boolean;
};

/**
 * Wirklich sichtbar? `checkVisibility` prüft auch die Vorfahren (display:none,
 * opacity 0 einer ausgeblendeten Steuerleiste …). Beide Optionsnamen, weil ältere
 * WebViews (Chromium < 121) nur die alten kennen. Ohne die API bleibt der Blick
 * aufs Element selbst.
 */
export function isVisible(el: HTMLElement): boolean {
  const check = (el as HTMLElement & { checkVisibility?: (o: VisibilityOptions) => boolean })
    .checkVisibility;
  if (typeof check === 'function') {
    return check.call(el, {
      checkOpacity: true,
      checkVisibilityCSS: true,
      opacityProperty: true,
      visibilityProperty: true,
    });
  }
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0;
}

/** Per Fernbedienung erreichbar: fokussierbar, sichtbar, nicht ausgeklammert. */
export function isNavigable(el: Element): boolean {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  if (el.tabIndex < 0) return false;
  if (el.closest(SKIP_SELECTOR)) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  return isVisible(el);
}

/** Alle erreichbaren Elemente unterhalb von `root`, in Dokumentreihenfolge. */
export function navigableIn(root: ParentNode): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(FOCUSABLE)) if (isNavigable(el)) out.push(el);
  return out;
}

/**
 * Die oberste offene Falle (Dialog, Menü, Vollbild-Player) — sonst das ganze
 * Dokument. Die LETZTE sichtbare im DOM gewinnt: Overlays hängen hinter dem
 * Seiteninhalt (UiHost, Portale), ein später geöffnetes liegt also weiter oben.
 */
export function activeScope(): HTMLElement {
  const traps = document.querySelectorAll<HTMLElement>(TRAP_SELECTOR);
  for (let i = traps.length - 1; i >= 0; i--) {
    const trap = traps[i];
    if (trap.isConnected && isVisible(trap)) return trap;
  }
  return document.body;
}

/** Bevorzugtes Ziel in einem Bereich: markiertes Autofokus-Ziel, sonst das erste. */
export function preferredIn(root: ParentNode): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>('[data-tv-autofocus]')) {
    if (isNavigable(el)) return el;
    // Container (Feed, Reihe): dessen erstes Element — die erste Karte
    const first = el.closest(SKIP_SELECTOR) ? null : navigableIn(el)[0];
    if (first) return first;
  }
  // Erst im sichtbaren Bereich suchen — nach „Zurück" steht die Seite evtl.
  // schon weiter unten, und das erste Element im Dokument läge außer Sicht.
  const all = navigableIn(root);
  const inView = all.find((el) => {
    const r = el.getBoundingClientRect();
    return r.bottom > headerBottom() && r.top < window.innerHeight && r.right > 0;
  });
  // Eine Falle, die selbst der einzige Knopf ist (Lightbox), fokussiert sich selbst
  const self = all.length === 0 && root instanceof HTMLElement && isNavigable(root) ? root : null;
  return inView ?? all[0] ?? self;
}

/** Unterkante der fixen Topbar — Inhalte dahinter gelten als verdeckt. */
function headerBottom(): number {
  const header = document.querySelector<HTMLElement>('[data-topbar]');
  return header ? header.getBoundingClientRect().bottom : 0;
}

function boxOf(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/**
 * Wertung eines Kandidaten in einer Richtung — kleiner ist besser, null heißt
 * „liegt nicht in dieser Richtung". Reine Funktion (nur Rechtecke), damit sie
 * sich ohne DOM prüfen lässt.
 *
 * - Der Kandidat muss HINTER der Vorderkante liegen; ein Überstand von bis zu
 *   30 % der kleineren Höhe/Breite ist erlaubt (leicht versetzte Zeilen).
 * - Abstand in Laufrichtung + dreifach gewichtete Lücke quer dazu: Im Grid
 *   gewinnt die Karte direkt darunter vor der schräg darunter.
 * - Gleichstand löst die Ausrichtung auf. Ist das Ausgangselement viel breiter
 *   (Player → Zeile darunter), zählt die linke Kante statt der Mitte — sonst
 *   landete „runter" mitten in einer Knopfreihe statt an ihrem Anfang.
 */
export function directionalScore(from: Box, to: Box, dir: Direction): number | null {
  const vertical = dir === 'up' || dir === 'down';
  const fromMain = vertical ? [from.top, from.bottom] : [from.left, from.right];
  const toMain = vertical ? [to.top, to.bottom] : [to.left, to.right];
  const fromCross = vertical ? [from.left, from.right] : [from.top, from.bottom];
  const toCross = vertical ? [to.left, to.right] : [to.top, to.bottom];

  const fromSize = fromMain[1] - fromMain[0];
  const toSize = toMain[1] - toMain[0];
  const tolerance = Math.min(fromSize, toSize) * 0.3;
  const forward = dir === 'down' || dir === 'right';

  let gap: number;
  if (forward) {
    if (toMain[0] < fromMain[1] - tolerance || toMain[1] <= fromMain[1]) return null;
    gap = Math.max(0, toMain[0] - fromMain[1]);
  } else {
    if (toMain[1] > fromMain[0] + tolerance || toMain[0] >= fromMain[0]) return null;
    gap = Math.max(0, fromMain[0] - toMain[1]);
  }

  const crossGap = Math.max(
    0,
    Math.max(fromCross[0], toCross[0]) - Math.min(fromCross[1], toCross[1]),
  );
  const fromCrossSize = fromCross[1] - fromCross[0];
  const toCrossSize = toCross[1] - toCross[0];
  const align =
    fromCrossSize > toCrossSize * 2
      ? Math.abs(toCross[0] - fromCross[0])
      : Math.abs((toCross[0] + toCross[1]) / 2 - (fromCross[0] + fromCross[1]) / 2);

  return gap + crossGap * 3 + align * 0.35;
}

/** Nächster Kandidat in einer Richtung (oder null). */
export function pickInDirection(
  from: Box,
  dir: Direction,
  candidates: readonly { box: Box }[],
): number | null {
  let best: number | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const score = directionalScore(from, candidates[i].box, dir);
    if (score !== null && score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * Ist das fokussierte Element senkrecht komplett aus dem Bild gescrollt (nach
 * Scroll-Schritten durch langen Text), startet die Suche an der Bildkante auf
 * SEINER Seite — sonst spränge „runter" zurück zu dem Element, von dem aus man
 * weggescrollt hat, statt beim nächsten sichtbaren weiterzumachen.
 */
function offscreenOrigin(current: HTMLElement, dir: Direction): Box | null {
  if (dir !== 'up' && dir !== 'down') return null;
  if (isFixed(current)) return null;
  const box = boxOf(current);
  const top = headerBottom();
  const bottom = window.innerHeight;
  if (box.bottom > top && box.top < bottom) return null;
  const edge = box.bottom <= top ? top : bottom;
  return { left: box.left, right: box.right, top: edge - 1, bottom: edge };
}

function isFixed(el: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const pos = getComputedStyle(node).position;
    if (pos === 'fixed' || pos === 'sticky') return true;
  }
  return false;
}

/**
 * Die Seitenleiste klappt bei Fokus über den Inhalt auf. Nach rechts gerechnet
 * wird von ihrer EINGEKLAPPTEN Kante (= Beginn des Inhalts) — sonst läge die
 * erste Spalte unter der breiten Leiste und würde übersprungen.
 */
function sidebarOrigin(current: HTMLElement, dir: Direction): Box | null {
  if (dir !== 'right' || !current.closest('[data-sidebar]')) return null;
  const main = document.querySelector('main');
  if (!main) return null;
  const edge = main.getBoundingClientRect().left + parseFloat(getComputedStyle(main).paddingLeft);
  const box = boxOf(current);
  return { ...box, left: Math.min(box.left, edge - 2), right: Math.min(box.right, edge - 1) };
}

/** Feste Nachbarn aus data-tv-<richtung> (am Element oder einem Vorfahren). */
function explicitTarget(current: HTMLElement, dir: Direction): HTMLElement | 'stop' | null {
  const attr = `data-tv-${dir}`;
  const holder = current.closest<HTMLElement>(`[${attr}]`);
  const selector = holder?.getAttribute(attr);
  if (!selector) return null;
  if (selector === 'stop') return 'stop';
  // 'auto' hebt die Vorgabe eines Vorfahren wieder auf: Innerhalb einer Gruppe
  // (z. B. Pause/Ton im Shorts-Player) soll die Geometrie entscheiden, während
  // der umgebende Container für alles andere einen festen Nachbarn vorgibt.
  if (selector === 'auto') return null;
  try {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el !== current && isNavigable(el)) return el;
    }
  } catch {
    /* ungültiger Selektor im Markup → wie „kein fester Nachbar" */
  }
  return null;
}

/**
 * Scrollbarer Vorfahre, der in dieser Richtung noch Platz hat — sonst das
 * Dokument. Nie über die offene Falle hinaus: Ein Dialog darf nicht die Seite
 * dahinter wegscrollen.
 */
function scrollerFor(
  el: HTMLElement | null,
  dir: Direction,
  scope: HTMLElement,
): HTMLElement | null {
  const vertical = dir === 'up' || dir === 'down';
  for (
    let node = el?.parentElement ?? null;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const style = getComputedStyle(node);
    const overflow = vertical ? style.overflowY : style.overflowX;
    if ((overflow === 'auto' || overflow === 'scroll') && canScroll(node, dir)) return node;
    if (node === scope) return null;
  }
  if (scope !== document.body) return null;
  const root = document.scrollingElement as HTMLElement | null;
  return root && canScroll(root, dir) ? root : null;
}

function canScroll(node: HTMLElement, dir: Direction): boolean {
  if (dir === 'down') return node.scrollTop + node.clientHeight < node.scrollHeight - 1;
  if (dir === 'up') return node.scrollTop > 0;
  if (dir === 'right') return node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
  return node.scrollLeft > 0;
}

/**
 * Wird vor jedem Fokuswechsel der Navigation gerufen (tvRemote.ts schützt dort
 * Textfelder, bevor die WebView ihre Tastatur aufklappt — siehe guardField).
 */
let beforeFocus: ((el: HTMLElement) => void) | null = null;
export function setBeforeFocus(fn: ((el: HTMLElement) => void) | null): void {
  beforeFocus = fn;
}

// 'instant' kennen ältere WebViews als ScrollBehavior nicht (TypeError) —
// 'auto' ist dort dasselbe, solange kein scroll-behavior: smooth greift.
const behaviorOf = (instant?: boolean): ScrollBehavior => (instant ? 'auto' : 'smooth');

/** Element fokussieren und so ins Bild holen, dass Kontext drumherum bleibt. */
export function focusElement(el: HTMLElement, opts: { instant?: boolean } = {}): void {
  beforeFocus?.(el);
  el.focus({ preventScroll: true });
  // scroll-padding (app.css, html.tv) hält Abstand zur Topbar und zum Rand
  el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: behaviorOf(opts.instant) });
}

/** Hauptinhalt der Seite — dort beginnt die Navigation, nicht in der Topbar. */
function pageContent(): HTMLElement {
  return document.querySelector<HTMLElement>('main') ?? document.body;
}

/**
 * Einen Schritt in eine Richtung gehen. Liegt das nächste Ziel weiter als eine
 * Bildschirmhöhe entfernt (dazwischen nur Text — Beschreibung, Kommentare) und
 * lässt sich scrollen, wird stattdessen ein Stück gescrollt: Sonst wäre, was
 * zwischen zwei fokussierbaren Elementen steht, per Fernbedienung unlesbar.
 * Rückgabe: ob sich etwas bewegt hat.
 */
export function navigate(dir: Direction, opts: { instant?: boolean } = {}): boolean {
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && active !== document.body ? active : null;
  const scope = activeScope();
  const current = focused && scope.contains(focused) ? focused : null;

  // Nichts fokussiert oder Fokus außerhalb der offenen Falle (Dialog ging eben
  // auf) → erst einmal hinein, egal in welche Richtung gedrückt wurde.
  if (!current) {
    return focusInitial(scope === document.body ? pageContent() : scope) || focusInitial(scope);
  }

  const fixed = explicitTarget(current, dir);
  if (fixed === 'stop') return false;
  if (fixed) {
    focusElement(fixed, opts);
    return true;
  }

  const offscreen = offscreenOrigin(current, dir);
  const from = offscreen ?? sidebarOrigin(current, dir) ?? boxOf(current);
  const candidates = navigableIn(scope)
    // Nach Scroll-Schritten darf das alte Element selbst wieder Ziel sein;
    // Container des fokussierten Elements (Player um seine Knöpfe) nie.
    .filter((el) => (el === current ? offscreen !== null : !el.contains(current)))
    .map((el) => ({ el, box: boxOf(el) }));
  const index = pickInDirection(from, dir, candidates);
  const scroller = scrollerFor(current, dir, scope);

  if (index !== null) {
    const target = candidates[index];
    const distance =
      dir === 'down'
        ? target.box.top - from.bottom
        : dir === 'up'
          ? from.top - target.box.bottom
          : 0;
    if (scroller && distance > window.innerHeight * 0.85) {
      scrollStep(scroller, dir, opts);
      return true;
    }
    focusElement(target.el, opts);
    return true;
  }

  if (scroller) {
    scrollStep(scroller, dir, opts);
    return true;
  }
  return false;
}

function scrollStep(scroller: HTMLElement, dir: Direction, opts: { instant?: boolean }): void {
  const vertical = dir === 'up' || dir === 'down';
  const size = vertical
    ? Math.min(scroller.clientHeight, window.innerHeight)
    : Math.min(scroller.clientWidth, window.innerWidth);
  const amount = Math.round(size * 0.6) * (dir === 'down' || dir === 'right' ? 1 : -1);
  scroller.scrollBy({
    top: vertical ? amount : 0,
    left: vertical ? 0 : amount,
    behavior: behaviorOf(opts.instant),
  });
}

/**
 * „Zurück" auf der Startseite (keine Historie mehr): Steht die Seite weiter
 * unten, erst nach oben springen und das erste Element markieren — true heißt
 * „erledigt, App NICHT beenden". Nur im Fernseher-Modus.
 */
export function tvBackToTop(): boolean {
  if (!document.documentElement.classList.contains('tv') || window.scrollY < 8) return false;
  window.scrollTo({ top: 0, behavior: 'auto' });
  focusInitial(pageContent());
  return true;
}

/**
 * Fokus in einen Bereich setzen (Seite betreten, Dialog geöffnet). Ohne
 * Scroll-Animation: Beim Betreten zählt, dass sofort etwas markiert ist.
 */
export function focusInitial(root: ParentNode = activeScope()): boolean {
  const target = preferredIn(root);
  if (!target) return false;
  beforeFocus?.(target);
  target.focus({ preventScroll: true });
  const r = target.getBoundingClientRect();
  if (r.top < headerBottom() || r.bottom > window.innerHeight) {
    target.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }
  return true;
}
