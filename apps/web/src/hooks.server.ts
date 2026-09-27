import type { Handle } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  loadLocale,
  localeFromAcceptLanguage,
  localeFromCookie,
  setRequestLocaleSource,
  type Locale,
} from '$lib/i18n/index.svelte';

const API_URL = env.API_URL ?? 'http://localhost:3000';

// Sprache der LAUFENDEN Anfrage: Alle gleichzeitigen SSR-Anfragen teilen sich
// das i18n-Modul — ein gemeinsamer Zustand ließe eine deutsche Seite mit den
// Texten einer parallel gerenderten englischen erscheinen ($lib/i18n).
const requestLocale = new AsyncLocalStorage<Locale>();
setRequestLocaleSource(() => requestLocale.getStore());

// Akzentfarbe der Instanz: kommt in den style des <html>-Elements (= :root),
// damit die Seite schon im SSR-HTML in der richtigen Farbe erscheint — ein
// $effect nach der Hydration käme zu spät und ließe die Buttons kurz
// standardrot aufblitzen. Kurzer Cache, sonst kostet jede Seite eine
// zusätzliche API-Anfrage; nach dem Speichern greift die neue Farbe also
// spätestens nach ACCENT_TTL_MS (der Admin sieht sie sofort, weil
// invalidateAll() die Client-Konfiguration neu lädt).
const ACCENT_TTL_MS = 30_000;
let accentCache: { color: string; at: number } | null = null;

async function accentColor(): Promise<string> {
  const now = Date.now();
  if (accentCache && now - accentCache.at < ACCENT_TTL_MS) return accentCache.color;
  let color = '';
  try {
    const res = await fetch(new URL('/api/v1/instance/config', API_URL), {
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      const config = (await res.json()) as { accentColor?: string };
      // Streng validieren — der Wert landet roh im style-Attribut
      if (config.accentColor && /^#[0-9a-fA-F]{6}$/.test(config.accentColor)) {
        color = config.accentColor;
      }
    }
  } catch {
    // API nicht erreichbar → Default-Farbe aus app.css
  }
  accentCache = { color, at: now };
  return color;
}

// Proxy für /api und /media an den Fastify-Server. Deckt SSR-Fetches ab und
// macht den adapter-node-Build self-contained; im Dev greift zusätzlich der
// Vite-Proxy für Browser-Requests.
export const handle: Handle = async ({ event, resolve }) => {
  const { pathname, search } = event.url;
  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/media/') ||
    pathname.startsWith('/ap/') ||
    pathname.startsWith('/.well-known/') ||
    pathname.startsWith('/nodeinfo/') ||
    // Suchmaschinen: robots.txt + Sitemaps erzeugt der API-Server (routes/seo.ts)
    pathname === '/robots.txt' ||
    pathname === '/sitemap.xml' ||
    pathname.startsWith('/sitemaps/')
  ) {
    const target = new URL(pathname + search, API_URL);
    const headers = new Headers(event.request.headers);
    headers.delete('host');
    headers.delete('connection');
    headers.delete('content-length');
    // Interne SSR-Anfragen (fetch im Loader) tragen kein Accept-Language —
    // Meldungen der API sollen trotzdem in der Sprache der Seite kommen
    const pageLocale = requestLocale.getStore();
    if (pageLocale && !headers.has('accept-language')) headers.set('accept-language', pageLocale);
    return fetch(target, {
      method: event.request.method,
      headers,
      body:
        event.request.method === 'GET' || event.request.method === 'HEAD'
          ? undefined
          : await event.request.arrayBuffer(),
      redirect: 'manual',
    });
  }

  // Sprache: manuell gewählte (Cookie) hat Vorrang, sonst Browser-Sprache
  // (Accept-Language) mit Fallback Englisch. Fürs SSR-Rendering der Texte +
  // <html lang>; der Client bestätigt die Wahl nach der Hydration.
  const locale =
    localeFromCookie(event.cookies.get('mt_locale')) ??
    localeFromAcceptLanguage(event.request.headers.get('accept-language'));
  // Beide Wörterbuch-Teile: Verwaltungsseiten rendern ihre Texte schon im SSR
  const [accent] = await Promise.all([
    accentColor(),
    loadLocale(locale),
    loadLocale(locale, 'manage'),
  ]);
  const response = await requestLocale.run(locale, () =>
    resolve(event, {
      transformPageChunk: ({ html }) =>
        html.replace('%lang%', locale).replace('%accent%', accent ? `--mt-accent:${accent}` : ''),
    }),
  );

  // Der Embed-Player MUSS von Dritt-Seiten in ein <iframe> gesetzt werden können
  // (oEmbed / og:video / twitter:player). SvelteKits CSP setzt aber global
  // frame-ancestors 'self'; hier für /embed auf * lockern + X-Frame-Options
  // entfernen (Caddy exkludiert /embed zusätzlich am Edge).
  if (pathname.startsWith('/embed/')) {
    response.headers.delete('x-frame-options');
    const csp = response.headers.get('content-security-policy');
    if (csp) {
      response.headers.set(
        'content-security-policy',
        csp.replace(/frame-ancestors[^;]*(;|$)/i, 'frame-ancestors *$1'),
      );
    }
  }
  return response;
};
