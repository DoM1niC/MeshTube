// Übergabe einer per „Teilen" empfangenen Videodatei vom Layout an die
// Upload-Seite. Eine Datei passt nicht in die URL (anders als beim geteilten
// LINK, der als ?import= mitreist), deshalb dieser Modul-Zwischenspeicher:
// Das Layout nimmt den Intent entgegen und navigiert nach /upload?shared=1,
// die Upload-Seite holt die Datei hier ab.
import type { SharedFile } from './native';

let pending: SharedFile | null = null;

export function setPendingSharedFile(file: SharedFile): void {
  pending = file;
}

/** Einmalig abholen — ein erneuter Seitenaufruf soll nichts wieder hochladen. */
export function takePendingSharedFile(): SharedFile | null {
  const file = pending;
  pending = null;
  return file;
}
