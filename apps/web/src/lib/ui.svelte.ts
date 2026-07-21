// Globale UI-Helfer: nativer Bestätigungs-Dialog + Toasts (statt Browser-alert/confirm)

import type { PublicVideo } from '@meshtube/shared';
import type { PressMenuVariant } from './pressMenu';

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
  confirmLabel: 'Bestätigen',
  danger: false,
  resolve: null as ((value: boolean) => void) | null,
});

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  confirmState.title = opts.title;
  confirmState.message = opts.message;
  confirmState.confirmLabel = opts.confirmLabel ?? 'Bestätigen';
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

// Teilen-Dialog (Desktop/Web): Popup mit Link-Kopie, optionalem Start-Zeitstempel
// und Social-Zielen. In der App wird stattdessen das native Share-Sheet genutzt
// (siehe $lib/share.ts) — dieser Dialog ist der Web-Ersatz dafür.
export const shareState = $state({
  open: false,
  title: '',
  // Basis-URL (bereits extern aufgelöst über pageUrl); der Dialog hängt ggf.
  // den Zeitstempel an.
  url: '',
  // Aktuelle Wiedergabezeit in Sekunden → aktiviert das „Anfangen bei"-Feld.
  // null = die geteilte Seite kennt keinen Zeitstempel (Kanal, Playlist …).
  startAtSeconds: null as number | null,
});

export function openShareDialog(opts: {
  title?: string;
  url: string;
  startAtSeconds?: number | null;
}): void {
  shareState.title = opts.title ?? '';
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
export const cardMenuState = $state({
  open: false,
  video: null as PublicVideo | null,
  x: 0,
  y: 0,
  variant: 'popover' as PressMenuVariant,
});

export function openCardMenu(
  video: PublicVideo,
  x: number,
  y: number,
  variant: PressMenuVariant = 'popover',
): void {
  cardMenuState.video = video;
  cardMenuState.x = x;
  cardMenuState.y = y;
  cardMenuState.variant = variant;
  cardMenuState.open = true;
}

export function closeCardMenu(): void {
  cardMenuState.open = false;
}

// „Zu Playlist hinzufügen": ein SaveToPlaylistDialog wird global im Layout
// gehostet und über diesen Store geöffnet (statt pro Karte eine Instanz).
export const saveToPlaylistState = $state({
  open: false,
  videoId: '',
});

export function openSaveToPlaylist(videoId: string): void {
  saveToPlaylistState.videoId = videoId;
  saveToPlaylistState.open = true;
}
