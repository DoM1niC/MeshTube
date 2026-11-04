import { and, eq, like, or } from 'drizzle-orm';
import type { LiveAccess } from '@meshtube/shared';
import { db } from '../db/index.js';
import { liveStreamAudienceMembers, liveStreams, users } from '../db/schema.js';
import { sha256hex } from '../lib/crypto.js';
import { ANON_VIEWER, signLiveTicket, verifyLiveTicket } from '../lib/livePlaybackToken.js';
import { canViewChannel, type Viewer } from './channelAccess.js';
import { isChannelEditor, type DbChannel } from './channels.js';
import { mediaUrl } from './media.js';
import type { AudienceMemberDto } from './channelAccess.js';

// Zentrale Zugriffskontrolle für LIVESTREAMS. Sie liegt ÜBER der
// Kanal-Sichtbarkeit (`channels.audience`) und kann diese nur verschärfen:
// ein privater Kanal bleibt privat, egal was hier steht.
//
// EIN Ort für die Regel — Watch-Route, Status-Poll, Live-Feed und der
// MediaMTX-Auth-Hook fragen alle hier.

interface AccessStream {
  id: string;
  access: string;
  passwordHash: string | null;
}

export type LiveLockReason = 'password' | 'registered' | 'circle';

export interface LiveAccessResult {
  allowed: boolean;
  /** nur gesetzt, wenn allowed=false */
  reason: LiveLockReason | null;
  /** true = der Zuschauer verwaltet den Kanal (Inhaber/Bearbeiter/Admin) */
  manages: boolean;
}

/** Verwaltet dieser Zuschauer den Kanal? Solche Nutzer umgehen jede Sperre. */
async function managesChannel(channel: DbChannel, viewer: Viewer): Promise<boolean> {
  if (!viewer) return false;
  if (viewer.role === 'admin' || channel.userId === viewer.id) return true;
  return isChannelEditor(channel.id, viewer.id);
}

export async function isLiveCircleMember(streamId: string, userId: string): Promise<boolean> {
  const row = await db
    .select({ userId: liveStreamAudienceMembers.userId })
    .from(liveStreamAudienceMembers)
    .where(
      and(
        eq(liveStreamAudienceMembers.streamId, streamId),
        eq(liveStreamAudienceMembers.userId, userId),
      ),
    )
    .get();
  return row !== undefined;
}

/**
 * Darf `viewer` diesen Stream sehen — allein aufgrund seiner Identität?
 *
 * Der Passwort-Modus liefert hier bewusst `allowed:false` mit
 * `reason:'password'`: das Passwort kommt über `unlockLiveStream` und mündet in
 * einem Ticket, nicht in dieser Prüfung.
 */
export async function resolveLiveAccess(
  stream: AccessStream,
  channel: DbChannel,
  viewer: Viewer,
): Promise<LiveAccessResult> {
  const manages = await managesChannel(channel, viewer);
  if (manages) return { allowed: true, reason: null, manages: true };

  // Kanal-Sichtbarkeit zuerst — sie ist die härtere Schranke und ihre
  // Ablehnung darf eine Stream-Stufe niemals aufweichen.
  if (!(await canViewChannel(channel, viewer))) {
    return {
      allowed: false,
      reason: channel.audience === 'registered' ? 'registered' : 'circle',
      manages: false,
    };
  }

  const access = stream.access as LiveAccess;
  if (access === 'inherit') return { allowed: true, reason: null, manages: false };
  if (access === 'registered') {
    return viewer
      ? { allowed: true, reason: null, manages: false }
      : { allowed: false, reason: 'registered', manages: false };
  }
  if (access === 'circle') {
    if (!viewer) return { allowed: false, reason: 'circle', manages: false };
    const member = await isLiveCircleMember(stream.id, viewer.id);
    return member
      ? { allowed: true, reason: null, manages: false }
      : { allowed: false, reason: 'circle', manages: false };
  }
  // password: nur über unlockLiveStream + Ticket
  return { allowed: false, reason: 'password', manages: false };
}

