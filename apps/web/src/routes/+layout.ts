import type { InstanceConfig, PublicUser } from '@meshtube/shared';
import { apiFetch, getInstanceUrl, isApp, setMediaBase } from '$lib/api';
import type { LayoutLoad } from './$types';

// Im App-Build (SPA für die Capacitor-App) komplett client-seitig rendern;
// im Node-/Web-Build bleibt SSR unverändert aktiv.
export const ssr = import.meta.env.VITE_APP_BUILD !== '1';
export const prerender = false;

export const load: LayoutLoad = async ({ fetch }) => {
  let user: PublicUser | null = null;
  let config: InstanceConfig | null = null;

  // App ohne gewählte Instanz: keine API-Requests — das Onboarding übernimmt.
  if (isApp() && !getInstanceUrl()) return { user, config };

  try {
    const [meRes, configRes] = await Promise.all([
      apiFetch('/api/v1/auth/me', undefined, fetch),
      apiFetch('/api/v1/instance/config', undefined, fetch),
    ]);
    if (meRes.ok) user = (await meRes.json()) as PublicUser;
    if (configRes.ok) {
      config = (await configRes.json()) as InstanceConfig;
      setMediaBase(config.mediaBaseUrl);
    }
  } catch {
    // API nicht erreichbar → Layout rendert trotzdem
  }

  return { user, config };
};
