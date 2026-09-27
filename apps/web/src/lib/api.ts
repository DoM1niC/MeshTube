// Zentraler API-/URL-Layer.
//
// Im normalen Web-Betrieb (SSR/Browser) ist dieser Layer ein reiner Durchreicher:
// apiFetch === fetch, resolveUrl === Identität. Im App-Modus (Capacitor-WebView,
// SPA-Build mit VITE_APP_BUILD=1) werden relative API-/Medien-Pfade gegen die zur
// Laufzeit gewählte Instanz-URL aufgelöst und Requests mit einem Bearer-Token
// authentifiziert (Cookies funktionieren im WebView-Origin nicht zuverlässig).

import { invalidateAll } from '$app/navigation';
import { consumePendingAuthToken, nativeSetAuth } from './native';
import { getLocale } from '$lib/i18n/index.svelte';

const INSTANCE_URL_KEY = 'mt_instance_url';
const SESSION_TOKEN_KEY = 'mt_session_token';
const PUSH_ENDPOINT_KEY = 'mt_push_endpoint';
const PUSH_KIND_KEY = 'mt_push_kind';

/** Capacitor-Global, ohne @capacitor-Import (die native Schicht injiziert es). */
interface CapacitorGlobal {
  Capacitor?: { isNativePlatform?: () => boolean };
}

/** true im App-Build (VITE_APP_BUILD=1) oder in einer nativen Capacitor-Laufzeit. */
export function isApp(): boolean {
  if (import.meta.env.VITE_APP_BUILD === '1') return true;
  if (typeof window === 'undefined') return false;
  return (globalThis as CapacitorGlobal).Capacitor?.isNativePlatform?.() === true;
}

function normalizeInstanceUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

// ── Instanz-URL (localStorage, nur App-Modus relevant) ──────────────────────

export function getInstanceUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(INSTANCE_URL_KEY);
    if (!raw) return null;
    const normalized = normalizeInstanceUrl(raw);
    return normalized === '' ? null : normalized;
  } catch {
    return null;
  }
}

export function setInstanceUrl(url: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(INSTANCE_URL_KEY, normalizeInstanceUrl(url));
  } catch {
    /* localStorage nicht verfügbar */
  }
}

export function clearInstanceUrl(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(INSTANCE_URL_KEY);
  } catch {
    /* localStorage nicht verfügbar */
  }
}

// ── Session-Token (Bearer, localStorage) ────────────────────────────────────

export function getSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setSessionToken(token: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SESSION_TOKEN_KEY, token);
  } catch {
    /* localStorage nicht verfügbar */
  }
  // In die native Schicht spiegeln — die Aktions-Buttons der Push-Notification
  // (Gelesen/Liken) machen API-Calls ohne laufende WebView.
  if (isApp()) nativeSetAuth(token, getInstanceUrl());
}

export function clearSessionToken(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    /* localStorage nicht verfügbar */
  }
  if (isApp()) nativeSetAuth(null, null);
}

// ── URL-Auflösung ───────────────────────────────────────────────────────────

/**
 * Löst relative Server-Pfade ('/media/…', '/api/…') im App-Modus gegen die
 * gespeicherte Instanz-URL auf. Absolute URLs (http…, data:…) und null bleiben
 * unverändert; im Web-Modus ist die Funktion ein No-op.
 */
export function resolveUrl(path: string): string;
export function resolveUrl(path: string | null): string | null;
export function resolveUrl(path: string | null): string | null {
  if (path === null) return null;
  if (!isApp()) return path;
  if (!path.startsWith('/') || path.startsWith('//')) return path;
  const instance = getInstanceUrl();
  return instance ? instance + path : path;
}

/**
 * Absolute, TEILBARE Seiten-URL. In der App zeigt `location.origin` auf
 * `http://localhost` (WebView) — zum Teilen muss die externe Instanz-URL her;
 * im Web `location.origin`.
 */
export function pageUrl(path: string): string {
  if (isApp()) {
    const instance = getInstanceUrl();
    if (instance) return instance + path;
  }
  return typeof location !== 'undefined' ? location.origin + path : path;
}

// Separate Medien-Domain aus der Instanz-Config (im Layout gesetzt); leer =
// same-origin. Wird NUR als Allowlist-Präfix für den App-Bearer gebraucht —
// Medien-URLs kommen bereits fertig (inkl. Token) vom Server.
let mediaBase = '';
export function setMediaBase(url: string | null | undefined): void {
  mediaBase = (url ?? '').replace(/\/$/, '');
}