/**
 * Darf ein Gast (ohne Konto) im Chat dieses Streams schreiben? Nur wo er den
 * Stream auch sehen darf: offen ohne Anmeldung, oder im Passwort-Modus mit dem
 * Gäste-Ticket aus der Freischaltung. „Nur angemeldet" und Kreis schließen
 * Gäste aus — auch wenn der Gäste-Chat eingeschaltet ist.
 */
export async function guestMayChat(
  stream: AccessStream,
  channel: DbChannel,
  ticket: string | null,
): Promise<boolean> {
  const result = await resolveLiveAccess(stream, channel, null);
  if (result.allowed) return true;
  if (result.reason !== 'password' || !ticket) return false;
  return readLiveTicket(ticket, stream, channel) === ANON_VIEWER;
}

/** Ist dieser Stream überhaupt geschützt? Offene Streams brauchen kein Ticket. */
export function isLiveProtected(stream: AccessStream, channel: DbChannel): boolean {
  return stream.access !== 'inherit' || channel.audience !== 'public';
}

/**
 * Darf der Stream auf fremden Seiten eingebettet werden (Embed-Seite, oEmbed,
 * og:video)? Nur offene Streams nicht gesperrter Kanäle — unabhängig davon, wer
 * gerade fragt. EINE Regel für Serializer und oEmbed, damit nie ein
 * Einbettungscode angeboten wird, den der oEmbed-Endpunkt ablehnt.
 */
export function isLiveEmbeddable(stream: AccessStream, channel: DbChannel): boolean {
  return channel.bannedAt === null && !isLiveProtected(stream, channel);
}

/**
 * Signatur-Epoche eines Streams: der Passwort-Hash. Fließt in jedes Ticket ein,
 * damit ein Passwortwechsel alle laufenden Wiedergaben aussperrt.
 */
function secretEpoch(stream: AccessStream): string {
  return stream.passwordHash ?? '';
}

/** Ticket für einen berechtigten Zuschauer ausstellen. */
export function issueLiveTicket(stream: AccessStream, channel: DbChannel, viewer: Viewer): string {
  return signLiveTicket(channel.handle, viewer?.id ?? ANON_VIEWER, secretEpoch(stream));
}

/** Passwort prüfen und bei Erfolg ein Gäste-Ticket ausstellen. */
export function unlockLiveStream(
  stream: AccessStream,
  channel: DbChannel,
  password: string,
): string | null {
  if (stream.access !== 'password' || !stream.passwordHash) return null;
  if (sha256hex(password) !== stream.passwordHash) return null;
  return signLiveTicket(channel.handle, ANON_VIEWER, secretEpoch(stream));
}

/**
 * Ticket gegen einen Stream prüfen. Gibt die im Ticket genannte Kennung zurück
 * (ANON_VIEWER bei Passwort-Freischaltung) — die Berechtigung prüft der
 * Aufrufer danach weiter.
 */
export function readLiveTicket(
  ticket: string,
  stream: AccessStream,
  channel: DbChannel,
): string | null {
  const verified = verifyLiveTicket(ticket, channel.handle, secretEpoch(stream));
  return verified?.viewerId ?? null;
}

/**
 * Berechtigung für einen Ticket-Inhaber. Ein Nutzer-Ticket wird gegen die
 * aktuelle DB nachgeprüft (Widerruf greift sofort); ein Gäste-Ticket gilt nur
 * im Passwort-Modus, wo die Signatur selbst der Nachweis ist.
 */
export async function accessForTicketHolder(
  viewerId: string,
  stream: AccessStream,
  channel: DbChannel,
): Promise<boolean> {
  if (viewerId === ANON_VIEWER) return stream.access === 'password';
  const user = await db
    .select({ id: users.id, role: users.role, bannedAt: users.bannedAt })
    .from(users)
    .where(eq(users.id, viewerId))
    .get();
  if (!user || user.bannedAt !== null) return false;
  const result = await resolveLiveAccess(stream, channel, { id: user.id, role: user.role });
  return result.allowed;
}

// ── Kreis-Mitglieder eines Streams verwalten (nur Kanalverwalter) ─────

