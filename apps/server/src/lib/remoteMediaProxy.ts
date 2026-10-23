// Reverse-Proxy für die HLS-Dateien FÖDERIERTER Videos.
//
// Warum es das gibt: Die Wiedergabe läuft normalerweise direkt gegen die
// Quell-Instanz — kein Traffic bei uns, kein Umweg. Das setzt aber voraus, dass
// deren Server brauchbare CORS-Header schickt, denn hls.js holt Playlists und
// Segmente per XHR. Manche Instanzen tun das nicht: peertube.heise.de etwa
// setzt `Access-Control-Allow-Origin` ZWEIMAL (nginx + Objektspeicher), der
// Browser sieht `*, *` und verwirft die Antwort. Same-origin fällt das dort nie
// auf — nur fremde Player wie unserer scheitern.
//
// Der Proxy holt die Dateien serverseitig (kein CORS) und liefert sie unter
// eigenem Origin aus. Er löst nebenbei zwei weitere Fälle: `http://`-Instanzen,
// die unsere CSP unter https blockiert, und Hotlink-Schutz per Referer.
//
// SICHERHEIT — der Proxy ruft Adressen ab, die eine FREMDE Instanz bestimmt
// (die Playlist-Inhalte sind fremdkontrolliert). Zwei Riegel:
//   1. Signierte URLs: Abgerufen wird ausschließlich, was dieser Server selbst
//      signiert hat. Kein offener Proxy — auch nicht für angemeldete Nutzer.
//   2. SSRF-Guard: Ziel muss auf eine öffentliche IP zeigen, bei JEDEM Redirect
//      erneut geprüft. Ohne das wäre `http://169.254.169.254/…` in einer
//      Playlist eine Cloud-Metadaten-Abfrage mit unseren Rechten.
// Weitergereicht wird nur `Range`; niemals Cookies, Bearer-Token oder Referer.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIPv4, type LookupFunction } from 'node:net';
import { env, isTest } from '../env.js';

const KEY = createHmac('sha256', env.APP_SECRET).update('meshtube:remote-media:v1').digest();

const VERSION = '1';

/** Basispfad der Proxy-Route (API-Pfad, bewusst NICHT über MEDIA_BASE_URL). */
export const REMOTE_MEDIA_PATH = '/api/v1/remote-media/hls';

// Gültigkeit 12–18 h auf 6-h-Raster — dieselbe Überlegung wie beim Medien-Token:
// nur gerasterte Ablaufzeiten ergeben stabile, browser-cachebare URLs. Ein
// laufender Film darf nicht mittendrin ablaufen, deshalb großzügiger als dort.
const WINDOW_SECONDS = 6 * 3600;

/**
 * Ebenen einer HLS-Auslieferung: master.m3u8 → variant.m3u8 → Segment.
 * Der Zähler steckt in der Signatur und begrenzt, wie tief Playlists einander
 * referenzieren dürfen — eine Playlist, die sich selbst listet, liefe sonst
 * endlos im Kreis.
 */
export const MAX_PLAYLIST_DEPTH = 3;

function macMessage(url: string, exp: number, depth: number, rootHost: string): string {
  return ['mt-rmp-v1', url, String(exp), String(depth), rootHost].join('\n');
}

