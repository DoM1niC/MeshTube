// Entscheidet je fremdem HOST, ob föderierte Videos direkt von dort geladen
// werden können — oder durch unseren Proxy müssen.
//
// Der Normalfall bleibt der Direktabruf: kein Traffic bei uns, die Quell-Instanz
// zählt ihre eigene Auslastung, und der Zuschauer bekommt die kürzeste Strecke.
// Der Proxy springt nur ein, wenn der Browser die Dateien nachweislich NICHT
// laden kann. Das erkennt der Server selbst (CORS-Probe), damit niemand etwas
// einstellen muss; der Admin kann pro Host trotzdem übersteuern.
//
// Warum eine Probe und nicht einfach immer proxyen: Der Traffic föderierter
// Videos ist die Bandbreite, die Föderation überhaupt erst attraktiv macht.
// Eine Instanz, die alles durchreicht, zahlt für fremde Inhalte doppelt.
//
// Der Cache ist synchron lesbar, weil die Video-Serialisierung synchron ist
// (`toRemoteVideoDto`). Die Tabelle hat eine Zeile pro fremdem Medien-Host —
// selbst bei tausenden Abos bleibt das ein winziges Set.

import type { IncomingHttpHeaders } from 'node:http';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { remoteMediaHosts } from '../db/schema.js';
import { fetchRemoteMedia, proxyMediaUrl } from '../lib/remoteMediaProxy.js';
import { env } from '../env.js';
import { getSettings, onSettingsChanged } from './settings.js';

export type RemoteMediaMode = 'auto' | 'always' | 'never';

export interface RemoteMediaHost {
  host: string;
  mode: RemoteMediaMode;
  corsOk: boolean | null;
  reason: string | null;
  checkedAt: number | null;
  sampleUrl: string | null;
  failures: number;
  lastFailureAt: number | null;
  /** Was aktuell passiert — abgeleitet, nicht gespeichert */
  proxied: boolean;
  createdAt: number;
  updatedAt: number;
}

type Row = typeof remoteMediaHosts.$inferSelect;

/** Ergebnis prüfen wir höchstens einmal pro Tag neu — eine reparierte Instanz
 *  soll von selbst wieder direkt ausgeliefert werden. */
const CHECK_TTL_MS = 24 * 60 * 60 * 1000;
/** So viele Player-Meldungen schalten den Proxy auch ohne Server-Befund frei
 *  (Hotlink-Schutz und Geo-Sperren sieht unsere Probe nicht). */
const REPORTS_UNTIL_PROXY = 3;
/** Meldungen werden pro Host gedrosselt gezählt — sonst genügt ein Skript. */
const REPORT_THROTTLE_MS = 60_000;

const cache = new Map<string, Row>();
let loaded = false;
let loading: Promise<void> | null = null;
const probing = new Set<string>();

// Globaler Schalter, synchron lesbar (Settings selbst sind async).
let proxyEnabled = true;
let settingsRead = false;

async function readSettings(): Promise<void> {
  const settings = await getSettings();
  proxyEnabled = settings.remoteMediaProxyEnabled;
  settingsRead = true;
}
onSettingsChanged((settings) => {
  proxyEnabled = settings.remoteMediaProxyEnabled;
  settingsRead = true;
});

/** Cache aus der DB füllen. Idempotent; parallele Aufrufe teilen sich den Lauf. */
export async function loadRemoteMediaHosts(): Promise<void> {
  if (loaded) return;
  loading ??= (async () => {
    const rows = await db.select().from(remoteMediaHosts).all();
    cache.clear();
    for (const row of rows) cache.set(row.host, row);
    loaded = true;
    await readSettings().catch(() => {});
  })();
  await loading;
  loading = null;
}

/** Nur für Tests: Cache verwerfen (neue Wegwerf-DB pro Testlauf). */
export function clearRemoteMediaHostCache(): void {
  cache.clear();
  probing.clear();
  sampleWrittenAt.clear();
  reportedBy.clear();
  loaded = false;
  loading = null;
  settingsRead = false;
  proxyEnabled = true;
}

