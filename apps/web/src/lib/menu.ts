// Gemeinsame Typen für das Kontext-/Aktionsmenü (CommentActionMenu). Liegt als
// reines TS-Modul hier, damit sowohl Komponenten als auch der ui.svelte-Store
// (actionMenuState) die Typen ohne Zyklus über eine .svelte-Datei importieren.

export type CommentMenuIcon =
  | 'copy'
  | 'like'
  | 'dislike'
  | 'reply'
  | 'edit'
  | 'delete'
  | 'clock'
  | 'queue'
  | 'playlist'
  | 'open'
  | 'share'
  | 'move'
  | 'channel'
  | 'log'
  | 'ban'
  | 'pin'
  | 'check'
  | 'retry'
  | 'dismiss'
  | 'stop'
  | 'cast';

export interface CommentMenuItem {
  key: string;
  label: string;
  icon?: CommentMenuIcon;
  /**
   * Statt eines Icons ein Emoji (Twemoji-Grafik) zeigen — für die
   * Reaktionsauswahl, die auf Touch nur über dieses Menü erreichbar ist.
   */
  emoji?: string;
  /** hebt den Eintrag hervor (z. B. aktuelle Reaktion) */
  active?: boolean;
  /** rote Darstellung (Löschen) */
  danger?: boolean;
  onSelect: () => void;
}
