// Fernseher-Oberfläche (Android TV): Fokus-Navigation per Fernbedienung und
// 10-Fuß-Design. Aktiv, wenn der Nutzer sie in den Einstellungen einschaltet —
// gedacht für den Browser eines Fernsehers. Eine automatische Geräteerkennung
// gibt es nicht: Der Browser eines Fernsehers verrät sich nicht zuverlässig,
// und die native Android-App zeigt diese Oberfläche gar nicht erst.
//
// Gespeichert pro Browser in localStorage `mt_tv`: '1' = an, alles andere
// (fehlt, früher auch '0') = aus. `static/theme-init.js` setzt `html.tv` schon
// vor dem ersten Paint nach derselben Regel wie `tvPreferred()`; beide gleich halten.

const STORAGE_KEY = 'mt_tv';

/** Wahl in den Einstellungen. */
export type TvPreference = 'on' | 'off';

export const tv = $state({
  // Direkt aus der Klasse lesen, die theme-init.js gesetzt hat — so stimmt der
  // Zustand schon beim ersten Rendern jeder Komponente.
  active: typeof document !== 'undefined' && document.documentElement.classList.contains('tv'),
});

export function tvPreference(): TvPreference {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1' ? 'on' : 'off';
  } catch {
    return 'off';
  }
}

function tvPreferred(): boolean {
  return tvPreference() === 'on';
}

export function setTvPreference(pref: TvPreference): void {
  try {
    if (pref === 'on') localStorage.setItem(STORAGE_KEY, '1');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ohne localStorage gilt die Wahl nur bis zum Neuladen */
  }
  applyTvMode(pref === 'on');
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