function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

function shouldProxy(row: Row | undefined): boolean {
  if (!proxyEnabled) return false;
  if (!row) return false;
  if (row.mode === 'never') return false;
  if (row.mode === 'always') return true;
  if (row.corsOk === false) return true;
  return row.failures >= REPORTS_UNTIL_PROXY;
}

async function upsertHost(host: string, patch: Partial<Row>): Promise<Row> {
  const now = Date.now();
  const existing =
    cache.get(host) ??
    (await db.select().from(remoteMediaHosts).where(eq(remoteMediaHosts.host, host)).get());
  if (existing) {
    const next: Row = { ...existing, ...patch, host, updatedAt: now };
    await db
      .update(remoteMediaHosts)
      .set({ ...patch, updatedAt: now })
      .where(eq(remoteMediaHosts.host, host));
    cache.set(host, next);
    return next;
  }
  const row: Row = {
    host,
    mode: 'auto',
    corsOk: null,
    reason: null,
    checkedAt: null,
    sampleUrl: null,
    failures: 0,
    lastFailureAt: null,
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
  // onConflictDoNothing: zwei parallele Feed-Anfragen legen denselben Host an
  await db.insert(remoteMediaHosts).values(row).onConflictDoNothing();
  cache.set(host, row);
  return row;
}

// ── CORS-Probe ──────────────────────────────────────────────────────────────

export type CorsVerdict = {
  corsOk: boolean | null;
  reason: 'ok' | 'duplicate-header' | 'missing-header' | 'origin-mismatch' | 'unreachable';
};

/** Origin, den der Browser beim Abruf mitschickt (unsere öffentliche Basis-URL). */
function ownOrigin(): string {
  try {
    return new URL(env.PUBLIC_BASE_URL).origin;
  } catch {
    return env.PUBLIC_BASE_URL;
  }
}

/**
 * Bewertet die CORS-Header GENAU SO, wie ein Browser es täte.
 *
 * Der Fall, der das hier ausgelöst hat: peertube.heise.de schickt
 * `Access-Control-Allow-Origin` zweimal (nginx + Objektspeicher). Node fasst
 * Mehrfach-Header zu `"*, *"` zusammen — und ein Komma im Wert ist für den
 * Browser genau so ungültig wie ein fehlender Header ("contains multiple
 * values … but only one is allowed"). Deshalb reicht die Anwesenheit des
 * Headers als Kriterium NICHT.
 */
export function judgeCorsHeaders(
  headers: IncomingHttpHeaders,
  origin: string,
  rawHeaders: string[] = [],
): CorsVerdict {
  // Doppelte Header sind der eigentliche Fall — zweimal gesendet ist für den
  // Browser dasselbe wie ein ungültiger Wert. Node fasst sie zwar zu "*, *"
  // zusammen, aber die Rohliste ist der belastbare Nachweis.
  let occurrences = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i]?.toLowerCase() === 'access-control-allow-origin') occurrences++;
  }
  if (occurrences > 1) return { corsOk: false, reason: 'duplicate-header' };

  const raw = headers['access-control-allow-origin'];
  const acao = Array.isArray(raw) ? raw.join(', ') : raw;
  if (acao === undefined) return { corsOk: false, reason: 'missing-header' };
  const value = acao.trim();
  if (value.includes(',')) return { corsOk: false, reason: 'duplicate-header' };
  if (value === '*') return { corsOk: true, reason: 'ok' };
  if (value.toLowerCase() === origin.toLowerCase()) return { corsOk: true, reason: 'ok' };
  return { corsOk: false, reason: 'origin-mismatch' };
}

/** Holt die Probe-URL mit Origin-Header und bewertet die Antwort. */
export async function probeCors(sampleUrl: string): Promise<CorsVerdict> {
  const origin = ownOrigin();
  const result = await fetchRemoteMedia(sampleUrl, { probeOrigin: origin });
  if ('error' in result) return { corsOk: null, reason: 'unreachable' };
  const { stream, status, headers, rawHeaders } = result;
  // Body wird nicht gebraucht — sofort verwerfen, sonst bleibt die Verbindung offen
  stream.resume();
  if (status < 200 || status >= 300) return { corsOk: null, reason: 'unreachable' };
  return judgeCorsHeaders(headers, origin, rawHeaders);
}

