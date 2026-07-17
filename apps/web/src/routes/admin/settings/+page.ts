import type { InstanceSettings } from '@meshtube/shared';
import type { PageLoad } from './$types';

export type AdminSettings = Omit<InstanceSettings, 'oidcClientSecret'> & {
  oidcClientSecretSet: boolean;
};

export const load: PageLoad = async ({ fetch }) => {
  const res = await fetch('/api/v1/admin/settings');
  return { settings: (res.ok ? await res.json() : null) as AdminSettings | null };
};
