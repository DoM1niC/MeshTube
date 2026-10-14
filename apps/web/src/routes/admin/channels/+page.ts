import { apiFetch } from '#lib/api.ts';
import type { PageLoad } from './$types';

export interface AdminChannel {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  isDefault: boolean;
  banned: boolean;
  synced: boolean;
  owner: { email: string; displayName: string };
  videoCount: number;
  createdAt: number;
}

export interface AdminChannelList {
  items: AdminChannel[];
  nextCursor: number | null;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/channels', undefined, fetch);
  return {
    channels: (res.ok ? await res.json() : { items: [], nextCursor: null }) as AdminChannelList,
  };
};
