/**
 * Multistreaming: den Stream eines Kanals zusätzlich an YouTube, Twitch oder
 * eigene Server weiterleiten.
 *
 * Umgesetzt über MediaMTX' `forward` (seit 1.20): Für einen Kanal mit Zielen
 * legt der Server eine eigene Pfad-Konfiguration an (Name = Handle), deren
 * `forward` die eingeschalteten Ziele enthält. MediaMTX sendet ohne Umkodierung
 * — die Codecs müssen zum Ziel passen (RTMP-Plattformen: H.264 + AAC).
 *
 * Gemessen an MediaMTX (Nov. 2026): Konfiguration anlegen, `forward` ändern
 * oder leeren und die Konfiguration löschen trennt den laufenden Publisher
 * NICHT. Ein Ziel lässt sich also mitten im Stream zu- und abschalten.
 *
 * Per API angelegte Konfigurationen hält MediaMTX nur im Speicher. Der
 * 15-s-Reconciler (`reconcileRestreams`) stellt sie nach einem Neustart wieder
 * her und räumt Konfigurationen ab, deren Ziele inzwischen gelöscht sind
 * (`live_streams.restream_configured`).
 *
 * Sicherheit: Ziel-URLs kommen vom Nutzer, verbinden würde aber MediaMTX — aus
 * dem Netz der Instanz heraus. Private Adressen sind deshalb in Produktion
 * gesperrt (wie beim Remote-Media-Proxy), und Schlüssel liegen nur
 * verschlüsselt in der DB.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import {
  LIVE_DESTINATIONS_MAX,
  type CreateLiveDestinationRequest,
  type InstanceSettings,
  type LiveDestination,
  type LiveDestinationList,
  type UpdateLiveDestinationRequest,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { channels, liveStreamDestinations, liveStreams } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { ApiError } from '../lib/errors.js';
import {
  deletePathConfig,
  getPath,
  getPathConfig,
  listActivePaths,
  listForwardDests,
  listPathConfigs,
  pathCodecs,
  pathReady,
  setPathConfig,
  setPathForward,
  type MediaMtxForwardDest,
  type MediaMtxForwardTarget,
  type MediaMtxPathConf,
} from '../lib/mediamtx.js';
import {
  audioNeedsConversion,
  bridgeCommand,
  bridgePath,
  destinationNeedsAac,
  handleOfBridgePath,
} from '../lib/restreamBridge.js';
import { allowPrivateTargets, isPrivateAddress } from '../lib/remoteMediaProxy.js';
import {
  assertChannelEditor,
  findChannelByHandle,
  findChannelById,
  type DbChannel,
} from './channels.js';
import { getSettings } from './settings.js';
import type { DbUser } from './users.js';

type DbDestination = typeof liveStreamDestinations.$inferSelect;

// ── Ziel-Adressen prüfen ────────────────────────────────────────────────────

const SCHEMES = new Set(['rtmp:', 'rtmps:', 'srt:', 'whip:', 'whips:']);

/**
 * Normalisiert und prüft eine Ziel-URL. Zugangsdaten und Fragment sind
 * verboten: Der Schlüssel gehört ins eigene, verschlüsselte Feld — in der URL
 * stünde er im Klartext in der DB und in jeder Liste.
 */
async function checkDestinationUrl(raw: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ApiError(400, 'INVALID_DESTINATION', 'Die Ziel-Adresse ist ungültig.');
  }
  if (!SCHEMES.has(url.protocol.toLowerCase())) {
    throw new ApiError(
      400,
      'INVALID_DESTINATION',
      'Nur rtmp://, rtmps://, srt://, whip:// oder whips:// sind als Ziel erlaubt.',
    );
  }
  if (url.username || url.password || url.hash) {
    throw new ApiError(
      400,
      'INVALID_DESTINATION',
      'Der Stream-Key gehört in das eigene Feld, nicht in die Adresse.',
    );
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new ApiError(400, 'INVALID_DESTINATION', 'Die Ziel-Adresse ist ungültig.');

  if (!allowPrivateTargets()) {
    let addresses: string[];
    if (isIP(host)) {
      addresses = [host];
    } else {
      try {
        addresses = (await lookup(host, { all: true })).map((a) => a.address);
      } catch {
        addresses = [];
      }
      if (addresses.length === 0) {
        throw new ApiError(
          400,
          'DESTINATION_UNRESOLVABLE',
          'Der Ziel-Server ist nicht auffindbar.',
        );
      }
    }
    // MediaMTX verbindet aus dem Netz der Instanz heraus — ein Ziel im eigenen
    // Netz wäre ein Weg, interne Dienste anzusprechen.
    if (addresses.some((a) => isPrivateAddress(a))) {
      throw new ApiError(
        400,
        'DESTINATION_PRIVATE',
        'Ziele im lokalen bzw. privaten Netz sind nicht erlaubt.',
      );
    }
  }
  // Abschließenden Schrägstrich weg, damit „…/app/" und „…/app" gleich aussehen
  return url.toString().replace(/\/+$/, '');
}

