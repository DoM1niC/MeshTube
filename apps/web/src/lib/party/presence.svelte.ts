// Winziger Vorposten der Watch Party für das Root-Layout. Die eigentliche Logik
// (party.svelte.ts: WebSocket, Synchronisieren, Chat) steckt nicht im
// Start-Bundle — sie wird nur gebraucht, wenn dieser Tab eine Party gemerkt hat
// oder eine Seite sie ohnehin lädt (Watch, Remote, /party). Beides meldet dieses
// Modul, damit das Layout dann initParty() ruft: Ohne die Konto-ID im Modul
// überlebte eine auf der Watch-Seite gestartete Party kein Neuladen.

export const PARTY_STORAGE_KEY = 'mt_party';

export const partyPresence = $state({ loaded: false });

/** Hat dieser Tab eine Party gemerkt (sessionStorage)? */
export function hasStoredParty(): boolean {
  try {
    return sessionStorage.getItem(PARTY_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}
