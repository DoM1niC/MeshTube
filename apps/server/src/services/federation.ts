import { and, desc, eq, isNotNull, lt } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import { db } from '../db/index.js';
import { channelFollowers, channels, follows, remoteActors, remoteVideos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import {
  buildVideoObject,
  channelActorUri,
  ensureChannelKeys,
  ensureInstanceKeys,
  fetchApObject,
  instanceActorUri,
  PUBLIC_AUDIENCE,
  signedFetch,
} from './activitypub.js';
import { findChannelByHandle, type DbChannel } from './channels.js';
import { getSettings } from './settings.js';
import type { DbVideo } from './videos.js';

export type DbRemoteActor = typeof remoteActors.$inferSelect;
export type DbRemoteVideo = typeof remoteVideos.$inferSelect;

type ApObject = Record<string, unknown>;

// ── Domain-Sperren ───────────────────────────────────────────────────

export async function isDomainBlocked(domain: string): Promise<boolean> {
  const settings = await getSettings();
  if (!settings.federationEnabled) return true;
  return settings.federationBlockedDomains.some(
    (blocked) => domain === blocked || domain.endsWith(`.${blocked}`),
  );
}

// ── Remote-Actors ────────────────────────────────────────────────────

interface RemoteActorDoc {
  id: string;
  type?: string;
  preferredUsername?: string;
  name?: string;
  inbox?: string;
  endpoints?: { sharedInbox?: string };
  publicKey?: { publicKeyPem?: string };
  icon?: { url?: string } | Array<{ url?: string }>;
}

function actorAvatar(doc: RemoteActorDoc): string | null {
  const icon = Array.isArray(doc.icon) ? doc.icon[0] : doc.icon;
  return icon?.url ?? null;
}

export async function upsertRemoteActor(uri: string): Promise<DbRemoteActor | null> {
  const domain = new URL(uri).host;
  if (await isDomainBlocked(domain)) return null;

  const existing = await db.select().from(remoteActors).where(eq(remoteActors.uri, uri)).get();
  // Cache: nur alle 24 h neu laden
  if (existing && existing.lastFetchedAt && Date.now() - existing.lastFetchedAt < 86_400_000) {
    return existing;
  }

  const doc = await fetchApObject<RemoteActorDoc>(uri);
  if (!doc?.id || !doc.inbox) return existing ?? null;

  const values = {
    uri: doc.id,
    type: doc.type ?? 'Group',
    handle: `${doc.preferredUsername ?? 'unbekannt'}@${domain}`,
    domain,
    name: doc.name ?? doc.preferredUsername ?? '',
    inboxUrl: doc.inbox,
    sharedInboxUrl: doc.endpoints?.sharedInbox ?? null,
    publicKeyPem: doc.publicKey?.publicKeyPem ?? null,
    avatarUrl: actorAvatar(doc),
    lastFetchedAt: Date.now(),
  };

  if (existing) {
    await db.update(remoteActors).set(values).where(eq(remoteActors.id, existing.id));
    return (await db.select().from(remoteActors).where(eq(remoteActors.id, existing.id)).get())!;
  }
  const id = uuidv7();
  await db.insert(remoteActors).values({ id, createdAt: Date.now(), ...values });
  return (await db.select().from(remoteActors).where(eq(remoteActors.id, id)).get())!;
}

// Public Key eines Actors für die Signatur-Prüfung (keyId → Actor-URI)
export async function resolveActorPublicKey(keyId: string): Promise<string | null> {
  const actorUri = keyId.split('#')[0]!;
  const actor = await upsertRemoteActor(actorUri);
  return actor?.publicKeyPem ?? null;
}

// ── Zustellung ───────────────────────────────────────────────────────

export interface DeliveryJob {
  inboxUrl: string;
  activity: ApObject;
  // Signatur: Kanal-Actor oder Instanz-Actor
  signAs: { type: 'channel'; channelId: string } | { type: 'instance' };
}

// Direkte Zustellung (vom Queue-Worker oder im Test synchron aufgerufen)
export async function deliverNow(job: DeliveryJob, log?: FastifyBaseLogger): Promise<void> {
  if (await isDomainBlocked(new URL(job.inboxUrl).host)) return;

  let keyId: string;
  let privateKeyPem: string;
  if (job.signAs.type === 'channel') {
    const channel = await db
      .select()
      .from(channels)
      .where(eq(channels.id, job.signAs.channelId))
      .get();
    if (!channel) return;
    const keys = await ensureChannelKeys(channel);
    keyId = `${channelActorUri(channel.handle)}#main-key`;
    privateKeyPem = keys.privateKeyPem;
  } else {
    const keys = await ensureInstanceKeys();
    keyId = `${instanceActorUri()}#main-key`;
    privateKeyPem = keys.privateKeyPem;
  }

  const res = await signedFetch(job.inboxUrl, {
    method: 'POST',
    body: job.activity,
    keyId,
    privateKeyPem,
  });
  if (!res.ok && res.status !== 202) {
    log?.warn({ inbox: job.inboxUrl, status: res.status }, 'AP-Zustellung fehlgeschlagen');
    throw new Error(`Zustellung an ${job.inboxUrl} → HTTP ${res.status}`);
  }
}

// Über die Queue zustellen (Fallback: direkt), Fehler nie propagieren
type EnqueueDelivery = (job: DeliveryJob) => Promise<void>;
let enqueueDelivery: EnqueueDelivery | null = null;
export function setDeliveryEnqueuer(fn: EnqueueDelivery | null): void {
  enqueueDelivery = fn;
}

async function deliver(job: DeliveryJob, log?: FastifyBaseLogger): Promise<void> {
  try {
    if (enqueueDelivery) await enqueueDelivery(job);
    else await deliverNow(job, log);
  } catch (err) {
    log?.warn({ err, inbox: job.inboxUrl }, 'AP-Zustellung nicht möglich');
  }
}

// ── Follower lokaler Kanäle ─────────────────────────────────────────

export async function addChannelFollower(
  channel: DbChannel,
  remoteActor: DbRemoteActor,
): Promise<void> {
  await db
    .insert(channelFollowers)
    .values({ channelId: channel.id, remoteActorId: remoteActor.id, createdAt: Date.now() })
    .onConflictDoNothing();
}

export async function removeChannelFollower(
  channelId: string,
  remoteActorUri: string,
): Promise<void> {
  const actor = await db
    .select()
    .from(remoteActors)
    .where(eq(remoteActors.uri, remoteActorUri))
    .get();
  if (!actor) return;
  await db
    .delete(channelFollowers)
    .where(
      and(eq(channelFollowers.channelId, channelId), eq(channelFollowers.remoteActorId, actor.id)),
    );
}

async function followerInboxes(channelId: string): Promise<string[]> {
  const rows = await db
    .select({ inbox: remoteActors.inboxUrl, shared: remoteActors.sharedInboxUrl })
    .from(channelFollowers)
    .innerJoin(remoteActors, eq(channelFollowers.remoteActorId, remoteActors.id))
    .where(eq(channelFollowers.channelId, channelId))
    .all();
  // Shared Inbox bevorzugen und deduplizieren
  return [...new Set(rows.map((r) => r.shared ?? r.inbox))];
}

// ── Video-Föderation (ausgehend) ─────────────────────────────────────

export async function federateVideo(
  video: DbVideo,
  channel: DbChannel,
  type: 'Create' | 'Update',
  log?: FastifyBaseLogger,
): Promise<void> {
  const settings = await getSettings();
  if (!settings.federationEnabled) return;
  // Nur öffentliche, fertige Videos werden föderiert
  if (video.visibility !== 'public' || video.status !== 'ready') return;
  if (video.publishedAt !== null && video.publishedAt > Date.now()) return;
  // Gesperrte Kanäle föderieren nicht
  if (channel.bannedAt !== null) return;

  const actorUri = channelActorUri(channel.handle);
  const activity: ApObject = {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${actorUri}/videos/${video.id}/${type.toLowerCase()}/${Date.now()}`,
    type,
    actor: actorUri,
    to: [PUBLIC_AUDIENCE],
    cc: [`${actorUri}/followers`],
    object: buildVideoObject(video, channel),
  };
  for (const inbox of await followerInboxes(channel.id)) {
    await deliver(
      { inboxUrl: inbox, activity, signAs: { type: 'channel', channelId: channel.id } },
      log,
    );
  }
}

export async function federateVideoDelete(
  videoId: string,
  channel: DbChannel,
  log?: FastifyBaseLogger,
): Promise<void> {
  const settings = await getSettings();
  if (!settings.federationEnabled) return;
  const actorUri = channelActorUri(channel.handle);
  const activity: ApObject = {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${actorUri}/videos/${videoId}/delete/${Date.now()}`,
    type: 'Delete',
    actor: actorUri,
    to: [PUBLIC_AUDIENCE],
    object: `${actorUri.replace(/\/ap\/channels\/.*$/, '')}/ap/videos/${videoId}`,
  };
  for (const inbox of await followerInboxes(channel.id)) {
    await deliver(
      { inboxUrl: inbox, activity, signAs: { type: 'channel', channelId: channel.id } },
      log,
    );
  }
}

// ── Remote-Videos (eingehend) ────────────────────────────────────────

interface RemoteVideoDoc {
  id?: string;
  type?: string;
  name?: string;
  content?: string | null;
  duration?: string;
  published?: string;
  attributedTo?: Array<{ type?: string; id?: string }> | { id?: string };
  icon?: Array<{ url?: string }> | { url?: string };
  url?: Array<{ type?: string; mediaType?: string; href?: string }>;
}

function parseDuration(value: string | undefined): number | null {
  const match = value?.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

export async function upsertRemoteVideo(
  doc: RemoteVideoDoc,
  fromActor: DbRemoteActor,
): Promise<void> {
  if (!doc.id || doc.type !== 'Video' || !doc.name) return;

  const urls = doc.url ?? [];
  const hls = urls.find((u) => u.mediaType === 'application/x-mpegURL')?.href ?? null;
  const watch = urls.find((u) => u.mediaType === 'text/html')?.href ?? doc.id;
  const icons = Array.isArray(doc.icon) ? doc.icon : doc.icon ? [doc.icon] : [];

  const values = {
    remoteActorId: fromActor.id,
    uri: doc.id,
    title: doc.name.slice(0, 200),
    description: (doc.content ?? '').slice(0, 5000),
    durationSeconds: parseDuration(doc.duration),
    thumbnailUrl: icons[0]?.url ?? null,
    hlsUrl: hls,
    watchUrl: watch,
    publishedAt: doc.published ? Date.parse(doc.published) || null : null,
  };

  const existing = await db.select().from(remoteVideos).where(eq(remoteVideos.uri, doc.id)).get();
  if (existing) {
    await db.update(remoteVideos).set(values).where(eq(remoteVideos.id, existing.id));
  } else {
    await db.insert(remoteVideos).values({ id: uuidv7(), createdAt: Date.now(), ...values });
  }
}

// ── Inbox-Verarbeitung ───────────────────────────────────────────────

export async function handleInboxActivity(
  activity: ApObject,
  log: FastifyBaseLogger,
): Promise<void> {
  const type = activity.type as string;
  const actorUri =
    typeof activity.actor === 'string'
      ? activity.actor
      : ((activity.actor as ApObject | undefined)?.id as string | undefined);
  if (!actorUri) return;

  switch (type) {
    case 'Follow': {
      const targetUri = activity.object as string;
      const handle = targetUri.split('/ap/channels/')[1];
      if (!handle) return;
      const channel = await findChannelByHandle(handle);
      if (!channel) return;
      const remote = await upsertRemoteActor(actorUri);
      if (!remote) return;
      await addChannelFollower(channel, remote);
      // Accept zurücksenden
      const accept: ApObject = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${channelActorUri(channel.handle)}/accepts/${Date.now()}`,
        type: 'Accept',
        actor: channelActorUri(channel.handle),
        object: activity,
      };
      await deliver(
        {
          inboxUrl: remote.inboxUrl,
          activity: accept,
          signAs: { type: 'channel', channelId: channel.id },
        },
        log,
      );
      log.info({ follower: remote.handle, channel: channel.handle }, 'Neuer Remote-Follower');
      break;
    }

    case 'Undo': {
      const object = activity.object as ApObject | undefined;
      if (object?.type === 'Follow') {
        const targetUri = object.object as string;
        const handle = targetUri?.split('/ap/channels/')[1];
        const channel = handle ? await findChannelByHandle(handle) : undefined;
        if (channel) await removeChannelFollower(channel.id, actorUri);
      }
      break;
    }

    case 'Accept': {
      // Bestätigung eines ausgehenden Follows (Instanz-Actor)
      const object = activity.object as ApObject | undefined;
      if (object?.type === 'Follow') {
        const remote = await db
          .select()
          .from(remoteActors)
          .where(eq(remoteActors.uri, actorUri))
          .get();
        if (remote) {
          await db
            .update(follows)
            .set({ accepted: true })
            .where(eq(follows.remoteActorId, remote.id));
        }
      }
      break;
    }

    case 'Create':
    case 'Update':
    case 'Announce': {
      const remote = await upsertRemoteActor(actorUri);
      if (!remote) return;
      // Nur Inhalte von Actors verarbeiten, denen hier jemand folgt
      const followed = await db
        .select({ id: follows.id })
        .from(follows)
        .where(eq(follows.remoteActorId, remote.id))
        .get();
      if (!followed) return;

      let object = activity.object as ApObject | string | undefined;
      if (typeof object === 'string') {
        object = (await fetchApObject(object)) ?? undefined;
      }
      if (object && (object as RemoteVideoDoc).type === 'Video') {
        await upsertRemoteVideo(object as RemoteVideoDoc, remote);
      }
      break;
    }

    case 'Delete': {
      const object = activity.object;
      const uri = typeof object === 'string' ? object : ((object as ApObject)?.id as string);
      if (uri) await db.delete(remoteVideos).where(eq(remoteVideos.uri, uri));
      break;
    }

    default:
      log.debug({ type }, 'Unbehandelte AP-Aktivität');
  }
}

// ── Remote-Kanälen folgen (ausgehend, via Instanz-Actor) ─────────────

// "name@domain" über WebFinger zur Actor-URI auflösen
export async function resolveRemoteHandle(handle: string): Promise<string | null> {
  const cleaned = handle.replace(/^@/, '');
  const [name, domain] = cleaned.split('@');
  if (!name || !domain) return null;
  if (await isDomainBlocked(domain)) return null;
  try {
    const res = await fetch(
      `https://${domain}/.well-known/webfinger?resource=acct:${encodeURIComponent(`${name}@${domain}`)}`,
      {
        headers: { accept: 'application/jrd+json, application/json' },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) return null;
    const jrd = (await res.json()) as {
      links?: Array<{ rel?: string; type?: string; href?: string }>;
    };
    return (
      jrd.links?.find((l) => l.rel === 'self' && l.type?.includes('activity+json'))?.href ?? null
    );
  } catch {
    return null;
  }
}

export async function followRemoteActor(
  userId: string,
  actorUri: string,
  log?: FastifyBaseLogger,
): Promise<DbRemoteActor> {
  const remote = await upsertRemoteActor(actorUri);
  if (!remote) throw new ApiError(404, 'REMOTE_NOT_FOUND', 'Remote-Kanal nicht erreichbar.');

  const existing = await db
    .select()
    .from(follows)
    .where(and(eq(follows.userId, userId), eq(follows.remoteActorId, remote.id)))
    .get();
  if (existing) return remote;

  // Erster lokaler Follower dieses Remote-Actors → Follow der Instanz senden
  const anyFollow = await db
    .select({ id: follows.id })
    .from(follows)
    .where(eq(follows.remoteActorId, remote.id))
    .get();

  await db.insert(follows).values({
    id: uuidv7(),
    userId,
    remoteActorId: remote.id,
    accepted: false,
    createdAt: Date.now(),
  });

  if (!anyFollow) {
    const followActivity: ApObject = {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${instanceActorUri()}/follows/${remote.id}`,
      type: 'Follow',
      actor: instanceActorUri(),
      object: remote.uri,
    };
    await deliver(
      { inboxUrl: remote.inboxUrl, activity: followActivity, signAs: { type: 'instance' } },
      log,
    );
  }
  return remote;
}

export async function unfollowRemoteActor(
  userId: string,
  remoteActorId: string,
  log?: FastifyBaseLogger,
): Promise<void> {
  await db
    .delete(follows)
    .where(and(eq(follows.userId, userId), eq(follows.remoteActorId, remoteActorId)));

  const stillFollowed = await db
    .select({ id: follows.id })
    .from(follows)
    .where(eq(follows.remoteActorId, remoteActorId))
    .get();
  if (stillFollowed) return;

  const remote = await db
    .select()
    .from(remoteActors)
    .where(eq(remoteActors.id, remoteActorId))
    .get();
  if (!remote) return;
  const undo: ApObject = {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${instanceActorUri()}/follows/${remote.id}/undo`,
    type: 'Undo',
    actor: instanceActorUri(),
    object: {
      id: `${instanceActorUri()}/follows/${remote.id}`,
      type: 'Follow',
      actor: instanceActorUri(),
      object: remote.uri,
    },
  };
  await deliver({ inboxUrl: remote.inboxUrl, activity: undo, signAs: { type: 'instance' } }, log);
  // Videos des Actors aufräumen, wenn niemand mehr folgt
  await db.delete(remoteVideos).where(eq(remoteVideos.remoteActorId, remoteActorId));
}

// Alte Remote-Videos gelegentlich aufräumen (Watchdog)
export async function cleanupOldRemoteVideos(): Promise<void> {
  const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
  await db
    .delete(remoteVideos)
    .where(and(isNotNull(remoteVideos.publishedAt), lt(remoteVideos.publishedAt, cutoff)));
}

export async function listChannelFollowerCount(channelId: string): Promise<number> {
  const rows = await db
    .select({ id: channelFollowers.remoteActorId })
    .from(channelFollowers)
    .where(eq(channelFollowers.channelId, channelId))
    .all();
  const local = await db
    .select({ id: follows.id })
    .from(follows)
    .where(eq(follows.channelId, channelId))
    .all();
  return rows.length + local.length;
}

export async function latestRemoteVideos(
  limit = 50,
): Promise<Array<{ video: DbRemoteVideo; actor: DbRemoteActor }>> {
  const rows = await db
    .select({ video: remoteVideos, actor: remoteActors })
    .from(remoteVideos)
    .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
    .orderBy(desc(remoteVideos.publishedAt))
    .limit(limit)
    .all();
  return rows;
}
