import { apiFetch } from '$lib/api';
import type { PageLoad } from './$types';

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  role: 'admin' | 'user';
  authProvider: 'local' | 'oidc';
  banned: boolean;
  canLivestream: boolean;
  createdAt: number;
}

export interface AdminUserList {
  items: AdminUser[];
  nextCursor: number | null;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/users', undefined, fetch);
  return {
    users: (res.ok ? await res.json() : { items: [], nextCursor: null }) as AdminUserList,
  };
};
