// Gemeinsam ansehen (Watch Party).
//
// Ablauf: Ein angemeldeter Nutzer startet auf der Watch-Seite eine Party
// (POST /parties) — sie beginnt an SEINER aktuellen Position. Andere treten über
// den Einladungslink bei (/party/<code> → POST /parties/join/:code) und hängen
// sich per WebSocket an (routes/watchParties.ts, Verteilung plugins/watchParty.ts).
//
// Regeln:
// - Den Wiedergabestand hält allein der Server (Tabelle watch_parties): Position
//   zum Zeitpunkt `positionAt`, läuft `playing`, zählt die Zeit seitdem mit.
//   Clients rechnen ihn mit ihrer Uhr-Korrektur hoch und ziehen den Player nach.
// - Steuern darf im Modus 'host' nur der Gastgeber — aber nur, solange er
//   verbunden ist. Sonst bliebe eine Party, deren Gastgeber das Fenster
//   geschlossen hat, für immer eingefroren. Im Modus 'all' alle Mitglieder.
// - Verbinden darf sich nur, wer beigetreten ist (watch_party_members). Der Code
//   ist das Geheimnis zum Beitreten, die Party-ID (UUIDv7) ist es nicht.
// - Jedes Mitglied sieht das Video mit SEINEN Rechten: Die Party zeigt niemandem
//   etwas, das er sonst nicht sehen dürfte — ein privates Video des Gastgebers
//   bleibt für die anderen gesperrt (die Watch-Seite meldet „kein Zugriff").
// - Lokale UND föderierte Videos (PeerTube & Co., /remote/:id) — föderierte wie
//   beim Cast: bekannt und mit abspielbarem Stream. Nur normale Videos: Shorts
//   laufen im Swipe-Feed mit eigenem Player.
import { randomBytes } from 'node:crypto';
import { and, eq, inArray, isNotNull, lt, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type {
  CreatePartyRequest,
  PartyControlMode,
  PartyMember,
  PartyPlayback,
  PartyPreview,
  PartyVideoKind,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import { users, watchParties, watchPartyMembers } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { findChannelById } from './channels.js';
import { mediaUrl } from './media.js';
import { findRemoteVideoWithActor } from './remoteInteractions.js';
import type { DbUser } from './users.js';
import { canViewVideoRecord, findVideoById, toPublicVideo } from './videos.js';

export type DbWatchParty = typeof watchParties.$inferSelect;

/** Ohne verbundenes Mitglied gilt eine Party nach dieser Zeit als beendet. */
export const PARTY_IDLE_MS = 2 * 3600 * 1000;
/** Beendete/verwaiste Parties werden danach gelöscht (Wartungs-Job). */
const PARTY_RETENTION_MS = 24 * 3600 * 1000;

export function partyMemberInfo(
  user: Pick<DbUser, 'id' | 'displayName' | 'avatarPath'>,
): PartyMember {
  return { id: user.id, name: user.displayName, avatarUrl: mediaUrl(user.avatarPath) };
}

export function toPartyPlayback(party: DbWatchParty): PartyPlayback {
  return {
    kind: party.videoKind,
    videoId: party.videoId,
    playing: party.playing,
    position: party.positionMs / 1000,
    at: party.positionAt,
    rate: party.rateMilli / 1000,
    seq: party.seq,
  };
}

/** Läuft die Party noch? (nicht beendet und nicht verwaist) */
export function isPartyActive(party: DbWatchParty, now = Date.now()): boolean {
  return party.endedAt === null && party.lastActiveAt >= now - PARTY_IDLE_MS;
}

/** Darf `userId` die Wiedergabe steuern? `hostOnline`: Gastgeber gerade verbunden. */
export function canControlParty(
  party: Pick<DbWatchParty, 'hostId' | 'controlMode'>,
  userId: string,
  hostOnline: boolean,
): boolean {
  return party.hostId === userId || party.controlMode === 'all' || !hostOnline;
}

function newCode(): string {
  // 72 Bit Zufall, URL-tauglich (12 Zeichen)
  return randomBytes(9).toString('base64url');
}

/**
 * Nur Videos, die der Nutzer selbst sehen darf, abspielbar sind und keine
 * Shorts sind. Wirft sonst — die Meldung zeigt die Oberfläche direkt an.
 */
async function assertPartyVideo(kind: PartyVideoKind, videoId: string, user: DbUser) {
  if (kind === 'remote') {
    const { video } = await findRemoteVideoWithActor(videoId); // 404, wenn unbekannt
    if (!video.hlsUrl) {
      throw new ApiError(
        409,
        'VIDEO_NOT_READY',
        'Für dieses Video liegt hier kein abspielbarer Stream vor.',
      );
    }
    if (video.isShort)
      throw new ApiError(
        400,
        'PARTY_UNSUPPORTED',
        'Shorts lassen sich nicht gemeinsam ansehen — nur normale Videos.',
      );
    return;
  }
  const video = await findVideoById(videoId);
  const channel = video ? await findChannelById(video.channelId) : undefined;
  if (!video || !channel || !(await canViewVideoRecord(video, channel, user))) {
    throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  }
  if (video.status !== 'ready' || !video.hlsPath) {
    throw new ApiError(409, 'VIDEO_NOT_READY', 'Das Video ist noch nicht abspielbar.');
  }
  if (video.isShort)
    throw new ApiError(
      400,
      'PARTY_UNSUPPORTED',
      'Shorts lassen sich nicht gemeinsam ansehen — nur normale Videos.',
    );
}

export async function createParty(
  user: DbUser,
  input: CreatePartyRequest,
  now = Date.now(),
): Promise<DbWatchParty> {
  await assertPartyVideo(input.kind, input.videoId, user);
  const party: DbWatchParty = {
    id: uuidv7(),
    code: newCode(),
    hostId: user.id,
    videoKind: input.kind,
    videoId: input.videoId,
    controlMode: 'host',
    playing: input.playing,
    positionMs: Math.round(input.position * 1000),
    positionAt: now,
    rateMilli: 1000,
    seq: 1,
    createdAt: now,
    lastActiveAt: now,
    endedAt: null,
  };
  await db.transaction(async (tx) => {
    await tx.insert(watchParties).values(party);
    await tx
      .insert(watchPartyMembers)
      .values({ partyId: party.id, userId: user.id, joinedAt: now });
  });
  return party;
}

export async function findPartyById(id: string): Promise<DbWatchParty | null> {
  return (await db.select().from(watchParties).where(eq(watchParties.id, id)).get()) ?? null;
}

export async function findPartyByCode(code: string): Promise<DbWatchParty | null> {
  return (await db.select().from(watchParties).where(eq(watchParties.code, code)).get()) ?? null;
}

/** Aktive Party per ID — für Nicht-Mitglieder und beendete Parties 404. */
export async function requireActiveParty(
  id: string,
  userId: string,
  now = Date.now(),
): Promise<DbWatchParty> {
  const party = await findPartyById(id);
  if (!party || !(await isPartyMember(party.id, userId))) {
    throw new ApiError(404, 'PARTY_NOT_FOUND', 'Diese Watch Party gibt es nicht (mehr).');
  }
  if (!isPartyActive(party, now)) {
    throw new ApiError(410, 'PARTY_ENDED', 'Diese Watch Party ist beendet.');
  }
  return party;
}

export async function isPartyMember(partyId: string, userId: string): Promise<boolean> {
  const row = await db
    .select({ userId: watchPartyMembers.userId })
    .from(watchPartyMembers)
    .where(and(eq(watchPartyMembers.partyId, partyId), eq(watchPartyMembers.userId, userId)))
    .get();
  return row !== undefined;
}

export async function addPartyMember(partyId: string, userId: string, now = Date.now()) {
  await db
    .insert(watchPartyMembers)
    .values({ partyId, userId, joinedAt: now })
    .onConflictDoNothing();
}

export async function removePartyMember(partyId: string, userId: string): Promise<void> {
  await db
    .delete(watchPartyMembers)
    .where(and(eq(watchPartyMembers.partyId, partyId), eq(watchPartyMembers.userId, userId)));
}

/**
 * Nachfolger für einen gehenden Gastgeber: wer von den (verbundenen) Mitgliedern
 * am längsten dabei ist. null = niemand mehr da → Party endet.
 */
export async function pickNextHost(
  partyId: string,
  leavingUserId: string,
  onlineUserIds: string[],
): Promise<string | null> {
  const candidates = onlineUserIds.filter((id) => id !== leavingUserId);
  if (candidates.length === 0) return null;
  const rows = await db
    .select({ userId: watchPartyMembers.userId, joinedAt: watchPartyMembers.joinedAt })
    .from(watchPartyMembers)
    .where(
      and(eq(watchPartyMembers.partyId, partyId), inArray(watchPartyMembers.userId, candidates)),
    )
    .all();
  rows.sort((a, b) => a.joinedAt - b.joinedAt);
  return rows[0]?.userId ?? null;
}

export async function setPartyHost(partyId: string, hostId: string): Promise<void> {
  await db.update(watchParties).set({ hostId }).where(eq(watchParties.id, partyId));
}

export async function setPartyControlMode(partyId: string, mode: PartyControlMode) {
  await db.update(watchParties).set({ controlMode: mode }).where(eq(watchParties.id, partyId));
}

export async function endParty(partyId: string, now = Date.now()): Promise<void> {
  await db.update(watchParties).set({ endedAt: now }).where(eq(watchParties.id, partyId));
}

/** Lebenszeichen: Solange jemand verbunden ist, verwaist die Party nicht. */
export async function touchParties(partyIds: string[], now = Date.now()): Promise<void> {
  if (partyIds.length === 0) return;
  await db
    .update(watchParties)
    .set({ lastActiveAt: now })
    .where(inArray(watchParties.id, partyIds));
}

/** Aktuelle Position (Sekunden) eines gespeicherten Stands, auf `now` hochgerechnet. */
export function partyPositionAt(party: DbWatchParty, now = Date.now()): number {
  const base = party.positionMs / 1000;
  if (!party.playing) return base;
  return base + (Math.max(0, now - party.positionAt) / 1000) * (party.rateMilli / 1000);
}

/**
 * Steuerbefehl übernehmen. `seq` wird in der DB hochgezählt (atomar), damit zwei
 * gleichzeitige Befehle über zwei Instanzen nie dieselbe Nummer bekommen.
 */
export async function applyPartyControl(
  party: DbWatchParty,
  input: { action: 'play' | 'pause' | 'seek' | 'rate'; position: number; rate?: number },
  now = Date.now(),
): Promise<DbWatchParty> {
  const playing = input.action === 'play' ? true : input.action === 'pause' ? false : party.playing;
  const rateMilli =
    input.action === 'rate' && input.rate !== undefined
      ? Math.round(input.rate * 1000)
      : party.rateMilli;
  await db
    .update(watchParties)
    .set({
      playing,
      positionMs: Math.round(input.position * 1000),
      positionAt: now,
      rateMilli,
      seq: sql`${watchParties.seq} + 1`,
      lastActiveAt: now,
    })
    .where(eq(watchParties.id, party.id));
  return (await findPartyById(party.id)) ?? party;
}

/** Anderes Video: beginnt am Anfang und spielt gleich los. */
export async function changePartyVideo(
  party: DbWatchParty,
  kind: PartyVideoKind,
  videoId: string,
  user: DbUser,
  now = Date.now(),
): Promise<DbWatchParty> {
  await assertPartyVideo(kind, videoId, user);
  await db
    .update(watchParties)
    .set({
      videoKind: kind,
      videoId,
      playing: true,
      positionMs: 0,
      positionAt: now,
      seq: sql`${watchParties.seq} + 1`,
      lastActiveAt: now,
    })
    .where(eq(watchParties.id, party.id));
  return (await findPartyById(party.id)) ?? party;
}

/** Nutzerinfos zu IDs (Mitgliederliste), in der Reihenfolge der IDs. */
export async function partyMembersInfo(userIds: string[]): Promise<PartyMember[]> {
  if (userIds.length === 0) return [];
  const rows = await db
    .select({ id: users.id, displayName: users.displayName, avatarPath: users.avatarPath })
    .from(users)
    .where(inArray(users.id, userIds))
    .all();
  const byId = new Map(rows.map((row) => [row.id, partyMemberInfo(row)]));
  return userIds.map((id) => byId.get(id)).filter((m): m is PartyMember => m !== undefined);
}

/** Einladungsseite: Gastgeber + Video (nur wenn der Betrachter es sehen darf). */
export async function renderPartyPreview(
  party: DbWatchParty,
  viewer: DbUser,
  onlineCount: number,
): Promise<PartyPreview> {
  const [host] = await partyMembersInfo([party.hostId]);
  return {
    id: party.id,
    code: party.code,
    host: host ?? { id: party.hostId, name: '?', avatarUrl: null },
    video: await previewVideo(party, viewer),
    onlineCount,
    joined: await isPartyMember(party.id, viewer.id),
  };
}

async function previewVideo(party: DbWatchParty, viewer: DbUser): Promise<PartyPreview['video']> {
  if (party.videoKind === 'remote') {
    const row = await findRemoteVideoWithActor(party.videoId).catch(() => null);
    if (!row) return null;
    return {
      kind: 'remote',
      id: row.video.id,
      title: row.video.title,
      thumbnailUrl: row.video.thumbnailUrl,
      channelName: row.actor.name || row.actor.handle,
      durationSeconds: row.video.durationSeconds,
    };
  }
  const video = await findVideoById(party.videoId);
  const channel = video ? await findChannelById(video.channelId) : undefined;
  let videoInfo: PartyPreview['video'] = null;
  if (video && channel && (await canViewVideoRecord(video, channel, viewer))) {
    const pub = await toPublicVideo(video, channel);
    videoInfo = {
      kind: 'video',
      id: pub.id,
      title: pub.title,
      thumbnailUrl: pub.thumbnailUrl,
      channelName: pub.channel.name,
      durationSeconds: pub.durationSeconds,
    };
  }
  return videoInfo;
}

/** Wartung: beendete und verwaiste Parties nach einem Tag löschen. */
export async function cleanupWatchParties(now = Date.now()): Promise<void> {
  await db
    .delete(watchParties)
    .where(
      or(
        and(isNotNull(watchParties.endedAt), lt(watchParties.endedAt, now - PARTY_RETENTION_MS)),
        lt(watchParties.lastActiveAt, now - PARTY_RETENTION_MS),
      ),
    );
}
