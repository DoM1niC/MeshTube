// Globale UI-Helfer: nativer Bestätigungs-Dialog + Toasts (statt Browser-alert/confirm)

import type { PublicVideo } from '@meshtube/shared';
import type { CommentMenuItem } from './menu';
import type { PressMenuVariant } from './pressMenu';
import type { RemoteVideo } from './subscriptions';

import { t } from '#lib/i18n/index.svelte.ts';
interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}

export const confirmState = $state({
  open: false,
  title: '',
  message: '',
  // wird bei jedem Öffnen gesetzt (confirmDialog)
  confirmLabel: '',
  danger: false,
  resolve: null as ((value: boolean) => void) | null,
});

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  // Noch eine Frage offen (zweiter Aufruf, bevor die erste beantwortet ist)?
  // Die gilt als abgelehnt — ihr Aufrufer wartete sonst für immer.
  confirmState.resolve?.(false);
  confirmState.title = opts.title;
  confirmState.message = opts.message;
  confirmState.confirmLabel = opts.confirmLabel ?? t('common.confirm');
  confirmState.danger = opts.danger ?? false;
  confirmState.open = true;
  return new Promise((resolve) => {
    confirmState.resolve = resolve;
  });
}

export function settleConfirm(value: boolean): void {
  confirmState.resolve?.(value);
  confirmState.resolve = null;
  confirmState.open = false;
}

// Lightbox: Bilder (Avatare, Banner, …) groß anzeigen
export const lightboxState = $state({
  open: false,
  src: '',
  alt: '',
  round: false,
});

export function openLightbox(src: string, alt = '', round = false): void {
  lightboxState.src = src;
  lightboxState.alt = alt;
  lightboxState.round = round;
  lightboxState.open = true;
}

export function closeLightbox(): void {
  lightboxState.open = false;
}

// Teilen-Dialog: Popup mit Link-Kopie, optionalem Start-Zeitstempel und
// Social-Zielen — geöffnet über shareLink() aus #lib/share.ts.
export const shareState = $state({
  open: false,
  title: '',
  // Basis-URL (bereits extern aufgelöst über pageUrl); der Dialog hängt ggf.
  // den Zeitstempel an.
  url: '',
  // Aktuelle Wiedergabezeit in Sekunden → aktiviert das „Anfangen bei"-Feld.
  // null = die geteilte Seite kennt keinen Zeitstempel (Kanal, Playlist …).
  startAtSeconds: null as number | null,
  // Einbettungscode anbieten? null = nach URL entscheiden (/watch/… ja).
  // Live-Seiten setzen es ausdrücklich — nur offene Streams sind einbettbar.
  embeddable: null as boolean | null,
});

export function openShareDialog(opts: {
  title?: string;
  url: string;
  startAtSeconds?: number | null;
  embeddable?: boolean | null;
}): void {
  shareState.title = opts.title ?? '';
  shareState.embeddable = opts.embeddable ?? null;
  shareState.url = opts.url;
  shareState.startAtSeconds =
    opts.startAtSeconds != null && Number.isFinite(opts.startAtSeconds)
      ? Math.max(0, Math.floor(opts.startAtSeconds))
      : null;
  shareState.open = true;
}

export function closeShareDialog(): void {
  shareState.open = false;
}

export type ToastType = 'success' | 'error' | 'info';

let toastCounter = 0;
export const toasts = $state<Array<{ id: number; text: string; type: ToastType }>>([]);

export function toast(text: string, type: ToastType = 'info'): void {
  const id = ++toastCounter;
  toasts.push({ id, text, type });
  setTimeout(() => removeToast(id), 4500);
}

export function removeToast(id: number): void {
  const index = toasts.findIndex((t) => t.id === id);
  if (index > -1) toasts.splice(index, 1);
}

// Karten-Overflow-Menü (3-Punkte auf Video-/Short-Karten). Das Menü selbst wird
// EINMAL auf Layout-Ebene gerendert und über diesen Store an der Klick-Position
// geöffnet — so umgeht es den Containing-Block-Trap (Card-Vorfahren bzw.
// HorizontalScroller mit container-type würden ein card-internes position:fixed
// verankern) und die Svelte-Event-Delegation-Fallen von Portalen.
// Normalisiertes Menü-Ziel — lokal (videos) ODER föderiert (remote_videos).
export interface CardMenuTarget {
  id: string;
  title: string;
  isShort: boolean;
  kind: 'local' | 'remote';
  // Nur lokal: volle PublicVideo für die Warteschlange (Queue läuft über /watch)
  queueItem: PublicVideo | null;
  /** Kanal des Videos — entscheidet, ob „Bearbeiten" (Studio) angeboten wird. */
  channelId: string | null;
}

export const cardMenuState = $state({
  open: false,
  target: null as CardMenuTarget | null,
  x: 0,
  y: 0,
  variant: 'popover' as PressMenuVariant,
});

