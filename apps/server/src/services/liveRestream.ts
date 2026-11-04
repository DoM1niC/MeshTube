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
import { and, asc, eq, inArray } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import {
  LIVE_DESTINATIONS_MAX,
  type CreateLiveDestinationRequest,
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
  listForwardDests,
  listPathConfigs,
  setPathForward,
  type MediaMtxForwardDest,
  type MediaMtxForwardTarget,
} from '../lib/mediamtx.js';
import { allowPrivateTargets, isPrivateAddress } from '../lib/remoteMediaProxy.js';
import { assertChannelEditor, findChannelById, type DbChannel } from './channels.js';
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

async function restreamAllowed(): Promise<boolean> {
  const settings = await getSettings();
  return settings.livestreamingEnabled && settings.liveRestreamEnabled;
}

function toDto(
  row: DbDestination,
  status: MediaMtxForwardDest | null | undefined,
  live: boolean,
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
  const live = stream?.status === 'live';
  const enabledRows = rows.filter((r) => r.enabled);
  // Status nur fragen, wenn es etwas zu melden gibt
  const forwards =
    live && enabledRows.length > 0 && (await restreamAllowed())
      ? await listForwardDests(channel.handle)
      : [];
  return {
    enabled: await restreamAllowed(),
    max: LIVE_DESTINATIONS_MAX,
    items: rows.map((row) => {
      // `pos` ist 1-basiert in der Reihenfolge, in der wir `forward` schreiben
      const pos = enabledRows.indexOf(row) + 1;
      const status = forwards === null ? null : forwards.find((f) => f.pos === pos);
      return toDto(row, status, live);
    }),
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

/** Was MediaMTX für diesen Kanal weiterleiten soll ([] = nichts). */
async function desiredForward(
  channel: DbChannel,
  rows: DbDestination[],
  allowed: boolean,
): Promise<MediaMtxForwardTarget[]> {
  if (!allowed || channel.bannedAt !== null) return [];
  const targets: MediaMtxForwardTarget[] = [];
  for (const row of rows) {
    if (!row.enabled) continue;
    try {
      targets.push(toForwardTarget(row));
    } catch {
      // Schlüssel nicht entschlüsselbar (APP_SECRET gewechselt) → Ziel auslassen
    }
  }
  return targets;
}

async function setConfiguredFlag(channelId: string, value: boolean): Promise<void> {
  await db
    .update(liveStreams)
    .set({ restreamConfigured: value })
    .where(eq(liveStreams.channelId, channelId));
}

/**
 * Bringt die MediaMTX-Konfiguration EINES Kanals auf den Stand der DB.
 * Best effort: Ist MediaMTX nicht erreichbar, holt der Reconciler es nach.
 */
export async function syncRestream(channelId: string, log?: FastifyBaseLogger): Promise<boolean> {
  const channel = await findChannelById(channelId);
  if (!channel) return false;
  const { ensureStream } = await import('./liveStreams.js');
  const stream = await ensureStream(channel.id);
  const targets = await desiredForward(
    channel,
    await destinationsOf(channel.id),
    await restreamAllowed(),
  );
  if (targets.length > 0) {
    const ok = await setPathForward(channel.handle, targets, stream.restreamConfigured);
    if (ok && !stream.restreamConfigured) await setConfiguredFlag(channel.id, true);
    if (!ok) log?.warn({ channel: channel.handle }, 'Multistreaming: MediaMTX nicht erreichbar');
    return ok;
  }
  if (!stream.restreamConfigured) return true;
  const ok = await deletePathConfig(channel.handle);
  if (ok) await setConfiguredFlag(channel.id, false);
  return ok;
}

function sameForward(a: MediaMtxForwardTarget[] | undefined, b: MediaMtxForwardTarget[]): boolean {
  const left = a ?? [];
  if (left.length !== b.length) return false;
  return left.every((t, i) => {
    const other = b[i]!;
    if (t.dest !== other.dest) return false;
    // MediaMTX blendet Geheimnisse in Antworten ggf. aus — dann nur auf
    // Vorhandensein vergleichen, statt alle 15 s neu zu schreiben.
    const mine = other.whipBearerToken ?? '';
    const theirs = t.whipBearerToken ?? '';
    return theirs === mine || (theirs === '<redacted>' && mine !== '');
  });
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
  const channelIds = [
    ...new Set([...destRows.map((r) => r.channelId), ...flagged.map((r) => r.channelId)]),
  ];
  if (channelIds.length === 0) return;

  const configs = await listPathConfigs();
  if (configs === null) return; // MediaMTX weg — nichts kaputt schreiben
  const byName = new Map(configs.map((c) => [c.name, c]));
  const allowed = await restreamAllowed();
  const rows = await db
    .select({ channel: channels, stream: liveStreams })
    .from(channels)
    .leftJoin(liveStreams, eq(liveStreams.channelId, channels.id))
    .where(inArray(channels.id, channelIds))
    .all();

  for (const { channel, stream } of rows) {
    const own = destRows
      .filter((r) => r.channelId === channel.id)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    const targets = await desiredForward(channel, own, allowed);
    const current = byName.get(channel.handle);
    if (targets.length > 0) {
      if (current && sameForward(current.forward, targets)) {
        if (!stream?.restreamConfigured) await setConfiguredFlag(channel.id, true);
        continue;
      }
      const ok = await setPathForward(channel.handle, targets, current !== undefined);
      if (ok && !stream?.restreamConfigured) await setConfiguredFlag(channel.id, true);
      if (ok)
        log?.info(
          { channel: channel.handle, targets: targets.length },
          'Multistreaming abgeglichen',
        );
      continue;
    }
    if (!stream?.restreamConfigured) continue;
    // Nichts mehr weiterzuleiten: eigene Konfiguration entfernen
    if (current === undefined || (await deletePathConfig(channel.handle))) {
      await setConfiguredFlag(channel.id, false);
    }
  }
}