/**
 * hls.js-Konfiguration für die Auth der Medien-Anfragen.
 *
 * Im Web trägt das Session-Cookie die Anmeldung automatisch mit (same-origin).
 * In der App gibt es kein Cookie, sondern einen Bearer-Token — und hls.js holt
 * Playlists UND Segmente selbst, ohne apiFetch. Ohne diesen xhrSetup blockt der
 * /media-Zugriffsschutz dort alle eingeschränkten Inhalte (privat, nur
 * registrierte, Nutzer-Kreis).
 *
 * WICHTIG: Der Token geht ausschließlich an die eigene Instanz — föderierte
 * Fremd-Hosts dürfen ihn niemals sehen.
 *
 * Der Vergleich läuft über den ORIGIN, nicht über ein String-Präfix. Ein
 * Präfixvergleich hätte bei instance = 'https://tube.example.org' auch
 * 'https://tube.example.org.evil.com/…' und 'https://tube.example.org@evil.com/…'
 * akzeptiert — und hlsUrl föderierter Videos ist fremdkontrolliert, das wäre
 * eine Sessionübernahme im App-Build gewesen.
 */
export function hlsAuthConfig(): {
  xhrSetup?: (xhr: XMLHttpRequest, url: string) => void;
} {
  if (!isApp()) return {};
  const token = getSessionToken();
  const instance = getInstanceUrl();
  if (!token || !instance) return {};
  // Der eigentliche Zugriff läuft über den Token IN der Playlist-URL (serverseitig
  // eingesetzt). Der Bearer bleibt für den Fall ohne Medien-Domain (same-origin
  // gegen die Instanz). Niemals an föderierte Fremd-Hosts senden.
  const allowedOrigins = new Set(
    [instance, mediaBase]
      .filter((u): u is string => Boolean(u))
      .map((u) => {
        try {
          return new URL(u).origin;
        } catch {
          return null;
        }
      })
      .filter((o): o is string => o !== null),
  );
  if (allowedOrigins.size === 0) return {};
  return {
    xhrSetup: (xhr, url) => {
      let origin: string;
      try {
        origin = new URL(url, typeof location !== 'undefined' ? location.href : undefined).origin;
      } catch {
        return;
      }
      if (allowedOrigins.has(origin)) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }
    },
  };
}

/**
 * Download-URL eines Videos. Bewusst IMMER über den API-Origin, nie über
 * MEDIA_BASE_URL: /api/v1/… ist eine API-Route, keine Mediendatei — auf einer
 * reinen CDN-/Bucket-Domain liefe sie ins Leere (404). Die Route erzwingt
 * außerdem die Download-Schalter, die ein CDN nicht kennt.
 */
export function downloadUrl(videoId: string): string {
  return resolveUrl(`/api/v1/videos/${videoId}/download`);
}

/**
 * Baut die WebSocket-URL zu einem Server-Pfad (z. B. Livechat). Im Web relativ
 * zum aktuellen Origin (Cookie-Auth, Vite-/Reverse-Proxy mit ws:true). In der App
 * absolut gegen die Instanz-URL + Bearer-Token als Query (WebViews können keinen
 * Authorization-Header am WS-Handshake setzen).
 */
export function wsUrl(path: string): string {
  // Sprache für Fehlermeldungen des Servers — am Handshake lassen sich keine
  // Header setzen, und in der App kommt kein Cookie mit
  const withLang = `${path}${path.includes('?') ? '&' : '?'}lang=${getLocale()}`;
  if (!isApp()) {
    if (typeof location === 'undefined') return withLang;
    return location.origin.replace(/^http/, 'ws') + withLang;
  }
  const instance = getInstanceUrl() ?? '';
  const base = instance.replace(/^http/, 'ws');
  const token = getSessionToken();
  return base + withLang + (token ? `&token=${encodeURIComponent(token)}` : '');
}

// ── fetch-Wrapper ───────────────────────────────────────────────────────────

/**
 * Im Web-Modus exakt `fetchFn(path, init)` (Cookie-Auth, relative Pfade über
 * SSR-/Vite-Proxy). Im App-Modus: absolute URL + Authorization-Bearer-Header.
 * In Load-Funktionen das load-eigene `fetch` als drittes Argument übergeben.
 */
