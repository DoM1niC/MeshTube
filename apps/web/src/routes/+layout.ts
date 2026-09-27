import type { InstanceConfig, PublicUser } from '@meshtube/shared';
import { browser } from '$app/environment';
import { apiFetch, getInstanceUrl, isApp, setMediaBase } from '$lib/api';
import {
  loadLocale,
  resolveBrowserLocale,
  resolveLocale,
  setLocale,
  storedLocale,
  type Locale,
} from '$lib/i18n/index.svelte';
import type { LayoutLoad } from './$types';

// Sprache im Client: manuelle Wahl (localStorage/Cookie) hat Vorrang. Sonst im
// Web der vom Server pro Anfrage gestempelte <html lang>; im App-Build ist
// dieses lang aber ein eingebackener Default (immer „en") und zählt nicht —
// dort gilt die Gerätesprache aus navigator.languages.
function clientLocale(): Locale {
  const domLang = document.documentElement.lang;
  const auto = isApp()
    ? resolveBrowserLocale()
    : resolveLocale(domLang && !domLang.includes('%') ? domLang : navigator.language);
  return storedLocale() ?? auto;
}

// Im App-Build (SPA für die Capacitor-App) komplett client-seitig rendern;
// im Node-/Web-Build bleibt SSR unverändert aktiv.
export const ssr = import.meta.env.VITE_APP_BUILD !== '1';
export const prerender = false;

export const load: LayoutLoad = async ({ fetch }) => {
  let user: PublicUser | null = null;
  let config: InstanceConfig | null = null;

  // Das Wörterbuch der Sprache muss VOR dem ersten Rendern da sein — es kommt
  // nachgeladen ($lib/i18n). Auf dem Server erledigt das hooks.server.ts.
  const locale = browser ? clientLocale() : null;
  const dictionary = locale ? loadLocale(locale).then(() => setLocale(locale)) : null;

  // App ohne gewählte Instanz: keine API-Requests — das Onboarding übernimmt.
  if (isApp() && !getInstanceUrl()) {
    await dictionary;
    return { user, config };
  }

  try {
    const [meRes, configRes] = await Promise.all([
      apiFetch('/api/v1/auth/me', undefined, fetch),
      apiFetch('/api/v1/instance/config', undefined, fetch),
      dictionary,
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
