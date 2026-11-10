// Winziger Vorposten der Upload-Warteschlange für das Root-Layout (wie
// party/presence): Die Warteschlange samt tus-js-client lädt nur die
// Upload-Seite. Läuft dort etwas oder fehlt noch das Speichern, meldet sie es
// hier — dann holt das Layout die kleine Fortschrittsleiste für alle anderen
// Seiten nach. Ohne Uploads kostet das Start-Bundle damit nur dieses Objekt.

export const uploadPresence = $state({ active: false });