/** Ziel in MediaMTX' Form: RTMP-Key als Fragment, SRT als streamid, WHIP als Bearer. */
export function toForwardTarget(row: DbDestination): MediaMtxForwardTarget {
  const key = row.streamKeyEnc ? decryptSecret(row.streamKeyEnc) : '';
  const url = new URL(row.url);
  const scheme = url.protocol.toLowerCase();
  if (!key) return { dest: row.url };
  if (scheme === 'rtmp:' || scheme === 'rtmps:') {
    // MediaMTX liest den Stream-Key aus dem Fragment (rtmp://host/app#key)
    return { dest: `${row.url}#${encodeURIComponent(key)}` };
  }
  if (scheme === 'srt:') {
    url.searchParams.set('streamid', key);
    return { dest: url.toString() };
  }
  return { dest: row.url, whipBearerToken: key };
}

// ── Lesen / Schreiben ──────────────────────────────────────────────────────

async function destinationsOf(channelId: string): Promise<DbDestination[]> {
  return db
    .select()
    .from(liveStreamDestinations)
    .where(eq(liveStreamDestinations.channelId, channelId))
    .orderBy(asc(liveStreamDestinations.createdAt), asc(liveStreamDestinations.id))
    .all();
}

function settingsAllowRestream(settings: InstanceSettings): boolean {
  return settings.livestreamingEnabled && settings.liveRestreamEnabled;
}

async function restreamAllowed(): Promise<boolean> {
  return settingsAllowRestream(await getSettings());
}

/** Wandelt die Instanz Opus-Ton für RTMP-Ziele um? (Admin-Schalter Ton-Brücke) */
function bridgeAvailable(settings: InstanceSettings): boolean {
  return settings.liveRestreamAudioBridge;
}

function toDto(
  row: DbDestination,
  status: MediaMtxForwardDest | null | undefined,
  live: boolean,
  audioConversion: boolean,
): LiveDestination {
  let state: LiveDestination['state'] = 'offline';
  if (live && row.enabled) {
    // undefined = Stream läuft, MediaMTX nennt das Ziel (noch) nicht
    state = status === null ? 'unknown' : (status?.state ?? 'idle');
  }
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    hasKey: row.streamKeyEnc !== null,
    enabled: row.enabled,
    state,
    lastError: state === 'error' ? status?.lastError || null : null,
    outboundBytes: state === 'forwarding' ? (status?.outboundBytes ?? 0) : 0,
    audioConversion,
  };
}

export async function listLiveDestinations(
  user: DbUser,
  channelId: string,
): Promise<LiveDestinationList> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  const rows = await destinationsOf(channel.id);
  const stream = await db
    .select({ status: liveStreams.status })
    .from(liveStreams)
    .where(eq(liveStreams.channelId, channel.id))
    .get();
  const settings = await getSettings();
  const allowed = settingsAllowRestream(settings);
  const live = stream?.status === 'live';
  const enabledRows = rows.filter((r) => r.enabled);
  const codecs = live && enabledRows.length > 0 ? await liveCodecs(channel.handle) : null;
  const plan = planRestream(enabledRows, codecs, bridgeAvailable(settings));
  // Status nur fragen, wo es etwas zu melden gibt — Kanal und Brücke getrennt,
  // `pos` zählt je Pfad (1-basiert, in der Reihenfolge, in der wir schreiben)
  const ask = async (path: string, list: DbDestination[]) =>
    live && allowed && list.length > 0 ? await listForwardDests(path) : [];
  const [mainStatus, bridgeStatus] = await Promise.all([
    ask(channel.handle, plan.main),
    ask(bridgePath(channel.handle), plan.bridge),
  ]);
  const statusOf = (row: DbDestination): MediaMtxForwardDest | null | undefined => {
    const inMain = plan.main.indexOf(row);
    if (inMain >= 0)
      return mainStatus === null ? null : mainStatus.find((f) => f.pos === inMain + 1);
    const inBridge = plan.bridge.indexOf(row);
    if (inBridge >= 0) {
      return bridgeStatus === null ? null : bridgeStatus.find((f) => f.pos === inBridge + 1);
    }
    return undefined; // zurückgehalten, bis die Tonspur bekannt ist → „verbindet"
  };
  return {
    enabled: allowed,
    max: LIVE_DESTINATIONS_MAX,
    audioConversion: bridgeAvailable(settings),
    items: rows.map((row) => toDto(row, statusOf(row), live, plan.bridge.includes(row))),
  };
}

