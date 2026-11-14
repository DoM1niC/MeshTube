import { apiFetch } from '#lib/api.ts';

// Kanäle, die der angemeldete Nutzer bearbeiten darf (eigene + geteilte, also
// alles aus `/channels/mine`).
//
// Warum ein eigener Store: Das Karten-Menü hängt EINMAL im Layout und muss für
// jede beliebige Karte entscheiden, ob „Bearbeiten" dazugehört. Ein Request pro
// Karte wäre absurd, und die eigene Kanalliste ändert sich innerhalb einer
// Sitzung praktisch nie — also einmal laden und im Speicher halten.
// Geladen wird im Layout, sobald jemand angemeldet ist (Gäste lösen keinen
// Request aus). Bewusst nicht erst beim Öffnen eines Menüs: Der Eintrag käme
// dann einen Wimpernschlag zu spät und schöbe die sichtbaren Einträge nach unten.

// `handle` dazu: Der Drawer verlinkt „Mein Kanal" und fragte dafür dieselbe
// Liste ein zweites Mal ab.
const state = $state({ ids: [] as string[], channels: [] as { id: string; handle: string }[] });
let pending: Promise<void> | null = null;
// Zählt Kontowechsel: Eine Antwort, die noch für das vorige Konto unterwegs
// war, darf die Liste des neuen nicht füllen.
let generation = 0;

/** Einmal pro Sitzung laden (parallele Aufrufe teilen sich denselben Request). */
export function loadMyChannels(): Promise<void> {
  const mine = generation;
  pending ??= (async () => {
    try {
      const res = await apiFetch('/api/v1/channels/mine');
      if (mine !== generation) return;
      if (!res.ok) {
        // Nicht angemeldet o. Ä.: leer lassen, aber erneut versuchen dürfen —
        // sonst bliebe „Bearbeiten" nach dem Anmelden für immer aus.
        pending = null;
        return;
      }
      const rows = (await res.json()) as { id: string; handle: string }[];
      if (mine !== generation) return;
      state.ids = rows.map((c) => c.id);
      state.channels = rows.map((c) => ({ id: c.id, handle: c.handle }));
    } catch {
      if (mine === generation) pending = null;
    }
  })();
  return pending;
}

/** Darf der Nutzer Inhalte dieses Kanals bearbeiten? */
export function canEditChannel(channelId: string | null | undefined): boolean {
  return channelId != null && state.ids.includes(channelId);
}

/** Handle des ersten eigenen Kanals („Mein Kanal" im Drawer), null = keiner/noch nicht geladen. */
export function myFirstChannelHandle(): string | null {
  return state.channels[0]?.handle ?? null;
}

/** Nach Ab-/Anmelden verwerfen — die Liste gehört zum jeweiligen Konto. */
export function resetMyChannels(): void {
  generation++;
  state.ids = [];
  state.channels = [];
  pending = null;
}
