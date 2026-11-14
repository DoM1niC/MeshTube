import { loginPath } from '#lib/loginLink.ts';
import { apiFetch } from '#lib/api.ts';
import { redirect } from '@sveltejs/kit';
import type { PublicChannel } from '@meshtube/shared';
import type { PageLoad } from './$types';

export type MyChannel = PublicChannel & { isOwner?: boolean; synced?: boolean };

export const load: PageLoad = async ({ fetch, url }) => {
  const res = await apiFetch('/api/v1/channels/mine', undefined, fetch);
  if (res.status === 401) redirect(302, loginPath(url));
  return { channels: (res.ok ? await res.json() : []) as MyChannel[] };
};