export async function createLiveDestination(
  user: DbUser,
  channelId: string,
  body: CreateLiveDestinationRequest,
  log?: FastifyBaseLogger,
): Promise<LiveDestinationList> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  if (!(await restreamAllowed())) {
    throw new ApiError(403, 'RESTREAM_DISABLED', 'Multistreaming ist auf dieser Instanz aus.');
  }
  const existing = await destinationsOf(channel.id);
  if (existing.length >= LIVE_DESTINATIONS_MAX) {
    throw new ApiError(400, 'DESTINATION_LIMIT', 'Höchstens {max} Ziele je Kanal.', {
      max: LIVE_DESTINATIONS_MAX,
    });
  }
  const url = await checkDestinationUrl(body.url);
  const now = Date.now();
  await db.insert(liveStreamDestinations).values({
    id: uuidv7(),
    channelId: channel.id,
    name: body.name.trim(),
    url,
    streamKeyEnc: body.streamKey ? encryptSecret(body.streamKey) : null,
    enabled: body.enabled ?? true,
    createdAt: now,
    updatedAt: now,
  });
  await syncRestream(channel.id, log);
  return listLiveDestinations(user, channel.id);
}

async function findOwnDestination(channelId: string, id: string): Promise<DbDestination> {
  const row = await db
    .select()
    .from(liveStreamDestinations)
    .where(and(eq(liveStreamDestinations.id, id), eq(liveStreamDestinations.channelId, channelId)))
    .get();
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'Ziel nicht gefunden.');
  return row;
}

export async function updateLiveDestination(
  user: DbUser,
  channelId: string,
  id: string,
  patch: UpdateLiveDestinationRequest,
  log?: FastifyBaseLogger,
): Promise<LiveDestinationList> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  await findOwnDestination(channel.id, id);
  // Ausschalten geht immer — auch wenn der Admin Multistreaming inzwischen
  // abgedreht hat. Alles andere nicht.
  const onlyDisabling = Object.keys(patch).length === 1 && patch.enabled === false;
  if (!onlyDisabling && !(await restreamAllowed())) {
    throw new ApiError(403, 'RESTREAM_DISABLED', 'Multistreaming ist auf dieser Instanz aus.');
  }
  const fields: Partial<typeof liveStreamDestinations.$inferInsert> = { updatedAt: Date.now() };
  if (patch.name !== undefined) fields.name = patch.name.trim();
  if (patch.url !== undefined) fields.url = await checkDestinationUrl(patch.url);
  if (patch.streamKey !== undefined) {
    fields.streamKeyEnc = patch.streamKey ? encryptSecret(patch.streamKey) : null;
  }
  if (patch.enabled !== undefined) fields.enabled = patch.enabled;
  await db.update(liveStreamDestinations).set(fields).where(eq(liveStreamDestinations.id, id));
  await syncRestream(channel.id, log);
  return listLiveDestinations(user, channel.id);
}

export async function deleteLiveDestination(
  user: DbUser,
  channelId: string,
  id: string,
  log?: FastifyBaseLogger,
): Promise<LiveDestinationList> {
  const channel = await assertChannelEditor(await findChannelById(channelId), user);
  await findOwnDestination(channel.id, id);
  await db.delete(liveStreamDestinations).where(eq(liveStreamDestinations.id, id));
  await syncRestream(channel.id, log);
  return listLiveDestinations(user, channel.id);
}

