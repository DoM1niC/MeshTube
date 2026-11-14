// Änderungssignal für Abos: Der Abonnieren-Knopf meldet hier, dass sich die
// eigene Abo-Liste geändert hat. Wer sie anzeigt (Drawer), lädt daraufhin beim
// nächsten Gebrauch neu — statt bei jedem Öffnen oder erst nach F5.

const state = $state({ version: 0 });

/** Abo hinzugekommen oder beendet. */
export function notifySubscriptionsChanged(): void {
  state.version++;
}

/** Reaktiv lesbarer Stand — ändert sich mit jeder gemeldeten Änderung. */
export function subscriptionsVersion(): number {
  return state.version;
}
