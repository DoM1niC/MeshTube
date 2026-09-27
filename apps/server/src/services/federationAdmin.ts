import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { db } from '../db/index.js';
import {
  channelFollowers,
  channels,
  follows,
  remoteActors,
  remoteComments,
  remoteVideoReactions,
  remoteVideos,
  users,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { instanceActorUri } from './activitypub.js';
import { deliver } from './federation.js';
import { getSettings, updateSettings } from './settings.js';

// ── Föderation verwalten (Admin) ─────────────────────────────────────
//
// Eine Instanz sammelt über die Zeit fremde Fediverse-Quellen an: jeder Nutzer,
// der einen PeerTube-Kanal abonniert, legt einen `remote_actors`-Eintrag an, und
// jede fremde Instanz, die uns folgt, landet in `channel_followers`. Ohne
// Übersicht wächst das unkontrolliert — und es gab keinen Weg, eine Quelle
// wieder loszuwerden, außer direkt in der Datenbank.
//
// Diese beiden Richtungen sind bewusst getrennt:
//   ausgehend („Abonniert")   — WIR folgen einer fremden Quelle
//   eingehend  („Abonnenten") — eine fremde Instanz folgt einem unserer Kanäle

export type RemoteSource = {
  id: string;
  uri: string;
  handle: string;
  domain: string;
  name: string;
  type: string;
  avatarUrl: string | null;
  /** Lokale Nutzer, die diese Quelle abonniert haben */
  subscribers: number;
  /** Wie viele haben den Follow bereits bestätigt (Accept)? */
  accepted: number;
  /** Von dieser Quelle gespiegelte Video-Metadaten */
  videos: number;
  lastFetchedAt: number | null;
  createdAt: number;
  domainBlocked: boolean;
};

export type RemoteFollower = {
  remoteActorId: string;
  handle: string;
  domain: string;
  name: string;
  avatarUrl: string | null;
  /** Unsere Kanäle, denen diese fremde Instanz folgt */
  channels: { id: string; handle: string; name: string }[];
  createdAt: number;
  domainBlocked: boolean;
};

/** Ist diese Domain (oder eine ihrer Oberdomains) gesperrt? */
function matchesBlocked(domain: string, blocked: string[]): boolean {
  const d = domain.toLowerCase();
  return blocked.some((b) => {
    const needle = b.trim().toLowerCase();
    return needle.length > 0 && (d === needle || d.endsWith(`.${needle}`));
  });
}

/** Ausgehend: fremde Quellen, denen diese Instanz folgt. */
export async function listRemoteSources(): Promise<RemoteSource[]> {
  const settings = await getSettings();
  const blocked = settings.federationBlockedDomains;

  const actors = await db.select().from(remoteActors).orderBy(desc(remoteActors.createdAt)).all();
  if (actors.length === 0) return [];

  // Zähler in zwei Gruppierungen statt N+1 Einzelabfragen
  const followRows = await db
    .select({
      remoteActorId: follows.remoteActorId,
      subscribers: count(),
      accepted: sql<number>`sum(case when ${follows.accepted} then 1 else 0 end)`,
    })
    .from(follows)
    .where(sql`${follows.remoteActorId} is not null`)
    .groupBy(follows.remoteActorId)
    .all();
  const videoRows = await db
    .select({ remoteActorId: remoteVideos.remoteActorId, videos: count() })
    .from(remoteVideos)
    .groupBy(remoteVideos.remoteActorId)
    .all();

  const followMap = new Map(followRows.map((r) => [r.remoteActorId ?? '', r]));
  const videoMap = new Map(videoRows.map((r) => [r.remoteActorId, r.videos]));

  return actors.map((actor) => ({
    id: actor.id,
    uri: actor.uri,
    handle: actor.handle,
    domain: actor.domain,
    name: actor.name || actor.handle,
    type: actor.type,
    avatarUrl: actor.avatarUrl,
    subscribers: followMap.get(actor.id)?.subscribers ?? 0,
    accepted: Number(followMap.get(actor.id)?.accepted ?? 0),
    videos: videoMap.get(actor.id) ?? 0,
    lastFetchedAt: actor.lastFetchedAt,
    createdAt: actor.createdAt,
    domainBlocked: matchesBlocked(actor.domain, blocked),
  }));
}

/** Eingehend: fremde Instanzen, die unseren Kanälen folgen. */
export async function listRemoteFollowers(): Promise<RemoteFollower[]> {
  const settings = await getSettings();
  const blocked = settings.federationBlockedDomains;

  const rows = await db
    .select({
      actor: remoteActors,
      channelId: channels.id,
      channelHandle: channels.handle,
      channelName: channels.name,
      createdAt: channelFollowers.createdAt,
    })
    .from(channelFollowers)
    .innerJoin(remoteActors, eq(channelFollowers.remoteActorId, remoteActors.id))
    .innerJoin(channels, eq(channelFollowers.channelId, channels.id))
    .orderBy(desc(channelFollowers.createdAt))
    .all();

  const byActor = new Map<string, RemoteFollower>();
  for (const row of rows) {
    const existing = byActor.get(row.actor.id);
    const channel = { id: row.channelId, handle: row.channelHandle, name: row.channelName };
    if (existing) {
      existing.channels.push(channel);
      continue;
    }
    byActor.set(row.actor.id, {
      remoteActorId: row.actor.id,
      handle: row.actor.handle,
      domain: row.actor.domain,
      name: row.actor.name || row.actor.handle,
      avatarUrl: row.actor.avatarUrl,
      channels: [channel],
      createdAt: row.createdAt,
      domainBlocked: matchesBlocked(row.actor.domain, blocked),
    });
  }
  return [...byActor.values()];
}

/**
 * Eine fremde Quelle vollständig entfernen. Anders als das Abbestellen eines
 * einzelnen Nutzers räumt das ALLES ab: gespiegelte Videos samt Reaktionen und
 * Kommentaren, die Abos aller lokalen Nutzer, eingehende Follows auf unsere
 * Kanäle und den Actor selbst.
 *
 * Vorher geht ein `Undo Follow` an die Gegenseite — sonst schickt sie weiter
 * Announces, und der nächste Inbox-Treffer würde den Actor gleich wieder
 * anlegen. Zustellfehler werden geschluckt: Eine abgeschaltete Instanz darf das
 * Aufräumen nicht blockieren.
 */
export async function removeRemoteSource(
  remoteActorId: string,
  log?: FastifyBaseLogger,
): Promise<{ handle: string; domain: string }> {
  const actor = await db
    .select()
    .from(remoteActors)
    .where(eq(remoteActors.id, remoteActorId))
    .get();
  if (!actor) throw new ApiError(404, 'NOT_FOUND', 'Diese Fediverse-Quelle ist nicht bekannt.');

  const hadFollow = await db
    .select({ id: follows.id })
    .from(follows)
    .where(eq(follows.remoteActorId, remoteActorId))
    .get();
  if (hadFollow) {
    try {
      await deliver(
        {
          inboxUrl: actor.inboxUrl,
          activity: {
            '@context': 'https://www.w3.org/ns/activitystreams',
            id: `${instanceActorUri()}/follows/${actor.id}/undo`,
            type: 'Undo',
            actor: instanceActorUri(),
            object: {
              id: `${instanceActorUri()}/follows/${actor.id}`,
              type: 'Follow',
              actor: instanceActorUri(),
              object: actor.uri,
            },
          },
          signAs: { type: 'instance' },
        },
        log,
      );
    } catch (err) {
      log?.warn({ err, handle: actor.handle }, 'Undo-Follow beim Entfernen nicht zustellbar');
    }
  }

  // Reaktionen/Kommentare hängen an remote_videos; explizit löschen, weil die
  // Testumgebung ohne Fremdschlüssel-Erzwingung läuft.
  const videoIds = (
    await db
      .select({ id: remoteVideos.id })
      .from(remoteVideos)
      .where(eq(remoteVideos.remoteActorId, remoteActorId))
      .all()
  ).map((v) => v.id);
  if (videoIds.length > 0) {
    await db
      .delete(remoteVideoReactions)
      .where(inArray(remoteVideoReactions.remoteVideoId, videoIds));
    await db.delete(remoteComments).where(inArray(remoteComments.remoteVideoId, videoIds));
  }
  await db.delete(remoteVideos).where(eq(remoteVideos.remoteActorId, remoteActorId));
  await db.delete(follows).where(eq(follows.remoteActorId, remoteActorId));
  await db.delete(channelFollowers).where(eq(channelFollowers.remoteActorId, remoteActorId));
  await db.delete(remoteActors).where(eq(remoteActors.id, remoteActorId));

  return { handle: actor.handle, domain: actor.domain };
}

/**
 * Nur die eingehende Verbindung kappen: die fremde Instanz folgt unseren
 * Kanälen nicht mehr. Ihre Videos und unsere Abos bleiben, das ist also die
 * mildere Variante von `removeRemoteSource`.
 */
export async function removeRemoteFollower(
  remoteActorId: string,
  channelId?: string,
): Promise<void> {
  await db
    .delete(channelFollowers)
    .where(
      channelId
        ? and(
            eq(channelFollowers.remoteActorId, remoteActorId),
            eq(channelFollowers.channelId, channelId),
          )
        : eq(channelFollowers.remoteActorId, remoteActorId),
    );
}

/**
 * Domain sperren und in einem Zug alles von dort entfernen. Ohne das zweite
 * hätte die Sperre nur Wirkung auf NEUE Kontakte — die bestehenden Kanäle und
 * Videos blieben stehen, was für eine Moderationsaktion nutzlos ist.
 */
export async function blockRemoteDomain(
  domain: string,
  log?: FastifyBaseLogger,
): Promise<{ removed: number }> {
  const needle = domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  if (!needle) throw new ApiError(400, 'INVALID_DOMAIN', 'Keine gültige Domain.');

  const settings = await getSettings();
  const list = settings.federationBlockedDomains;
  if (!list.some((d) => d.trim().toLowerCase() === needle)) {
    await updateSettings({ federationBlockedDomains: [...list, needle] });
  }

  const affected = (await db.select().from(remoteActors).all()).filter((a) =>
    matchesBlocked(a.domain, [needle]),
  );
  for (const actor of affected) await removeRemoteSource(actor.id, log);
  return { removed: affected.length };
}

/** Domain-Sperre aufheben (entfernt nichts wieder — Quellen kommen von selbst zurück). */
export async function unblockRemoteDomain(domain: string): Promise<void> {
  const needle = domain.trim().toLowerCase();
  const settings = await getSettings();
  await updateSettings({
    federationBlockedDomains: settings.federationBlockedDomains.filter(
      (d) => d.trim().toLowerCase() !== needle,
    ),
  });
}

/** Kennzahlen für den Kopf der Seite. */
export async function federationOverview(): Promise<{
  sources: number;
  domains: number;
  remoteVideos: number;
  followers: number;
  subscriptions: number;
  blockedDomains: string[];
  federationEnabled: boolean;
}> {
  const settings = await getSettings();
  const actors = await db.select({ domain: remoteActors.domain }).from(remoteActors).all();
  const videos = await db.select({ n: count() }).from(remoteVideos).get();
  const followers = await db.select({ n: count() }).from(channelFollowers).get();
  const subs = await db
    .select({ n: count() })
    .from(follows)
    .where(sql`${follows.remoteActorId} is not null`)
    .get();
  return {
    sources: actors.length,
    domains: new Set(actors.map((a) => a.domain)).size,
    remoteVideos: videos?.n ?? 0,
    followers: followers?.n ?? 0,
    subscriptions: subs?.n ?? 0,
    blockedDomains: settings.federationBlockedDomains,
    federationEnabled: settings.federationEnabled,
  };
}

/** Lokale Abonnenten einer Quelle (für die Detail-Anzeige „wer folgt dem?"). */
export async function remoteSourceSubscribers(
  remoteActorId: string,
): Promise<{ id: string; displayName: string; email: string }[]> {
  return db
    .select({ id: users.id, displayName: users.displayName, email: users.email })
    .from(follows)
    .innerJoin(users, eq(follows.userId, users.id))
    .where(eq(follows.remoteActorId, remoteActorId))
    .all();
}