/** Probe im Hintergrund; pro Host läuft immer nur eine gleichzeitig. */
function probeInBackground(host: string, sampleUrl: string): void {
  if (probing.has(host)) return;
  probing.add(host);
  void (async () => {
    try {
      const verdict = await probeCors(sampleUrl);
      const existing = cache.get(host);
      const patch: Partial<Row> = {
        corsOk: verdict.corsOk,
        reason: verdict.reason,
        checkedAt: Date.now(),
      };
      // Meldungen der Player nur vergessen, wenn sie alt sind — sonst würde eine
      // erfolgreiche Probe (Hotlink-Schutz sieht sie nicht) die Erfahrung der
      // Zuschauer jedes Mal überschreiben.
      if (
        verdict.corsOk === true &&
        existing &&
        existing.failures > 0 &&
        (existing.lastFailureAt ?? 0) < Date.now() - CHECK_TTL_MS
      ) {
        patch.failures = 0;
      }
      await upsertHost(host, patch);
    } catch {
      /* Probe ist best effort — beim nächsten Aufruf erneut */
    } finally {
      probing.delete(host);
    }
  })();
}

/** Wann zuletzt eine Probe-URL persistiert wurde (je Host, nur im Speicher). */
const sampleWrittenAt = new Map<string, number>();
const SAMPLE_WRITE_INTERVAL_MS = 60_000;

/**
 * Host kennenlernen und (falls nötig) prüfen — beides im Hintergrund.
 *
 * Die Probe-URL wird SOFORT in den Cache geschrieben, aber nur selten in die
 * Datenbank: Eine Feed-Seite serialisiert zwei Dutzend Videos derselben Instanz,
 * und jedes davon hätte sonst ein eigenes UPDATE auf dieselbe Zeile ausgelöst —
 * bei SQLite ein Schreiblock-Stau ohne jeden Gegenwert.
 */
function ensureHostChecked(host: string, sampleUrl: string): void {
  const row = cache.get(host);
  const now = Date.now();
  if (!row) {
    // Optimistisch in den Cache, damit parallele Serialisierungen derselben
    // Seite nicht alle denselben Host anlegen wollen
    cache.set(host, {
      host,
      mode: 'auto',
      corsOk: null,
      reason: null,
      checkedAt: null,
      sampleUrl,
      failures: 0,
      lastFailureAt: null,
      createdAt: now,
      updatedAt: now,
    });
    sampleWrittenAt.set(host, now);
    void upsertHost(host, { sampleUrl })
      .then(() => probeInBackground(host, sampleUrl))
      .catch(() => {});
    return;
  }
  // Probe-URL frisch halten: alte Segment-URLs laufen bei manchen Instanzen ab
  if (row.sampleUrl !== sampleUrl) {
    cache.set(host, { ...row, sampleUrl });
    const lastWrite = sampleWrittenAt.get(host) ?? 0;
    if (lastWrite < now - SAMPLE_WRITE_INTERVAL_MS) {
      sampleWrittenAt.set(host, now);
      void upsertHost(host, { sampleUrl }).catch(() => {});
    }
  }
  if (row.checkedAt === null || row.checkedAt < now - CHECK_TTL_MS) {
    probeInBackground(host, sampleUrl);
  }
}

// ── Auflösung für die Serialisierung ────────────────────────────────────────

export interface ResolvedRemoteMedia {
  /** Was der Player zuerst versucht (direkt oder bereits über den Proxy). */
  url: string | null;
  /** Die andere Variante, falls der erste Weg im Browser scheitert. */
  fallbackUrl: string | null;
}