/** Host einer URL in Kleinschreibung (inkl. Port), oder '' wenn unbrauchbar. */
export function hostOfUrl(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Darf eine Playlist von `rootHost` auf `targetHost` verweisen?
 *
 * Ohne diese Fessel wäre die Instanz ein Traffic-Verstärker: Eine fremde
 * Instanz schreibt `https://irgendein-opfer.example/4gb.iso` in ihre Playlist,
 * wir signieren die URL beim Umschreiben, und ab da lädt unser Server für jeden,
 * der die Adresse weiterreicht. Erlaubt sind deshalb nur der Ursprungs-Host
 * selbst, Hosts in direkter Subdomain-Beziehung und Hosts, die diese Instanz
 * ohnehin schon als Medienquelle kennt (der Objektspeicher einer anderen
 * abonnierten Instanz).
 */
export function isRelatedHost(targetHost: string, rootHost: string): boolean {
  if (!targetHost || !rootHost) return false;
  if (targetHost === rootHost) return true;
  const bare = (h: string): string => h.split(':')[0]!;
  const t = bare(targetHost);
  const r = bare(rootHost);
  return t === r || t.endsWith(`.${r}`) || r.endsWith(`.${t}`);
}

function sign(message: string): string {
  return createHmac('sha256', KEY).update(message).digest('base64url').slice(0, 22);
}

export function currentProxyExp(now = Date.now()): number {
  return (Math.floor(now / 1000 / WINDOW_SECONDS) + 3) * WINDOW_SECONDS;
}

/**
 * Signierte, relative Proxy-URL für eine fremde Medien-URL.
 * Relativ wie /media/… und /api/v1/videos/:id/download: Der Browser bleibt
 * auf dem eigenen Origin, die native App löst sie gegen ihre Instanz-URL auf.
 */
export function proxyMediaUrl(
  targetUrl: string,
  depth = 0,
  rootHost = hostOfUrl(targetUrl),
  now = Date.now(),
): string {
  const exp = currentProxyExp(now);
  const u = Buffer.from(targetUrl, 'utf8').toString('base64url');
  const r = Buffer.from(rootHost, 'utf8').toString('base64url');
  const s = sign(macMessage(targetUrl, exp, depth, rootHost));
  return `${REMOTE_MEDIA_PATH}?v=${VERSION}&u=${u}&e=${exp.toString(36)}&d=${depth}&r=${r}&s=${s}`;
}

export interface VerifiedProxyTarget {
  url: string;
  depth: number;
  exp: number;
  /** Host, von dem die Kette ausging — begrenzt, wohin sie führen darf. */
  rootHost: string;
}

/** Prüft Version, Ablauf und Signatur einer Proxy-URL. */
export function verifyProxyTarget(
  query: { v?: string; u?: string; e?: string; d?: string; r?: string; s?: string },
  now = Date.now(),
): VerifiedProxyTarget | null {
  const { v, u, e, d, r, s } = query;
  if (v !== VERSION || !u || !e || !d || !r || !s) return null;

  const exp = Number.parseInt(e, 36);
  if (!Number.isFinite(exp) || exp * 1000 <= now) return null;

  const depth = Number.parseInt(d, 10);
  if (!Number.isInteger(depth) || depth < 0 || depth > MAX_PLAYLIST_DEPTH) return null;

  let url: string;
  let rootHost: string;
  try {
    url = Buffer.from(u, 'base64url').toString('utf8');
    rootHost = Buffer.from(r, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!url || !rootHost) return null;

  const expected = sign(macMessage(url, exp, depth, rootHost));
  const a = Buffer.from(s);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  return { url, depth, exp, rootHost };
}

// ── SSRF-Guard ──────────────────────────────────────────────────────────────

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  const [a, b, c] = parts as [number, number, number, number];
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return true;
  if (a === 192 && b === 88 && c === 99) return true; // 6to4-Relais-Anycast
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local + Cloud-Metadaten
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0) return true; // 192.0.0/24 + TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
  if (a === 198 && b === 51) return true; // TEST-NET-2
  if (a === 203 && b === 0) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast + reserviert + Broadcast
  return false;
}

/**
 * IPv6 in seine 16 Bytes zerlegen (inkl. `::`-Kurzform und eingebetteter
 * IPv4-Notation). NICHT über Textmuster gehen — genau daran ist die erste
 * Fassung gescheitert: Der URL-Parser normalisiert `[::ffff:127.0.0.1]` zu
 * `[::ffff:7f00:1]`, sodass eine Regex auf die punktierte Schreibweise ins
 * Leere lief und Loopback als „öffentlich" durchging.
 */