// ── Abgleich mit MediaMTX ─────────────────────────────────────────────────

/**
 * Wohin welches Ziel gehört:
 *  main     → `forward` des Kanal-Pfads (unverändert weitergeleitet)
 *  bridge   → `forward` der Ton-Brücke `_restream/<handle>` (Video kopiert,
 *             Opus → AAC) — nur RTMP-Ziele, nur bei Opus-Quelle ohne AAC
 *  heldBack → RTMP-Ziele, solange die Tonspur unbekannt ist (Stream startet
 *             gerade bzw. Publisher kurz weg). Sonst bekäme Twitch ein paar
 *             Sekunden Opus, bevor die Brücke steht. Der runOnAvailable-Hook
 *             gleicht sofort ab, sobald die Spuren feststehen.
 * Ohne Brücke (keine RTSP-Adresse) bleibt alles direkt — wie vorher.
 */
export interface RestreamPlan {
  main: DbDestination[];
  bridge: DbDestination[];
  heldBack: DbDestination[];
}

export function planRestream(
  enabledRows: DbDestination[],
  codecs: string[] | null,
  canConvert: boolean,
): RestreamPlan {
  const needsAac = enabledRows.filter((r) => destinationNeedsAac(r.url));
  if (!canConvert || needsAac.length === 0) {
    return { main: enabledRows, bridge: [], heldBack: [] };
  }
  const others = enabledRows.filter((r) => !destinationNeedsAac(r.url));
  const convert = audioNeedsConversion(codecs);
  if (convert === null) return { main: others, bridge: [], heldBack: needsAac };
  if (convert) return { main: others, bridge: needsAac, heldBack: [] };
  return { main: enabledRows, bridge: [], heldBack: [] };
}

/** Spuren des laufenden Kanal-Pfads; null = läuft nicht bzw. MediaMTX weg. */
async function liveCodecs(handle: string): Promise<string[] | null> {
  const path = await getPath(handle);
  return path && pathReady(path) ? pathCodecs(path) : null;
}

function targetsOf(rows: DbDestination[]): MediaMtxForwardTarget[] {
  const targets: MediaMtxForwardTarget[] = [];
  for (const row of rows) {
    try {
      targets.push(toForwardTarget(row));
    } catch {
      // Schlüssel nicht entschlüsselbar (APP_SECRET gewechselt) → Ziel auslassen
    }
  }
  return targets;
}

interface DesiredRestream {
  main: MediaMtxForwardTarget[];
  /** Konfiguration der Ton-Brücke; null = es soll keine geben */
  bridge: Omit<MediaMtxPathConf, 'name'> | null;
}

function desiredRestream(
  channel: DbChannel,
  rows: DbDestination[],
  codecs: string[] | null,
  settings: InstanceSettings,
): DesiredRestream {
  if (!settingsAllowRestream(settings) || channel.bannedAt !== null) {
    return { main: [], bridge: null };
  }
  const plan = planRestream(
    rows.filter((r) => r.enabled),
    codecs,
    bridgeAvailable(settings),
  );
  const command = bridgeCommand(channel.handle);
  const bridgeTargets = targetsOf(plan.bridge);
  return {
    main: targetsOf(plan.main),
    bridge:
      command && bridgeTargets.length > 0
        ? {
            runOnInit: command,
            // stirbt ffmpeg (Publisher kurz weg), startet MediaMTX es neu
            runOnInitRestart: true,
            // keine zweite Aufnahme und keine Live-Meldung für den internen Pfad
            record: false,
            runOnAvailable: '',
            runOnUnavailable: '',
            forward: bridgeTargets,
          }
        : null,
  };
}

async function setConfiguredFlag(channelId: string, value: boolean): Promise<void> {
  await db
    .update(liveStreams)
    .set({ restreamConfigured: value })
    .where(eq(liveStreams.channelId, channelId));
}

const REDACTED = '<redacted>';

/**
 * Ein Ziel so, wie MediaMTX es in Antworten zeigt: Seit Ende Nov. 2026
 * schwärzt die Control-API Zugangsdaten — bei SRT `streamid` und `passphrase`
 * (dort steckt unser Stream-Key). Zugangsdaten im Benutzerteil der URL gibt es
 * bei uns nicht (abgelehnt beim Anlegen), RTMP-Keys stehen im Fragment.
 */
