// Gemeinsame Helfer für „Auf dem Fernseher abspielen" (Fernseher- UND Handy-Seite).
import type { CastItem, CastItemRef, PublicVideo } from '@meshtube/shared';

type RefLike = Pick<CastItemRef, 'kind' | 'id'>;

export function castRefKey(ref: RefLike): string {
  return `${ref.kind}:${ref.id}`;
}

export function sameCastRef(a: RefLike | null | undefined, b: RefLike | null | undefined): boolean {
  return !!a && !!b && a.kind === b.kind && a.id === b.id;
}

/** Seite, auf der der Fernseher ein Element abspielt. */
export function castItemPath(item: Pick<CastItem, 'kind' | 'id' | 'isShort'>): string {
  if (item.kind === 'live') return `/live/@${item.id}`;
  // Shorts laufen im Swipe-Feed — lokale wie föderierte (die Feed-Route kennt beide)
  if (item.isShort) return `/shorts/${item.id}`;
  return item.kind === 'remote' ? `/remote/${item.id}` : `/watch/${item.id}`;
}

/** Lokales Video als Cast-Element (Titel/Bild für die Anzeige am Handy). */
export function castItemFromVideo(video: PublicVideo): CastItem {
  return {
    kind: 'video',
    id: video.id,
    title: video.title,
    thumbnailUrl: video.thumbnailUrl,
    channelName: video.channel.name,
    channelHandle: video.channel.handle,
    durationSeconds: video.durationSeconds,
    isShort: video.isShort,
  };
}
