import type { InstanceConfig, PublicUser } from '@meshtube/shared';
import { browser } from '$app/env';
import { apiFetch } from '#lib/api.ts';
import {
  loadLocale,
  resolveLocale,
  setLocale,
  storedLocale,
  type Locale,
} from '#lib/i18n/index.svelte.ts';
import type { LayoutLoad } from './$types';

// Sprache im Client: manuelle Wahl (localStorage/Cookie) hat Vorrang. Sonst der
// vom Server pro Anfrage gestempelte <html lang> — so hydratisiert der Client in
// derselben Sprache, in der das SSR-HTML gerendert wurde.
function clientLocale(): Locale {
  const domLang = document.documentElement.lang;
  const auto = resolveLocale(domLang && !domLang.includes('%') ? domLang : navigator.language);
  return storedLocale() ?? auto;
}

export const prerender = false;

export const load: LayoutLoad = async ({ fetch }) => {
  let user: PublicUser | null = null;
  let config: InstanceConfig | null = null;

  // Das Wörterbuch der Sprache muss VOR dem ersten Rendern da sein — es kommt
  // nachgeladen (#lib/i18n). Auf dem Server erledigt das hooks.server.ts.
  const locale = browser ? clientLocale() : null;
  const dictionary = locale ? loadLocale(locale).then(() => setLocale(locale)) : null;

  try {
    const [meRes, configRes] = await Promise.all([
      apiFetch('/api/v1/auth/me', undefined, fetch),
      apiFetch('/api/v1/instance/config', undefined, fetch),
      dictionary,
    ]);
    if (meRes.ok) user = (await meRes.json()) as PublicUser;
    if (configRes.ok) config = (await configRes.json()) as InstanceConfig;
  } catch {
    // API nicht erreichbar → Layout rendert trotzdem
  }

  return { user, config };
};
