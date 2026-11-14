import type { Handle } from '@sveltejs/kit/hooks';
import { API_URL } from '$app/env/private';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  loadLocale,
  localeFromAcceptLanguage,
  localeFromCookie,
  setRequestLocaleSource,
  type Locale,
} from '#lib/i18n/index.svelte.ts';

// Sprache der LAUFENDEN Anfrage: Alle gleichzeitigen SSR-Anfragen teilen sich
// das i18n-Modul — ein gemeinsamer Zustand ließe eine deutsche Seite mit den
// Texten einer parallel gerenderten englischen erscheinen (#lib/i18n).
const requestLocale = new AsyncLocalStorage<Locale>();
setRequestLocaleSource(() => requestLocale.getStore());

// Adresse des Besuchers der LAUFENDEN Seite. Die Anfragen der Loader an die API
// entstehen im Web-Server und tragen kein X-Forwarded-For — die API sähe für
// alle Besucher dieselbe Adresse (die des Web-Servers), und begrenzte Routen
// (föderierte Kanalseite: 30/min) teilten sich EIN Kontingent.
const requestClient = new AsyncLocalStorage<string>();

function clientAddressOf(event: Parameters<Handle>[0]['event']): string | undefined {
  const forwarded = event.request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded;
  try {
    return event.getClientAddress();
  } catch {
    return undefined; // Adapter ohne Adresse (Prerender, Tests)
  }
}

// Akzentfarbe der Instanz: kommt in den style des <html>-Elements (= :root),
// damit die Seite schon im SSR-HTML in der richtigen Farbe erscheint — ein
// $effect nach der Hydration käme zu spät und ließe die Buttons kurz
// standardrot aufblitzen. Kurzer Cache, sonst kostet jede Seite eine
// zusätzliche API-Anfrage; nach dem Speichern greift die neue Farbe also
// spätestens nach ACCENT_TTL_MS (der Admin sieht sie sofort, weil
// refreshAll() die Client-Konfiguration neu lädt).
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
    // Body als Stream durchreichen statt ihn ganz in den Speicher zu lesen —
    // ohne Pfad-Weiche am Reverse-Proxy läuft auch ein tus-Upload hier durch
    // (gemessen: 300 MB kosteten 300 MB RAM, als Stream ~80). Content-Length
    // bleibt dabei stehen, sonst ginge der Body „chunked" weiter.
    const method = event.request.method;
    const body = method === 'GET' || method === 'HEAD' ? null : event.request.body;
    if (!body) headers.delete('content-length');
    if (!headers.has('x-forwarded-for')) {
      const client = requestClient.getStore() ?? clientAddressOf(event);
      if (client) headers.set('x-forwarded-for', client);
    }
    // Interne SSR-Anfragen (fetch im Loader) tragen kein Accept-Language —
    // Meldungen der API sollen trotzdem in der Sprache der Seite kommen
    const pageLocale = requestLocale.getStore();
    if (pageLocale && !headers.has('accept-language')) headers.set('accept-language', pageLocale);
    try {
      return await fetch(target, {
        method,
        headers,
        ...(body ? { body, duplex: 'half' } : {}),
        redirect: 'manual',
      } as RequestInit);
    } catch (err) {
      // Bricht der eingehende Body ab (Größenlimit des Adapters → 413), steckt
      // der eigentliche Fehler in `cause` — ihn weiterreichen wie bisher
      const cause = (err as { cause?: unknown }).cause;
      if (cause && typeof (cause as { status?: unknown }).status === 'number') throw cause;
      throw err;
    }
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
  const render = () =>
    requestLocale.run(locale, () =>
      resolve(event, {
        transformPageChunk: ({ html }) =>
          html.replace('%lang%', locale).replace('%accent%', accent ? `--mt-accent:${accent}` : ''),
      }),
    );
  const client = clientAddressOf(event);
  const response = await (client ? requestClient.run(client, render) : render());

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
