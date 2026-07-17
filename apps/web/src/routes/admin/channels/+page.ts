import type { PageLoad } from './$types';

export interface AdminChannel {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  isDefault: boolean;
  owner: { email: string; displayName: string };
  videoCount: number;
  createdAt: number;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await fetch('/api/v1/admin/channels');
  return { channels: (res.ok ? await res.json() : []) as AdminChannel[] };
};
