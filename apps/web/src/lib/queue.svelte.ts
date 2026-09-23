// Wiedergabe-Warteschlange (client-seitig, in localStorage persistiert). Karten
// legen Videos ab („Zur Warteschlange"), die Watch-Seite spielt sie nach dem
// aktuellen Video automatisch ab (vor den „Weitere Videos"). Kein Server-Zustand.

import type { PublicVideo } from '@meshtube/shared';

export interface QueueItem {
  id: string;
  title: string;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  isShort: boolean;
  channelName: string;
  channelHandle: string;
}

const KEY = 'mt_queue';

function read(): QueueItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as QueueItem[]) : [];
  } catch {
    return [];
  }
}

function write(items: QueueItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    /* Speicher voll / privater Modus — ignorieren */
  }
}

export const queue = $state<{ items: QueueItem[] }>({ items: read() });

function toItem(v: PublicVideo): QueueItem {
  return {
    id: v.id,
    title: v.title,
    thumbnailUrl: v.thumbnailUrl,
    durationSeconds: v.durationSeconds,
    isShort: v.isShort,
    channelName: v.channel.name,
    channelHandle: v.channel.handle,
  };
}

/** true, wenn hinzugefügt; false, wenn schon in der Warteschlange. */
export function enqueue(video: PublicVideo): boolean {
  if (queue.items.some((i) => i.id === video.id)) return false;
  queue.items.push(toItem(video));
  write(queue.items);
  return true;
}

/**
 * Fertigen Eintrag ablegen — für Quellen ohne PublicVideo (ein Handy legt per
 * „Auf dem Fernseher abspielen" ein Video in die Warteschlange des Fernsehers).
 */
export function enqueueItem(item: QueueItem): boolean {
  if (queue.items.some((i) => i.id === item.id)) return false;
  queue.items.push(item);
  write(queue.items);
  return true;
}

export function removeFromQueue(id: string): void {
  const i = queue.items.findIndex((x) => x.id === id);
  if (i > -1) {
    queue.items.splice(i, 1);
    write(queue.items);
  }
}

/** Nächstes Element entnehmen (für Autoplay auf der Watch-Seite). */
export function dequeueNext(): QueueItem | null {
  const next = queue.items.shift() ?? null;
  if (next) write(queue.items);
  return next;
}

export function clearQueue(): void {
  queue.items = [];
  write([]);
}