function ipv6Bytes(raw: string): Uint8Array | null {
  const ip = raw.toLowerCase().split('%')[0]!;
  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const expand = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    for (const group of part.split(':')) {
      if (group.includes('.')) {
        // eingebettete IPv4 (::ffff:1.2.3.4, 64:ff9b::1.2.3.4)
        const quad = group.split('.').map(Number);
        if (quad.length !== 4 || quad.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null;
        }
        out.push(...quad);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      const value = Number.parseInt(group, 16);
      out.push(value >> 8, value & 0xff);
    }
    return out;
  };

  const head = expand(halves[0]!);
  const tail = halves.length === 2 ? expand(halves[1]!) : [];
  if (head === null || tail === null) return null;
  const fill = 16 - head.length - tail.length;
  if (halves.length === 1) return head.length === 16 ? Uint8Array.from(head) : null;
  if (fill < 0) return null;
  return Uint8Array.from([...head, ...new Array<number>(fill).fill(0), ...tail]);
}

function isPrivateIPv6(raw: string): boolean {
  const b = ipv6Bytes(raw);
  if (b === null) return true; // unparsbar ⇒ fail-closed

  const embeddedV4 = (offset: number): string =>
    `${b[offset]}.${b[offset + 1]}.${b[offset + 2]}.${b[offset + 3]}`;

  // ::ffff:a.b.c.d (IPv4-mapped) und ::a.b.c.d (IPv4-compatible, veraltet)
  const zeroPrefix = b.slice(0, 10).every((x) => x === 0);
  if (zeroPrefix && b[10] === 0xff && b[11] === 0xff) return isPrivateIPv4(embeddedV4(12));
  if (zeroPrefix && b[10] === 0 && b[11] === 0) return true; // ::, ::1, ::a.b.c.d
  // 64:ff9b::/96 (NAT64) — die letzten vier Bytes sind eine echte IPv4
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    return isPrivateIPv4(embeddedV4(12));
  }
  // 2002::/16 (6to4) — Bytes 2..5 tragen die IPv4 des Relais
  if (b[0] === 0x20 && b[1] === 0x02) return isPrivateIPv4(embeddedV4(2));

  // Alles außerhalb von Global Unicast (2000::/3) gilt als nicht öffentlich:
  // ULA (fc00::/7), Link-Local (fe80::/10), Multicast (ff00::/8) und jeder
  // reservierte Bereich fallen damit ohne Einzelregel heraus.
  return (b[0]! & 0xe0) !== 0x20;
}

export function isPrivateAddress(ip: string): boolean {
  return isIPv4(ip) ? isPrivateIPv4(ip) : isPrivateIPv6(ip);
}

/**
 * Im Test (Mock-Instanzen auf 127.0.0.1) und im Dev-Betrieb (PeerTube im LAN)
 * sind private Ziele erlaubt — in Produktion niemals.
 */
export function allowPrivateTargets(): boolean {
  return env.NODE_ENV !== 'production';
}

export interface TargetCheck {
  ok: boolean;
  reason?: 'scheme' | 'credentials' | 'private' | 'unresolvable';
  /** Geprüfte Adressen — genau diese werden anschließend verbunden. */
  addresses?: string[];
}

/**
 * Prüft eine Ziel-URL vor dem Abruf: Schema, keine eingebetteten Zugangsdaten,
 * und — der eigentliche Punkt — dass keine der aufgelösten IP-Adressen in einen
 * privaten oder reservierten Bereich zeigt.
 *
 * Die aufgelösten Adressen kommen mit zurück, weil der Abruf GENAU DIESE
 * verbinden muss. Würde er den Namen ein zweites Mal auflösen, wäre die Prüfung
 * wertlos: Ein Angreifer mit eigenem Nameserver (TTL 0) lässt den ersten Abruf
 * eine öffentliche IP sehen und den zweiten 127.0.0.1 — klassisches
 * DNS-Rebinding.
 */
