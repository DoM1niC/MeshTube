import { apiFetch } from '$lib/api';
import { redirect } from '@sveltejs/kit';
import type { CollabInvite } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/collaborations/invites', undefined, fetch);
  if (res.status === 401) redirect(302, '/login');
  return { invites: (res.ok ? ((await res.json()) as CollabInvite[]) : []) };
};
