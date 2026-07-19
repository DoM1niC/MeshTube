// Reaktive, localStorage-gesicherte Wiedergabe-Einstellungen. Ein gemeinsamer
// Singleton für die Einstellungsseite (schreibt) UND den Player (liest reaktiv),
// damit Änderungen sofort wirken. SSR-sicher über `typeof window`.

export type QualityPref = 'auto' | 'high' | 'saver';

export const seekOptions = [5, 10, 15, 30] as const;
const qualityValues: readonly QualityPref[] = ['auto', 'high', 'saver'];

const AUTOPLAY_KEY = 'mt_autoplay_next';
const SEEK_KEY = 'mt_seek_seconds';
const QUALITY_KEY = 'mt_quality_pref';
const PIP_KEY = 'mt_pip';

function read(key: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    /* localStorage nicht verfügbar */
  }
}

function initialSeek(): number {
  const n = Number(read(SEEK_KEY));
  return (seekOptions as readonly number[]).includes(n) ? n : 10;
}
function initialQuality(): QualityPref {
  const q = read(QUALITY_KEY);
  return q && qualityValues.includes(q as QualityPref) ? (q as QualityPref) : 'auto';
}

// Shared reaktiver Zustand (Svelte-5-Runes-Modul).
export const playerPrefs = $state({
  autoplayNext: read(AUTOPLAY_KEY) !== '0', // Default an (wie YouTube)
  seekSeconds: initialSeek(),
  quality: initialQuality(),
  pip: read(PIP_KEY) !== '0', // Bild-in-Bild, Default an
});

export function setAutoplay(value: boolean): void {
  playerPrefs.autoplayNext = value;
  write(AUTOPLAY_KEY, value ? '1' : '0');
}
export function setSeekSeconds(value: number): void {
  playerPrefs.seekSeconds = value;
  write(SEEK_KEY, String(value));
}
export function setQuality(value: QualityPref): void {
  playerPrefs.quality = value;
  write(QUALITY_KEY, value);
}
export function setPip(value: boolean): void {
  playerPrefs.pip = value;
  write(PIP_KEY, value ? '1' : '0');
}