function redactedDest(dest: string): string {
  if (!dest.startsWith('srt://')) return dest;
  return dest.replace(
    /([?&](?:passphrase|streamid)=)([^&#]*)/g,
    (_m, head: string, value: string) => (value ? head + REDACTED : head),
  );
}

function sameForward(a: MediaMtxForwardTarget[] | undefined, b: MediaMtxForwardTarget[]): boolean {
  const left = a ?? [];
  if (left.length !== b.length) return false;
  // MediaMTX blendet Geheimnisse in Antworten aus — dann nur auf die
  // geschwärzte Form bzw. Vorhandensein vergleichen, statt alle 15 s neu zu
  // schreiben.
  return left.every((t, i) => {
    const other = b[i]!;
    if (t.dest !== other.dest && t.dest !== redactedDest(other.dest)) return false;
    const mine = other.whipBearerToken ?? '';
    const theirs = t.whipBearerToken ?? '';
    return theirs === mine || (theirs === REDACTED && mine !== '');
  });
}

/**
 * Kanal-Pfad und Ton-Brücke auf den gewünschten Stand bringen. `current*`
 * ist, was MediaMTX gerade hat (undefined = keine Konfiguration). Schreibt
 * nur, was abweicht — ein unnötiges Schreiben der Brücke startete ffmpeg neu.
 */
async function applyRestream(
  channel: DbChannel,
  configured: boolean,
  desired: DesiredRestream,
  currentMain: MediaMtxPathConf | undefined,
  currentBridge: MediaMtxPathConf | undefined,
  log?: FastifyBaseLogger,
): Promise<boolean> {
  let ok = true;
  // Brücke zuerst abbauen bzw. anpassen: Ein Ziel darf nie gleichzeitig vom
  // Kanal UND von der Brücke bedient werden (doppelter Publisher beim Ziel).
  const bridgeName = bridgePath(channel.handle);
  if (desired.bridge === null) {
    if (currentBridge !== undefined) ok = (await deletePathConfig(bridgeName)) && ok;
  } else if (
    currentBridge === undefined ||
    currentBridge.runOnInit !== desired.bridge.runOnInit ||
    !sameForward(currentBridge.forward, desired.bridge.forward ?? [])
  ) {
    // Nur das Ziel geändert → nur `forward` schreiben, ffmpeg läuft weiter
    const onlyForward =
      currentBridge !== undefined && currentBridge.runOnInit === desired.bridge.runOnInit;
    ok =
      (await setPathConfig(
        bridgeName,
        onlyForward ? { forward: desired.bridge.forward } : desired.bridge,
        currentBridge !== undefined,
      )) && ok;
    if (ok) log?.info({ channel: channel.handle }, 'Multistreaming: Ton-Brücke (Opus → AAC) aktiv');
  }

  if (desired.main.length > 0) {
    if (!(currentMain && sameForward(currentMain.forward, desired.main))) {
      ok = (await setPathForward(channel.handle, desired.main, currentMain !== undefined)) && ok;
    }
    if (ok && !configured) await setConfiguredFlag(channel.id, true);
    return ok;
  }
  if (!configured) return ok;
  // Nichts mehr direkt weiterzuleiten: eigene Konfiguration entfernen
  if (currentMain === undefined || (await deletePathConfig(channel.handle))) {
    await setConfiguredFlag(channel.id, false);
    return ok;
  }
  return false;
}

/**
 * Bringt die MediaMTX-Konfiguration EINES Kanals auf den Stand der DB (und der
 * laufenden Tonspur). Best effort: Ist MediaMTX nicht erreichbar, holt der
 * Reconciler es nach.
 */
export async function syncRestream(channelId: string, log?: FastifyBaseLogger): Promise<boolean> {
  const channel = await findChannelById(channelId);
  if (!channel) return false;
  const { ensureStream } = await import('./liveStreams.js');
  const stream = await ensureStream(channel.id);
  const rows = await destinationsOf(channel.id);
  if (rows.length === 0 && !stream.restreamConfigured) return true;
  const settings = await getSettings();
  const codecs = stream.status === 'live' ? await liveCodecs(channel.handle) : null;
  const desired = desiredRestream(channel, rows, codecs, settings);
  const [currentMain, currentBridge] = await Promise.all([
    getPathConfig(channel.handle),
    getPathConfig(bridgePath(channel.handle)),
  ]);
  if (currentMain === null || currentBridge === null) {
    log?.warn({ channel: channel.handle }, 'Multistreaming: MediaMTX nicht erreichbar');
    return false;
  }
  return applyRestream(
    channel,
    stream.restreamConfigured,
    desired,
    currentMain,
    currentBridge,
    log,
  );
}

/**
 * Darf die Ton-Brücke für diesen Kanal laufen? Der Auth-Hook fragt das bei
 * jedem Verbindungsaufbau des ffmpeg — ein gesperrter Kanal, abgeschaltetes
 * Multistreaming oder ein Kanal ohne RTMP-Ziel bekommt keine.
 */
export async function restreamBridgeAllowed(handle: string): Promise<boolean> {
  const settings = await getSettings();
  if (!settingsAllowRestream(settings) || !bridgeAvailable(settings)) return false;
  const channel = await findChannelByHandle(handle);
  if (!channel || channel.bannedAt !== null) return false;
  const rows = await destinationsOf(channel.id);
  return rows.some((r) => r.enabled && destinationNeedsAac(r.url));
}

/** Vom runOnAvailable-Hook: Jetzt stehen die Spuren fest — Ziele zuordnen. */
export async function syncRestreamByHandle(handle: string, log?: FastifyBaseLogger): Promise<void> {
  const channel = await findChannelByHandle(handle);
  if (!channel) return;
  await syncRestream(channel.id, log);
}

/**
 * Alle Kanäle mit Zielen (oder einer noch nicht abgeräumten Konfiguration)
 * abgleichen. Läuft im 15-s-Reconciler; schreibt nur, wo MediaMTX abweicht.
 */
export async function reconcileRestreams(log?: FastifyBaseLogger): Promise<void> {
  const destRows = await db.select().from(liveStreamDestinations).all();
  const flagged = await db
    .select({ channelId: liveStreams.channelId })
    .from(liveStreams)
    .where(eq(liveStreams.restreamConfigured, true))
    .all();
  const configs = await listPathConfigs();
  if (configs === null) return; // MediaMTX weg — nichts kaputt schreiben
  const byName = new Map(configs.map((c) => [c.name, c]));
  // Brücken ohne zugehörigen Kanal (umbenannt, gelöscht) gehören ebenfalls weg
  const bridgeHandles = configs
    .map((c) => handleOfBridgePath(c.name))
    .filter((h): h is string => h !== null);

  const channelIds = new Set([
    ...destRows.map((r) => r.channelId),
    ...flagged.map((r) => r.channelId),
  ]);
  const rows =
    channelIds.size > 0 || bridgeHandles.length > 0
      ? await db
          .select({ channel: channels, stream: liveStreams })
          .from(channels)
          .leftJoin(liveStreams, eq(liveStreams.channelId, channels.id))
          .where(
            or(
              channelIds.size > 0 ? inArray(channels.id, [...channelIds]) : undefined,
              bridgeHandles.length > 0 ? inArray(channels.handle, bridgeHandles) : undefined,
            ),
          )
          .all()
      : [];
  if (rows.length === 0 && bridgeHandles.length === 0) return;

  const settings = await getSettings();
  const active = await listActivePaths();
  const codecsByHandle = new Map(
    (active ?? []).filter((p) => pathReady(p)).map((p) => [p.name, pathCodecs(p)]),
  );

  const known = new Set<string>();
  for (const { channel, stream } of rows) {
    known.add(channel.handle);
    const own = destRows
      .filter((r) => r.channelId === channel.id)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    const live = stream?.status === 'live';
    // Control-API-Liste nicht da → Spuren unbekannt (hält RTMP-Ziele nur zurück)
    const codecs = live && active !== null ? (codecsByHandle.get(channel.handle) ?? null) : null;
    const desired = desiredRestream(channel, own, codecs, settings);
    const ok = await applyRestream(
      channel,
      stream?.restreamConfigured ?? false,
      desired,
      byName.get(channel.handle),
      byName.get(bridgePath(channel.handle)),
      log,
    );
    if (!ok) log?.warn({ channel: channel.handle }, 'Multistreaming-Abgleich unvollständig');
  }
  for (const handle of bridgeHandles) {
    if (!known.has(handle)) await deletePathConfig(bridgePath(handle));
  }
}
