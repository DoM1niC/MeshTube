import { apiFetch } from '$lib/api';
import type { VideoStatus, VideoVisibility } from '@meshtube/shared';
import type { PageLoad } from './$types';

export interface AdminVideo {
  id: string;
  title: string;
  status: VideoStatus;
  visibility: VideoVisibility;
  isShort: boolean;
  thumbnailUrl: string | null;
  importedFrom: string | null;
  createdAt: number;
  channel: { id: string; handle: string; name: string };
}

export interface AdminVideoList {
  items: AdminVideo[];
  nextCursor: string | null;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/videos', undefined, fetch);
  return {
    videos: (res.ok ? await res.json() : { items: [], nextCursor: null }) as AdminVideoList,
  };
};
