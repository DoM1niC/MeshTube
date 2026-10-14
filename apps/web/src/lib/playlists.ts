// Typen & UI-Metadaten für Playlists (spiegelt apps/server/src/services/playlists.ts)
import type { PublicVideo } from '@meshtube/shared';
import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
import type { RemoteVideo } from '#lib/subscriptions.ts';

export type PlaylistVisibility = 'public' | 'unlisted' | 'private';

// Ein Playlist-/Watch-Later-Eintrag: lokal ODER föderiert (Remote).
export type PlaylistEntry =
  { kind: 'local'; video: PublicVideo } | { kind: 'remote'; video: RemoteVideo };

export interface PublicPlaylist {
  id: string;
  title: string;
  description: string;
  visibility: PlaylistVisibility;
  itemCount: number;
  /** Thumbnail des ersten Videos als Cover */
  coverUrl: string | null;
  owner: { id: string; displayName: string; avatarUrl: string | null };
  isOwner: boolean;
  createdAt: number;
  updatedAt: number;
}

const visibilityLabelKeys: Record<PlaylistVisibility, MessageKey> = {
  private: 'playlist.visibilityPrivate',
  unlisted: 'playlist.visibilityUnlisted',
  public: 'playlist.visibilityPublic',
};

/** Label + Stroke-Icon-Pfad (24×24) je Sichtbarkeit: Schloss, Link, Globus.
 *  `label` ist ein Getter → liefert immer die aktuell gewählte Sprache. */
export const playlistVisibilityMeta: Record<PlaylistVisibility, { label: string; icon: string }> = {
  private: {
    get label() {
      return t(visibilityLabelKeys.private);
    },
    icon: 'M8 10.5V7.5a4 4 0 0 1 8 0v3M6.5 10.5h11A1.5 1.5 0 0 1 19 12v6.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5V12a1.5 1.5 0 0 1 1.5-1.5z',
  },
  unlisted: {
    get label() {
      return t(visibilityLabelKeys.unlisted);
    },
    icon: 'M10.6 13.4a4 4 0 0 0 5.6 0l3.2-3.2a4 4 0 0 0-5.6-5.6l-1.6 1.6M13.4 10.6a4 4 0 0 0-5.6 0l-3.2 3.2a4 4 0 0 0 5.6 5.6l1.6-1.6',
  },
  public: {
    get label() {
      return t(visibilityLabelKeys.public);
    },
    icon: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM3.5 12h17M12 3c2.7 2.4 4.2 5.6 4.2 9s-1.5 6.6-4.2 9c-2.7-2.4-4.2-5.6-4.2-9s1.5-6.6 4.2-9z',
  },
};

/** Bequemer Label-Zugriff für Aufrufer ohne Icon-Bedarf (z. B. Select-Optionen), lokalisiert. */
export function playlistVisibilityLabel(visibility: PlaylistVisibility): string {
  return playlistVisibilityMeta[visibility].label;
}

/** Listen-Icon (Stroke-Linien); das Play-Dreieck wird separat gefüllt gerendert. */
export const playlistListIconLines = 'M4 6h16M4 10h16M4 14h9';
export const playlistListIconTriangle = 'M15.5 14.5v6l5-3z';

/** „Keine Videos" / „1 Video" / „5 Videos" */
export function formatItemCount(count: number): string {
  if (count === 0) return t('playlist.itemCountNone');
  return count === 1 ? t('playlist.itemCountOne') : t('playlist.itemCountMany', { count });
}
