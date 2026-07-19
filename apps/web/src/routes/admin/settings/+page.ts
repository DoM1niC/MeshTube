import { apiFetch } from '$lib/api';
import type { InstanceSettings } from '@meshtube/shared';
import type { PageLoad } from './$types';

export type AdminSettings = Omit<
  InstanceSettings,
  'oidcClientSecret' | 'mediamtxAuthSecret' | 'fcmServiceAccountJson'
> & {
  oidcClientSecretSet: boolean;
  mediamtxAuthSecretSet: boolean;
  fcmServiceAccountJsonSet: boolean;
};

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/settings', undefined, fetch);
  return { settings: (res.ok ? await res.json() : null) as AdminSettings | null };
};