export async function listLiveAudienceMembers(streamId: string): Promise<AudienceMemberDto[]> {
  const rows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      avatarPath: users.avatarPath,
    })
    .from(liveStreamAudienceMembers)
    .innerJoin(users, eq(liveStreamAudienceMembers.userId, users.id))
    .where(eq(liveStreamAudienceMembers.streamId, streamId))
    .orderBy(users.displayName)
    .all();
  return rows.map((r) => ({
    id: r.id,
    displayName: r.displayName,
    email: r.email,
    avatarUrl: mediaUrl(r.avatarPath),
  }));
}

export async function addLiveAudienceMember(streamId: string, userId: string): Promise<void> {
  await db
    .insert(liveStreamAudienceMembers)
    .values({ streamId, userId, createdAt: Date.now() })
    .onConflictDoNothing();
  invalidateLiveAccessCache();
}

export async function removeLiveAudienceMember(streamId: string, userId: string): Promise<void> {
  await db
    .delete(liveStreamAudienceMembers)
    .where(
      and(
        eq(liveStreamAudienceMembers.streamId, streamId),
        eq(liveStreamAudienceMembers.userId, userId),
      ),
    );
  invalidateLiveAccessCache();
  // Läuft der Stream gerade, schaut das Ex-Mitglied sonst einfach weiter.
  const stream = await db
    .select({ channelId: liveStreams.channelId })
    .from(liveStreams)
    .where(eq(liveStreams.id, streamId))
    .get();
  if (stream) {
    const { scheduleLiveRevocation } = await import('./liveRevocation.js');
    scheduleLiveRevocation(stream.channelId);
  }
}

/** Nutzersuche für den Live-Kreis-Picker (wie bei der Kanal-Sichtbarkeit). */
export async function searchUsersForLiveAudience(
  query: string,
  limit = 10,
): Promise<AudienceMemberDto[]> {
  const q = query.trim();
  if (!q) return [];
  const pattern = `%${q.replace(/[%_]/g, '')}%`;
  const rows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      avatarPath: users.avatarPath,
    })
    .from(users)
    .where(or(like(users.displayName, pattern), like(users.email, pattern)))
    .orderBy(users.displayName)
    .limit(Math.min(Math.max(limit, 1), 20))
    .all();
  return rows.map((r) => ({
    id: r.id,
    displayName: r.displayName,
    email: r.email,
    avatarUrl: mediaUrl(r.avatarPath),
  }));
}

// ── Entscheidungs-Cache für den MediaMTX-Auth-Hook ────────────────────
//
// Seit MediaMTX 1.18 kommt der Hook nur noch einmal je Wiedergabe-Session
// (vorher bei HLS für JEDES Segment). Der Cache fängt trotzdem die Wellen ab:
// Ein Neuverbinden vieler Player nach einem Senderaussetzer oder einem
// Widerruf trifft den Hook sonst gleichzeitig. Laufende Sessions erreicht ein
// Rauswurf NICHT über diesen Cache — das erledigt services/liveRevocation.ts.

const DECISION_TTL_MS = 15_000;
const MAX_ENTRIES = 5000;
const decisions = new Map<string, { allowed: boolean; expires: number }>();

export function invalidateLiveAccessCache(): void {
  decisions.clear();
}

export async function cachedTicketAccess(
  viewerId: string,
  stream: AccessStream,
  channel: DbChannel,
): Promise<boolean> {
  const key = `${channel.handle}:${viewerId}:${stream.access}`;
  const hit = decisions.get(key);
  if (hit && hit.expires >= Date.now()) return hit.allowed;

  const allowed = await accessForTicketHolder(viewerId, stream, channel);
  if (decisions.size >= MAX_ENTRIES) {
    const oldest = decisions.keys().next().value;
    if (oldest !== undefined) decisions.delete(oldest);
  }
  decisions.set(key, { allowed, expires: Date.now() + DECISION_TTL_MS });
  return allowed;
}

/** Passwort setzen/entfernen (Studio). '' bzw. null löscht es. */
export async function setLiveStreamPassword(
  streamId: string,
  password: string | null,
): Promise<void> {
  await db
    .update(liveStreams)
    .set({ passwordHash: password ? sha256hex(password) : null })
    .where(eq(liveStreams.id, streamId));
  invalidateLiveAccessCache();
}
