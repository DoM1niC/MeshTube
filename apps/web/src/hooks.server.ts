import type { Handle } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { localeFromAcceptLanguage, localeFromCookie, setLocale } from '$lib/i18n/index.svelte';

const API_URL = env.API_URL ?? 'http://localhost:3000';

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
    pathname.startsWith('/nodeinfo/')
  ) {
    const target = new URL(pathname + search, API_URL);
    const headers = new Headers(event.request.headers);
    headers.delete('host');
    headers.delete('connection');
    headers.delete('content-length');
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
  setLocale(locale);
  const response = await resolve(event, {
    transformPageChunk: ({ html }) => html.replace('%lang%', locale),
  });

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
