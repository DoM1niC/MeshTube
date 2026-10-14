import { apiFetch } from '#lib/api.ts';
import type { PageLoad } from './$types';

export interface StorageBucket {
  key: string;
  count: number;
  bytes: number;
}

export interface StorageStats {
  totals: {
    totalBytes: number;
    originalBytes: number;
    videoCount: number;
    sizedCount: number;
  };
  byStatus: StorageBucket[];
  byType: { key: 'video' | 'short'; count: number; bytes: number }[];
  byVisibility: StorageBucket[];
  topChannels: {
    id: string;
    name: string;
    handle: string;
    avatarUrl: string | null;
    count: number;
    bytes: number;
  }[];
  topUsers: {
    id: string;
    displayName: string;
    email: string;
    avatarUrl: string | null;
    quotaBytes: number;
    bytes: number;
  }[];
  disk: { total: number; available: number; used: number } | null;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/storage', undefined, fetch);
  return { storage: (res.ok ? await res.json() : null) as StorageStats | null };
};
