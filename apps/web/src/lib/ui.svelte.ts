// Globale UI-Helfer: nativer Bestätigungs-Dialog + Toasts (statt Browser-alert/confirm)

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