export async function checkTarget(
  raw: string,
  opts: { allowPrivate?: boolean } = {},
): Promise<TargetCheck> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'scheme' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'scheme' };
  if (url.username || url.password) return { ok: false, reason: 'credentials' };

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const isLiteral = isIPv4(host) || host.includes(':');
  if (opts.allowPrivate ?? allowPrivateTargets()) return { ok: true };

  // Literale IP: kein DNS im Spiel, also auch kein Rebinding möglich
  if (isLiteral) {
    return isPrivateAddress(host) ? { ok: false, reason: 'private' } : { ok: true };
  }
  try {
    const resolved = await lookup(host, { all: true });
    if (resolved.length === 0) return { ok: false, reason: 'unresolvable' };
    // ALLE Adressen müssen sauber sein — ein DNS-Eintrag mit einem öffentlichen
    // und einem 127.0.0.1-Record wäre sonst ein Schlupfloch.
    if (resolved.some((a) => isPrivateAddress(a.address))) return { ok: false, reason: 'private' };
    return { ok: true, addresses: resolved.map((a) => a.address) };
  } catch {
    return { ok: false, reason: 'unresolvable' };
  }
}

// ── Abruf ───────────────────────────────────────────────────────────────────

const MAX_REDIRECTS = 3;
const HEADER_TIMEOUT_MS = isTest ? 5_000 : 20_000;

/** Was wir fremden Servern schicken. Kein Referer, keine Cookies, kein Token. */
const USER_AGENT = 'MeshTube/1.0 (+federated media proxy)';

export interface RemoteFetchResult {
  /** Antwort-Body als Node-Stream (Fastify streamt ihn direkt weiter). */
  stream: IncomingMessage;
  status: number;
  headers: IncomingHttpHeaders;
  /** Header-Liste im Rohzustand — nur so sind DOPPELTE Header erkennbar. */
  rawHeaders: string[];
  /** Endgültige URL nach Redirects — Basis für relative URIs in Playlists. */
  finalUrl: string;
}

/**
 * Bindet die Auflösung an die bereits geprüften Adressen. `node:http(s)` reicht
 * `lookup` bis zu `net.connect` durch; Host-Header und TLS-SNI bleiben dabei der
 * ursprüngliche Name, das Zertifikat wird also weiterhin korrekt geprüft.
 */
function pinnedLookup(addresses: string[]): LookupFunction {
  return ((hostname, options, callback) => {
    const entries = addresses.map((address) => ({
      address,
      family: isIPv4(address) ? 4 : 6,
    }));
    const wanted =
      typeof options === 'object' && options && options.family
        ? entries.filter((e) => e.family === options.family)
        : entries;
    if (wanted.length === 0) {
      callback(new Error(`Keine geprüfte Adresse für ${hostname}`), '', 4);
      return;
    }
    if (typeof options === 'object' && options && options.all) {
      (callback as (err: null, addresses: { address: string; family: number }[]) => void)(
        null,
        wanted,
      );
      return;
    }
    callback(null, wanted[0]!.address, wanted[0]!.family);
  }) as LookupFunction;
}

/** Ein einzelner GET, ohne Redirect-Verfolgung. */
function requestOnce(
  url: string,
  headers: Record<string, string>,
  addresses: string[] | undefined,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const send = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(
      url,
      {
        method: 'GET',
        headers,
        ...(addresses ? { lookup: pinnedLookup(addresses) } : {}),
      },
      (res) => {
        // Ab hier darf der Body beliebig lange streamen — ein 4-Sekunden-Segment
        // über eine lahme Leitung ist kein Fehler. Das Zeitlimit galt nur bis zu
        // den Kopfzeilen.
        req.setTimeout(0);
        resolve(res);
      },
    );
    req.setTimeout(HEADER_TIMEOUT_MS, () => req.destroy(new Error('Zeitüberschreitung')));
    req.on('error', reject);
    req.end();
  });
}

/**
 * Holt eine fremde Medien-URL. Redirects werden bewusst SELBST verfolgt, damit
 * jedes Zwischenziel erneut durch den SSRF-Guard läuft (`redirect: 'follow'`
 * würde ungeprüft folgen) — und jeder Hop verbindet nur die dabei geprüfte
 * Adresse.
 */