export function apiFetch(
  path: string,
  init?: RequestInit,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  if (!isApp()) return fetchFn(path, init);

  const headers = new Headers(init?.headers);
  const token = getSessionToken();
  if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  // Meldungen des Servers in der App-Sprache (die kann von der Gerätesprache
  // abweichen, ein Cookie kommt cross-origin nicht mit)
  if (!headers.has('Accept-Language')) headers.set('Accept-Language', getLocale());
  return fetchFn(resolveUrl(path), { ...init, headers });
}

// ── Native Bridge (CustomEvents der Capacitor-Schicht) ──────────────────────

async function registerPushEndpoint(
  endpoint: string,
  kind: 'unifiedpush' | 'fcm' = 'unifiedpush',
): Promise<void> {
  // Nur mit angemeldetem Nutzer registrieren — sonst beim nächsten Login erneut.
  if (!getSessionToken()) return;
  try {
    await apiFetch('/api/v1/push/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, endpoint }),
    });
  } catch {
    /* Instanz gerade nicht erreichbar — nächstes Event versucht es erneut */
  }
}

/**
 * Registriert einen bereits von der nativen Schicht gemeldeten Push-Endpoint —
 * nach jedem erfolgreichen Login aufrufen (No-op im Web bzw. ohne Endpoint).
 */
export function registerStoredPushEndpoint(): void {
  if (!isApp()) return;
  try {
    const endpoint = localStorage.getItem(PUSH_ENDPOINT_KEY);
    const kind = localStorage.getItem(PUSH_KIND_KEY) === 'fcm' ? 'fcm' : 'unifiedpush';
    if (endpoint) void registerPushEndpoint(endpoint, kind);
  } catch {
    /* localStorage nicht verfügbar */
  }
}

let bridgeInitialized = false;

/**
 * Einmalige Initialisierung der Listener für die native Schicht (wird im
 * Root-Layout aufgerufen, wenn isApp()):
 * - 'meshtube:auth-token'   → Session-Token übernehmen (OIDC-App-Flow) + invalidateAll
 * - 'meshtube:push-endpoint' → UnifiedPush-Endpoint merken und registrieren
 */
export function initAppBridge(): void {
  if (bridgeInitialized || typeof window === 'undefined' || !isApp()) return;
  bridgeInitialized = true;

  const applyAuthToken = (token: string) => {
    setSessionToken(token);
    void invalidateAll();
    // Ein evtl. schon gemeldeter Push-Endpoint kann jetzt registriert werden.
    registerStoredPushEndpoint();
  };

  window.addEventListener('meshtube:auth-token', (event) => {
    const token = (event as CustomEvent<{ token?: string }>).detail?.token;
    if (token) applyAuthToken(token);
  });

  // Kaltstart aus dem OIDC-Deep-Link: Wurde die App vom OS beendet, während der
  // System-Browser den Login machte, feuerte das 'meshtube:auth-token'-Event, bevor
  // der Listener oben stand → Token ginge verloren. Nativ gepuffert, hier nachholen.
  void consumePendingAuthToken().then((token) => {
    if (token) applyAuthToken(token);
  });

  // Bestehende Session (Token schon im localStorage) in die native Schicht
  // spiegeln — für die Aktions-Buttons der Push-Notification.
  const existingToken = getSessionToken();
  if (existingToken) nativeSetAuth(existingToken, getInstanceUrl());

  window.addEventListener('meshtube:push-endpoint', (event) => {
    const detail = (event as CustomEvent<{ endpoint?: string; kind?: string }>).detail;
    const endpoint = detail?.endpoint;
    if (!endpoint) return;
    const kind = detail?.kind === 'fcm' ? 'fcm' : 'unifiedpush';
    try {
      localStorage.setItem(PUSH_ENDPOINT_KEY, endpoint);
      localStorage.setItem(PUSH_KIND_KEY, kind);
    } catch {
      /* localStorage nicht verfügbar */
    }
    void registerPushEndpoint(endpoint, kind);
  });

  // Picture-in-Picture: im PiP-Fenster nur das Video zeigen — Topbar, Navigation
  // und übriges Chrome ausblenden (CSS-Regel html.pip-active in app.css).
  window.addEventListener('meshtube:pip', (event) => {
    const active = (event as CustomEvent<{ active?: boolean }>).detail?.active === true;
    document.documentElement.classList.toggle('pip-active', active);
  });
}