/**
 * Entscheidet für EINE fremde HLS-URL, wie sie ausgeliefert wird.
 *
 * Synchron, weil sie in synchronen Serializern steckt: Sie liest nur den Cache
 * und stößt Kennenlernen/Probe nebenher an. Der allererste Abruf eines noch
 * unbekannten Hosts geht deshalb direkt raus — dafür gibt es die Fallback-URL,
 * mit der der Player ohne Rückfrage umschalten kann.
 */
export function resolveRemoteHls(hlsUrl: string | null): ResolvedRemoteMedia {
  if (!hlsUrl) return { url: null, fallbackUrl: null };
  const host = hostOf(hlsUrl);
  if (!host) return { url: hlsUrl, fallbackUrl: null };

  if (!loaded) void loadRemoteMediaHosts();
  if (!settingsRead) void readSettings();

  const row = cache.get(host);
  if (proxyEnabled) ensureHostChecked(host, hlsUrl);

  if (shouldProxy(row)) return { url: proxyMediaUrl(hlsUrl), fallbackUrl: null };
  return {
    url: hlsUrl,
    // Kein Fallback anbieten, wo er nicht benutzt werden darf
    fallbackUrl: proxyEnabled && row?.mode !== 'never' ? proxyMediaUrl(hlsUrl) : null,
  };
}

/**
 * Darf für diese Ziel-URL überhaupt geproxyt werden? Prüft den globalen
 * Schalter und den Host-Modus — die Proxy-Route fragt bei JEDEM Abruf, weil
 * signierte URLs Stunden gültig bleiben und eine Abschaltung sofort greifen soll.
 *
 * Unbekannte Hosts sind erlaubt: Segmente liegen oft auf einer Objektspeicher-
 * Domain, die selbst nie serialisiert wurde und deshalb nicht in der Tabelle steht.
 */
export async function isRemoteMediaProxyAllowed(url: string): Promise<boolean> {
  const host = hostOf(url);
  if (!host) return false;
  await loadRemoteMediaHosts();

  const settings = await getSettings();
  proxyEnabled = settings.remoteMediaProxyEnabled;
  settingsRead = true;
  if (!proxyEnabled) return false;
  // Eine gesperrte Domain darf nicht ausgerechnet über UNSERE Adresse
  // weiterlaufen. Dasselbe gilt, wenn Föderation ganz abgeschaltet wurde:
  // signierte URLs leben Stunden weiter, die Sperre muss sofort greifen.
  if (!settings.federationEnabled) return false;
  const bare = host.split(':')[0]!;
  const blocked = settings.federationBlockedDomains.some((entry) => {
    const needle = entry.trim().toLowerCase();
    return needle.length > 0 && (bare === needle || bare.endsWith(`.${needle}`));
  });
  if (blocked) return false;

  return cache.get(host)?.mode !== 'never';
}

/**
 * Ist dieser Host als Medienquelle bekannt (steht also in der Tabelle)?
 * Die Proxy-Route lässt damit den Objektspeicher einer anderen abonnierten
 * Instanz zu, ohne beliebige Dritt-Domains zu öffnen.
 */
export async function isKnownRemoteMediaHost(host: string): Promise<boolean> {
  if (!host) return false;
  await loadRemoteMediaHosts();
  return cache.has(host.toLowerCase());
}

/** Fertige Felder für Serializer — zum direkten Spreaden in die Antwort. */
export function remoteHlsFields(hlsUrl: string | null): {
  hlsUrl: string | null;
  hlsFallbackUrl: string | null;
} {
  const resolved = resolveRemoteHls(hlsUrl);
  return { hlsUrl: resolved.url, hlsFallbackUrl: resolved.fallbackUrl };
}

// ── Meldungen aus dem Player ────────────────────────────────────────────────

/** Wer hat für welchen Host schon gemeldet (nur im Speicher, TTL = CHECK_TTL). */
const reportedBy = new Map<string, number>();

