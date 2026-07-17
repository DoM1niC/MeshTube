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

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/users', undefined, fetch);
  return { users: (res.ok ? await res.json() : []) as AdminUser[] };
};
