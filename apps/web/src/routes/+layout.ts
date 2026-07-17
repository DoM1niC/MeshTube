import type { InstanceConfig, PublicUser } from '@meshtube/shared';
import type { LayoutLoad } from './$types';

export const load: LayoutLoad = async ({ fetch }) => {
  let user: PublicUser | null = null;
  let config: InstanceConfig | null = null;

  try {
    const [meRes, configRes] = await Promise.all([
      fetch('/api/v1/auth/me'),
      fetch('/api/v1/instance/config'),
    ]);
    if (meRes.ok) user = (await meRes.json()) as PublicUser;
    if (configRes.ok) config = (await configRes.json()) as InstanceConfig;
  } catch {
    // API nicht erreichbar → Layout rendert trotzdem
  }

  return { user, config };
};