/**
 * Ein Client konnte die direkte URL nicht abspielen. Wir zählen das und prüfen
 * sofort selbst nach. Ab REPORTS_UNTIL_PROXY Meldungen wird geproxyt, auch wenn
 * unsere Probe nichts findet — Hotlink-Schutz und Geo-Sperren sehen für den
 * Server anders aus als für den Zuschauer.
 *
 * Gezählt wird pro (Host, NUTZER), nicht pro Anfrage: „drei Meldungen" soll
 * „drei Zuschauer" heißen. Sonst genügte eine Schleife, um eine kerngesunde
 * Instanz dauerhaft über unsere Leitung zu zwingen — die Meldung kostet
 * schließlich unsere Bandbreite.
 */
export async function reportRemoteMediaFailure(
  hlsUrl: string | null,
  userId: string,
): Promise<void> {
  if (!hlsUrl) return;
  const host = hostOf(hlsUrl);
  if (!host) return;
  await loadRemoteMediaHosts();
  if (!proxyEnabled) return;

  const now = Date.now();
  const key = `${host}|${userId}`;
  const lastFromThisUser = reportedBy.get(key) ?? 0;
  if (lastFromThisUser < now - REPORT_THROTTLE_MS) {
    reportedBy.set(key, now);
    // Speicher klein halten: alte Einträge fallen mit dem Prüfintervall raus
    if (reportedBy.size > 5000) {
      for (const [k, at] of reportedBy) if (at < now - CHECK_TTL_MS) reportedBy.delete(k);
    }
    const row = cache.get(host);
    // Zähler altern lassen: Meldungen von gestern sagen nichts über heute
    const stale = (row?.lastFailureAt ?? 0) < now - CHECK_TTL_MS;
    const previous = stale ? 0 : (row?.failures ?? 0);
    await upsertHost(host, {
      failures: Math.min(previous + 1, 1000),
      lastFailureAt: now,
      sampleUrl: hlsUrl,
      ...(row?.corsOk === true || !row ? { reason: 'client-reports' } : {}),
    });
  }
  // Immer nachprüfen: Meist bestätigt die Probe den Befund sofort und der
  // nächste Zuschauer bekommt gleich den Proxy — ohne die drei Meldungen.
  probeInBackground(host, hlsUrl);
}

// ── Admin ───────────────────────────────────────────────────────────────────

function toDto(row: Row): RemoteMediaHost {
  return { ...row, proxied: shouldProxy(row) };
}

export async function listRemoteMediaHosts(): Promise<RemoteMediaHost[]> {
  await loadRemoteMediaHosts();
  const rows = await db.select().from(remoteMediaHosts).all();
  for (const row of rows) cache.set(row.host, row);
  return rows
    .map(toDto)
    .sort((a, b) => Number(b.proxied) - Number(a.proxied) || a.host.localeCompare(b.host));
}

export async function setRemoteMediaHostMode(
  host: string,
  mode: RemoteMediaMode,
): Promise<RemoteMediaHost> {
  await loadRemoteMediaHosts();
  const key = host.toLowerCase();
  const existing = cache.get(key);
  if (!existing) throw new Error('UNKNOWN_HOST');
  // Vorgabe des Admins hebt die gesammelten Meldungen auf — sonst bliebe ein
  // auf „nie" gestellter Host für immer als „3 Fehler" markiert.
  const row = await upsertHost(key, { mode, failures: 0, lastFailureAt: null });
  return toDto(row);
}

/** Sofortige Neuprüfung (Admin-Button), Ergebnis wird zurückgegeben. */
export async function recheckRemoteMediaHost(host: string): Promise<RemoteMediaHost> {
  await loadRemoteMediaHosts();
  const key = host.toLowerCase();
  const existing = cache.get(key);
  if (!existing) throw new Error('UNKNOWN_HOST');
  if (!existing.sampleUrl) {
    return toDto(await upsertHost(key, { reason: 'unreachable', checkedAt: Date.now() }));
  }
  const verdict = await probeCors(existing.sampleUrl);
  const row = await upsertHost(key, {
    corsOk: verdict.corsOk,
    reason: verdict.reason,
    checkedAt: Date.now(),
    ...(verdict.corsOk === true ? { failures: 0, lastFailureAt: null } : {}),
  });
  return toDto(row);
}