export async function fetchRemoteMedia(
  targetUrl: string,
  opts: { range?: string; allowPrivate?: boolean; probeOrigin?: string } = {},
): Promise<RemoteFetchResult | { error: 'blocked' | 'failed'; reason?: string }> {
  let current = targetUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await checkTarget(current, opts);
    if (!check.ok) return { error: 'blocked', reason: check.reason };

    let res: IncomingMessage;
    try {
      res = await requestOnce(
        current,
        {
          'user-agent': USER_AGENT,
          accept: '*/*',
          // Unkomprimiert anfordern: Node dekomprimiert sonst automatisch,
          // während `content-length`/`content-range` weiter die KOMPRIMIERTEN
          // Werte melden — der Client bekäme eine Länge, die nicht zum Body passt.
          'accept-encoding': 'identity',
          ...(opts.range ? { range: opts.range } : {}),
          // Nur für die CORS-Probe: Wir fragen so, wie der Browser fragen würde,
          // sonst antworten Server mit Origin-abhängiger Konfiguration anders,
          // als der Zuschauer es später erlebt.
          ...(opts.probeOrigin ? { origin: opts.probeOrigin } : {}),
        },
        check.addresses,
      );
    } catch {
      return { error: 'failed' };
    }

    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      const location = res.headers.location;
      res.resume(); // Body verwerfen, sonst bleibt die Verbindung offen
      if (!location) return { error: 'failed' };
      try {
        current = new URL(location, current).toString();
      } catch {
        return { error: 'failed' };
      }
      continue;
    }
    return {
      stream: res,
      status,
      headers: res.headers,
      rawHeaders: res.rawHeaders,
      finalUrl: current,
    };
  }
  return { error: 'failed', reason: 'too-many-redirects' };
}

// ── Playlist-Umschreibung ───────────────────────────────────────────────────

const URI_ATTR = /URI="([^"]*)"/g;

/** Maximale Playlist-Größe (Master + Varianten sind klein; VOD selten > 1 MB). */
export const MAX_PLAYLIST_BYTES = 8 * 1024 * 1024;

/**
 * Schreibt jede URI einer HLS-Playlist auf unseren Proxy um: relative Angaben
 * werden gegen die Playlist-URL absolut gemacht und dann signiert.
 *
 * Anders als `rewriteHlsPlaylist` (eigene Medien) müssen hier ABSOLUTE URIs
 * mitgenommen werden — PeerTube legt Segmente regelmäßig auf einer fremden
 * Objektspeicher-Domain ab, und genau die ist oft die kaputte Seite.
 */
export function rewriteRemotePlaylist(
  body: string,
  playlistUrl: string,
  depth: number,
  rootHost = hostOfUrl(playlistUrl),
  now = Date.now(),
): string {
  const childDepth = Math.min(depth + 1, MAX_PLAYLIST_DEPTH);

  const map = (uri: string): string => {
    const trimmed = uri.trim();
    if (trimmed === '') return uri;
    // data:-URIs (z. B. eingebettete Schlüssel) bleiben, wie sie sind
    if (trimmed.startsWith('data:')) return uri;
    let absolute: string;
    try {
      absolute = new URL(trimmed, playlistUrl).toString();
    } catch {
      return uri;
    }
    if (!absolute.startsWith('http://') && !absolute.startsWith('https://')) return uri;
    return proxyMediaUrl(absolute, childDepth, rootHost, now);
  };

  return body
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed === '') return line;
      if (trimmed.startsWith('#')) {
        if (!trimmed.includes('URI="')) return line;
        return line.replace(URI_ATTR, (_m, uri: string) => `URI="${map(uri)}"`);
      }
      return map(trimmed);
    })
    .join('\n');
}

/** Erkennt Playlists am Content-Type ODER am Dateinamen (Server lügen gern). */
export function looksLikePlaylist(contentType: string | null, url: string): boolean {
  const type = (contentType ?? '').toLowerCase();
  if (type.includes('mpegurl')) return true;
  if (type.includes('application/octet-stream') || type === '') {
    return /\.m3u8(\?|$)/i.test(url);
  }
  return false;
}