function openCardMenuTarget(
  target: CardMenuTarget,
  x: number,
  y: number,
  variant: PressMenuVariant,
): void {
  cardMenuState.target = target;
  cardMenuState.x = x;
  cardMenuState.y = y;
  cardMenuState.variant = variant;
  cardMenuState.open = true;
}

export function openCardMenu(
  video: PublicVideo,
  x: number,
  y: number,
  variant: PressMenuVariant = 'popover',
): void {
  // Auch ein PublicVideo kann föderiert sein (remote: gemischte Feeds, „Weitere
  // Videos") — dann gelten die Regeln föderierter Ziele: keine Warteschlange
  // (die läuft über /watch), Playlist mit kind 'remote', kein „Bearbeiten".
  openCardMenuTarget(
    {
      id: video.id,
      title: video.title,
      isShort: video.isShort,
      kind: video.remote ? 'remote' : 'local',
      queueItem: video.remote ? null : video,
      channelId: video.remote ? null : video.channel.id,
    },
    x,
    y,
    variant,
  );
}

export function openRemoteCardMenu(
  video: RemoteVideo,
  x: number,
  y: number,
  variant: PressMenuVariant = 'popover',
): void {
  openCardMenuTarget(
    {
      id: video.id,
      title: video.title,
      isShort: video.isShort,
      kind: 'remote',
      queueItem: null,
      channelId: null,
    },
    x,
    y,
    variant,
  );
}

export function closeCardMenu(): void {
  cardMenuState.open = false;
}

// Umschalten: ist das Menü bereits für DIESE Karte offen → schließen, sonst öffnen.
// Für Rechtsklick/Long-Press (pressMenu), damit ein zweiter Auslöser schließt.
export function toggleCardMenu(
  video: PublicVideo,
  x: number,
  y: number,
  variant: PressMenuVariant = 'popover',
): void {
  if (cardMenuState.open && cardMenuState.target?.id === video.id) closeCardMenu();
  else openCardMenu(video, x, y, variant);
}

export function toggleRemoteCardMenu(
  video: RemoteVideo,
  x: number,
  y: number,
  variant: PressMenuVariant = 'popover',
): void {
  if (cardMenuState.open && cardMenuState.target?.id === video.id) closeCardMenu();
  else openRemoteCardMenu(video, x, y, variant);
}

// Generisches Aktionsmenü (Rechtsklick/Langdruck bzw. 3-Punkte-Button) für
// beliebige Listen-/Tabellenzeilen (Playlists, Verlauf, Admin-/Studio-Tabellen …).
// Ein einziges CommentActionMenu wird im Layout (UiHost → ActionMenu) gerendert und
// über diesen Store an der Auslöse-Position geöffnet — analog zu cardMenuState, aber
// mit frei definierbaren Einträgen. `key` identifiziert die Zeile (Toggle/Highlight).
export interface ActionMenuConfig {
  key: string;
  items: CommentMenuItem[];
  title?: string;
  x: number;
  y: number;
  variant?: PressMenuVariant;
  /** Popover-Ausrichtung: 'right' → rechtsbündig zu x (klappt nach links auf,
   *  für rechts sitzende Zeilen-Buttons). Default 'left' (an x, für Cursor). */
  align?: 'left' | 'right';
}

export const actionMenuState = $state({
  open: false,
  key: '',
  title: '',
  items: [] as CommentMenuItem[],
  x: 0,
  y: 0,
  variant: 'popover' as PressMenuVariant,
  align: 'left' as 'left' | 'right',
});

export function openActionMenu(cfg: ActionMenuConfig): void {
  actionMenuState.key = cfg.key;
  actionMenuState.items = cfg.items;
  actionMenuState.title = cfg.title ?? '';
  actionMenuState.x = cfg.x;
  actionMenuState.y = cfg.y;
  actionMenuState.variant = cfg.variant ?? 'popover';
  actionMenuState.align = cfg.align ?? 'left';
  actionMenuState.open = true;
}

export function closeActionMenu(): void {
  actionMenuState.open = false;
}

// Toggle: ist DAS Menü dieser Zeile bereits offen → schließen, sonst öffnen.
export function toggleActionMenu(cfg: ActionMenuConfig): void {
  if (actionMenuState.open && actionMenuState.key === cfg.key) closeActionMenu();
  else openActionMenu(cfg);
}

// „Zu Playlist hinzufügen": ein SaveToPlaylistDialog wird global im Layout
// gehostet und über diesen Store geöffnet (statt pro Karte eine Instanz).
export const saveToPlaylistState = $state({
  open: false,
  videoId: '',
  kind: 'local' as 'local' | 'remote',
});

export function openSaveToPlaylist(videoId: string, kind: 'local' | 'remote' = 'local'): void {
  saveToPlaylistState.videoId = videoId;
  saveToPlaylistState.kind = kind;
  saveToPlaylistState.open = true;
}
