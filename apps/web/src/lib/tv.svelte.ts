// Fernseher-Oberfläche (Android TV): Fokus-Navigation per Fernbedienung und
// 10-Fuß-Design. Aktiv, wenn die App auf einem Fernseher läuft (die native
// Schicht hängt „MeshTubeTV" an den User-Agent, siehe TvSupport.kt) oder der
// Nutzer es in den Einstellungen erzwingt — z. B. im Browser eines Fernsehers.
//
// `static/theme-init.js` setzt `html.tv` schon vor dem ersten Paint nach
// derselben Regel wie `tvPreferred()`; beide gleich halten.

const STORAGE_KEY = 'mt_tv';

/** Wahl in den Einstellungen: automatisch (nur auf Fernsehern), immer, nie. */
export type TvPreference = 'auto' | 'on' | 'off';

export const tv = $state({
  // Direkt aus der Klasse lesen, die theme-init.js gesetzt hat — so stimmt der
  // Zustand schon beim ersten Rendern jeder Komponente.
  active: typeof document !== 'undefined' && document.documentElement.classList.contains('tv'),
});

/** Läuft die App auf einem Fernseher (unabhängig von der Wahl des Nutzers)? */
export function isTvDevice(): boolean {
  return typeof navigator !== 'undefined' && /MeshTubeTV/.test(navigator.userAgent);
}

export function tvPreference(): TvPreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === '1' ? 'on' : raw === '0' ? 'off' : 'auto';
  } catch {
    return 'auto';
  }
}

function tvPreferred(): boolean {
  const pref = tvPreference();
  return pref === 'on' || (pref === 'auto' && isTvDevice());
}

export function setTvPreference(pref: TvPreference): void {
  try {
    if (pref === 'auto') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, pref === 'on' ? '1' : '0');
  } catch {
    /* ohne localStorage gilt die Wahl nur bis zum Neuladen */
  }
  applyTvMode(pref === 'on' || (pref === 'auto' && isTvDevice()));
}

// Die Fernbedienung (tvRemote + tvNav) braucht nur ein Fernseher — sie kommt
// erst, wenn der Modus aktiv wird, statt in jedem Start-Bundle mitzureisen.
// Beim Start setzt sie den Anfangsfokus selbst (startRemoteControl).
let remote: typeof import('./tvRemote') | null = null;
let loadingRemote: Promise<void> | null = null;
let stopRemote: (() => void) | null = null;

function applyTvMode(active: boolean): void {
  tv.active = active;
  document.documentElement.classList.toggle('tv', active);
  if (active && !stopRemote) {
    loadingRemote ??= import('./tvRemote').then((module) => {
      remote = module;
    });
    void loadingRemote.then(() => {
      // Inzwischen wieder ausgeschaltet oder schon gestartet? Dann nichts tun.
      if (tv.active && !stopRemote && remote) stopRemote = remote.startRemoteControl();
    });
  }
  if (!active && stopRemote) {
    stopRemote();
    stopRemote = null;
  }
}

/** Seitenwechsel aus dem Root-Layout — erreicht die Fernbedienung, sobald sie geladen ist. */
export function tvBeforeNavigate(): void {
  remote?.tvBeforeNavigate();
}

export function tvAfterNavigate(type: string | undefined): void {
  remote?.tvAfterNavigate(type);
}

/** Einmal im Root-Layout (Client): Modus anwenden und Fernbedienung verdrahten. */
export function initTv(): void {
  if (typeof document === 'undefined') return;
  applyTvMode(tvPreferred());
}
