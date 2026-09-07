// Interaktionen lokaler Nutzer mit FÖDERIERTEN Videos: Views, Likes/Dislikes
// und Kommentare werden per ActivityPub an die Origin-Instanz gesendet und
// lokal gespiegelt (Toggle-Zustand, Zähler, Kommentar-Cache). Views/Reaktionen
// laufen als Person-Actor des Standard-Kanals (PeerTube dedupliziert pro Actor).
import { and, asc, eq, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import {
  channels,
  remoteActors,
  remoteComments,
  remoteVideoReactions,
  remoteVideos,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { sha256hex } from '../lib/crypto.js';
import { rkey } from '../lib/redisKeys.js';
import {
  accountActorUri,
  baseUrl,
  fetchApObject,
  instanceActorUri,
  PUBLIC_AUDIENCE,
} from './activitypub.js';
import {
  deliver,
  isDomainBlocked,
  upsertRemoteActor,
  type DbRemoteActor,
  type DbRemoteVideo,
} from './federation.js';
import type { PublicComment } from './engagement.js';
import { mediaUrl } from './media.js';
import { resolveRemoteHls } from './remoteMediaHosts.js';
import { trackRemoteInterest } from './interests.js';
import type { DbUser } from './users.js';
import { isFirstView } from './views.js';

type ReactionType = 'like' | 'dislike';

export async function findRemoteVideoWithActor(
  id: string,
): Promise<{ video: DbRemoteVideo; actor: DbRemoteActor }> {
  const row = await db
    .select({ video: remoteVideos, actor: remoteActors })
    .from(remoteVideos)
    .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
    .where(eq(remoteVideos.id, id))
    .get();
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'Video nicht gefunden.');
  return row;
}

export interface RemoteVideoDto {
  id: string;
  uri: string;
  title: string;
  description: string;
  durationSeconds: number | null;
  isShort: boolean;
  sensitive: boolean;
  views: number;
  likesCount: number;
  dislikesCount: number;
  commentsCount: number;
  thumbnailUrl: string | null;
  hlsUrl: string | null;
  /** Andere Auslieferung derselben Quelle (Proxy ⇄ direkt), falls verfügbar */
  hlsFallbackUrl: string | null;
  watchUrl: string;
  publishedAt: number;
  channel: { id: string; handle: string; name: string; avatarUrl: string | null };
}

// Serialisiert ein Remote-Video (+ Origin-Actor) für die Frontend-Karten.
export function toRemoteVideoDto(video: DbRemoteVideo, actor: DbRemoteActor): RemoteVideoDto {
  const hls = resolveRemoteHls(video.hlsUrl);
  return {
    id: video.id,
    uri: video.uri,
    title: video.title,
    description: video.description,
    durationSeconds: video.durationSeconds,
    isShort: video.isShort,
    sensitive: video.sensitive,
    views: video.views,
    likesCount: video.likesCount,
    dislikesCount: video.dislikesCount,
    commentsCount: video.commentsCount,
    thumbnailUrl: video.thumbnailUrl,
    hlsUrl: hls.url,
    hlsFallbackUrl: hls.fallbackUrl,
    // watchUrl ist nullable → auf die AP-URI zurückfallen (immer vorhanden)
    watchUrl: video.watchUrl ?? video.uri,
    // published_at ist nullable — sonst rendert die Karte ein 1970-Datum
    publishedAt: video.publishedAt ?? video.createdAt,
    channel: {
      id: actor.id,
      handle: actor.handle,
      name: actor.name || actor.handle,
      avatarUrl: actor.avatarUrl,
    },
  };
}

// Person-Actor des Nutzers (Standard-Kanal; Fallback: erster Kanal)
async function personActorFor(
  userId: string,
): Promise<{ actorUri: string; channelId: string } | null> {
  const channel =
    (await db
      .select()
      .from(channels)
      .where(and(eq(channels.userId, userId), eq(channels.isDefault, true)))
      .get()) ?? (await db.select().from(channels).where(eq(channels.userId, userId)).get());
  if (!channel) return null;
  return { actorUri: accountActorUri(channel.handle), channelId: channel.id };
}

// ── Views ────────────────────────────────────────────────────────────

// Aufruf zählen (dedupliziert wie lokal) + View-Activity an die Origin senden,
// damit unsere Zuschauer im echten Zähler der Quell-Instanz landen.
export async function registerRemoteView(
  redis: Redis | null,
  remoteVideoId: string,
  viewerKey: string,
  log?: FastifyBaseLogger,
): Promise<void> {
  const { video, actor } = await findRemoteVideoWithActor(remoteVideoId);
  const key = rkey(`rview:${remoteVideoId}:${sha256hex(viewerKey).slice(0, 32)}`);
  if (!(await isFirstView(redis, key))) return;
  await db
    .update(remoteVideos)
    .set({ views: sql`${remoteVideos.views} + 1` })
    .where(eq(remoteVideos.id, remoteVideoId));
  await deliver(
    {
      inboxUrl: actor.inboxUrl,
      activity: {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${instanceActorUri()}/views/${uuidv7()}`,
        type: 'View',
        actor: instanceActorUri(),
        object: video.uri,
      },
      signAs: { type: 'instance' },
    },
    log,
  );
}

// ── Likes / Dislikes ─────────────────────────────────────────────────

export async function getRemoteReaction(
  userId: string,
  remoteVideoId: string,
): Promise<ReactionType | null> {
  const row = await db
    .select({ type: remoteVideoReactions.type })
    .from(remoteVideoReactions)
    .where(
      and(
        eq(remoteVideoReactions.userId, userId),
        eq(remoteVideoReactions.remoteVideoId, remoteVideoId),
      ),
    )
    .get();
  return row?.type ?? null;
}

// Reaktions-URI je (Actor, Video, Art) — bewusst STABIL statt zufällig:
// PeerTube legt sie als `AccountVideoRate.url` ab und findet die Reaktion beim
// Zurücknehmen darüber wieder (`loadByAccountAndVideoOrUrl`). Mit einer neuen
// Zufalls-ID je Klick nennt das Undo eine URI, die drüben nie existiert hat.
function reactionActivityId(actorUri: string, type: 'Like' | 'Dislike', objectUri: string): string {
  return `${actorUri}/${type.toLowerCase()}s/${sha256hex(objectUri).slice(0, 32)}`;
}

function reactionActivity(
  type: 'Like' | 'Dislike',
  actorUri: string,
  objectUri: string,
): Record<string, unknown> {
  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: reactionActivityId(actorUri, type, objectUri),
    type,
    actor: actorUri,
    object: objectUri,
  };
}

// Toggle-Semantik wie lokal: gleiche Reaktion erneut = zurücknehmen (Undo an
// die Origin), Wechsel = Undo der alten + neue Activity.
export async function setRemoteReaction(
  user: DbUser,
  remoteVideoId: string,
  type: ReactionType,
  log?: FastifyBaseLogger,
): Promise<{ likesCount: number; dislikesCount: number; myReaction: ReactionType | null }> {
  const { video, actor } = await findRemoteVideoWithActor(remoteVideoId);
  const person = await personActorFor(user.id);
  if (!person) throw new ApiError(400, 'NO_CHANNEL', 'Kein Kanal für dieses Konto.');

  const current = await getRemoteReaction(user.id, remoteVideoId);
  const sendUndo = (undoType: 'Like' | 'Dislike') =>
    deliver(
      {
        inboxUrl: actor.inboxUrl,
        activity: {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${person.actorUri}/undos/${uuidv7()}`,
          type: 'Undo',
          actor: person.actorUri,
          // Das eingebettete Objekt braucht eine gültige AP-URL als `id`:
          // PeerTubes `isUndoActivityValid` reicht es an `isBaseActivityValid`
          // weiter, und ohne id fällt die GANZE Undo-Activity im Inbox-Filter
          // (inboxController → `activities.filter(isActivityValid)`) weg —
          // beantwortet mit 204, also für uns nicht von Erfolg zu unterscheiden.
          object: {
            id: reactionActivityId(person.actorUri, undoType, video.uri),
            type: undoType,
            actor: person.actorUri,
            object: video.uri,
          },
        },
        signAs: { type: 'account', channelId: person.channelId },
      },
      log,
    );
  let myReaction: ReactionType | null;
  const deltas = { like: 0, dislike: 0 };
  if (current === type) {
    // zurücknehmen
    await db
      .delete(remoteVideoReactions)
      .where(
        and(
          eq(remoteVideoReactions.userId, user.id),
          eq(remoteVideoReactions.remoteVideoId, remoteVideoId),
        ),
      );
    deltas[type] -= 1;
    await sendUndo(type === 'like' ? 'Like' : 'Dislike');
    myReaction = null;
  } else {
    if (current) {
      deltas[current] -= 1;
      await sendUndo(current === 'like' ? 'Like' : 'Dislike');
    }
    await db
      .insert(remoteVideoReactions)
      .values({ userId: user.id, remoteVideoId, type, createdAt: Date.now() })
      .onConflictDoUpdate({
        target: [remoteVideoReactions.userId, remoteVideoReactions.remoteVideoId],
        set: { type, createdAt: Date.now() },
      });
    deltas[type] += 1;
    await deliver(
      {
        inboxUrl: actor.inboxUrl,
        activity: reactionActivity(
          type === 'like' ? 'Like' : 'Dislike',
          person.actorUri,
          video.uri,
        ),
        signAs: { type: 'account', channelId: person.channelId },
      },
      log,
    );
    myReaction = type;
  }

  await db
    .update(remoteVideos)
    .set({
      likesCount: sql`max(0, ${remoteVideos.likesCount} + ${deltas.like})`,
      dislikesCount: sql`max(0, ${remoteVideos.dislikesCount} + ${deltas.dislike})`,
    })
    .where(eq(remoteVideos.id, remoteVideoId));
  const updated = await db
    .select({ likesCount: remoteVideos.likesCount, dislikesCount: remoteVideos.dislikesCount })
    .from(remoteVideos)
    .where(eq(remoteVideos.id, remoteVideoId))
    .get();
  // Ins Interessenprofil buchen — wie bei lokalen Videos, nur eben auf den
  // fremden Actor. Seit der Swipe-Feed föderierte Shorts mitrankt, ist das die
  // stärkste Rückmeldung, die er von dort überhaupt bekommt.
  if (myReaction === 'like') trackRemoteInterest(user.id, remoteVideoId, 'like');
  else if (myReaction === 'dislike') trackRemoteInterest(user.id, remoteVideoId, 'dislike');
  return {
    likesCount: updated?.likesCount ?? 0,
    dislikesCount: updated?.dislikesCount ?? 0,
    myReaction,
  };
}

// ── Kommentare ───────────────────────────────────────────────────────

// PeerTube-Kommentare kommen als HTML — auf Klartext reduzieren.
function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface ApNote {
  id?: string;
  type?: string;
  content?: string;
  attributedTo?: string | { id?: string };
  inReplyTo?: string;
  published?: string;
}

interface ApCollection {
  type?: string;
  totalItems?: number;
  first?: string | ApCollectionPage;
}
interface ApCollectionPage {
  orderedItems?: Array<string | ApNote>;
  items?: Array<string | ApNote>;
  next?: string;
}

const COMMENT_SYNC_TTL_MS = 60_000;
const commentSyncAt = new Map<string, number>();
const MAX_SYNC_COMMENTS = 40;

// Kommentare der Origin in den lokalen Cache holen (best effort, gedrosselt).
async function syncRemoteComments(video: DbRemoteVideo, log?: FastifyBaseLogger): Promise<void> {
  const now = Date.now();
  if (now - (commentSyncAt.get(video.id) ?? 0) < COMMENT_SYNC_TTL_MS) return;
  commentSyncAt.set(video.id, now);

  let docHost: string;
  try {
    docHost = new URL(video.uri).host;
  } catch {
    return;
  }
  const sameHost = (u: string | undefined): u is string => {
    if (!u) return false;
    try {
      return new URL(u).host === docHost;
    } catch {
      return false;
    }
  };
  // Kommentar-Notes liegen im Fediverse auf der Instanz des AUTORS (Mastodon,
  // andere PeerTubes, …) — Cross-Host ist hier der Normalfall. Erlaubt sind
  // der Video-Host selbst sowie fremde Hosts nur über https und nur, wenn die
  // Domain nicht auf der Admin-Blockliste steht.
  const noteFetchAllowed = async (u: string): Promise<boolean> => {
    try {
      const url = new URL(u);
      if (url.host === docHost) return true;
      if (url.protocol !== 'https:') return false;
      return !(await isDomainBlocked(url.host));
    } catch {
      return false;
    }
  };

  try {
    const doc = await fetchApObject<{
      comments?: string | ApCollection;
      views?: number;
      likesCount?: number;
      dislikesCount?: number;
      commentsCount?: number;
    }>(video.uri);
    // Das Video-Dokument liegt jetzt ohnehin vor — Zähler gleich mitnehmen,
    // damit Likes/Aufrufe zur geöffneten Kommentarliste passen.
    const freshCounts = {
      ...(typeof doc?.views === 'number' ? { views: Math.max(0, Math.floor(doc.views)) } : {}),
      ...(typeof doc?.likesCount === 'number'
        ? { likesCount: Math.max(0, Math.floor(doc.likesCount)) }
        : {}),
      ...(typeof doc?.dislikesCount === 'number'
        ? { dislikesCount: Math.max(0, Math.floor(doc.dislikesCount)) }
        : {}),
      ...(typeof doc?.commentsCount === 'number'
        ? { commentsCount: Math.max(0, Math.floor(doc.commentsCount)) }
        : {}),
    };
    if (Object.keys(freshCounts).length > 0) {
      await db.update(remoteVideos).set(freshCounts).where(eq(remoteVideos.id, video.id));
    }
    const commentsField = doc?.comments;
    const collection =
      typeof commentsField === 'string'
        ? sameHost(commentsField)
          ? await fetchApObject<ApCollection>(commentsField)
          : null
        : (commentsField ?? null);
    if (!collection) return;
    const first =
      typeof collection.first === 'string'
        ? sameHost(collection.first)
          ? await fetchApObject<ApCollectionPage>(collection.first)
          : null
        : (collection.first ?? null);
    if (!first) return;
    const allItems = first.orderedItems ?? first.items ?? [];
    const rawItems = allItems.slice(0, MAX_SYNC_COMMENTS);
    // Nur wenn die erste Seite die GANZE Collection ist, wissen wir sicher,
    // welche Kommentare drüben verschwunden sind (siehe Aufräumen unten).
    const complete = !first.next && allItems.length <= MAX_SYNC_COMMENTS;
    // URI-Items parallel dereferenzieren (ein toter Host killt nur SEINE Note)
    const notes = await Promise.all(
      rawItems.map(async (item): Promise<ApNote | null> => {
        if (typeof item !== 'string') return item;
        if (!(await noteFetchAllowed(item))) return null;
        return fetchApObject<ApNote>(item).catch(() => null);
      }),
    );

    // URI→lokale ID (für Threading auf eine Ebene)
    const known = new Map(
      (
        await db
          .select({
            id: remoteComments.id,
            uri: remoteComments.uri,
            parentId: remoteComments.parentId,
            userId: remoteComments.userId,
            text: remoteComments.text,
          })
          .from(remoteComments)
          .where(eq(remoteComments.remoteVideoId, video.id))
          .all()
      ).map((c) => [c.uri, c]),
    );

    for (const note of notes) {
      if (!note?.id || (note.type && note.type !== 'Note') || !note.content) continue;
      const existing = known.get(note.id);
      if (existing) {
        // An der Quelle bearbeitet → Text nachziehen (eigene Kommentare nicht,
        // die pflegen wir selbst).
        const text = stripHtml(note.content).slice(0, 5000);
        if (existing.userId === null && text && text !== existing.text) {
          await db.update(remoteComments).set({ text }).where(eq(remoteComments.id, existing.id));
          existing.text = text;
        }
        continue;
      }
      const authorUri =
        typeof note.attributedTo === 'string' ? note.attributedTo : note.attributedTo?.id;
      const authorActor = authorUri ? await upsertRemoteActor(authorUri).catch(() => null) : null;
      // parent: eine Ebene — Antworten auf Antworten hängen an deren Top-Level-Parent
      let parentId: string | null = null;
      if (note.inReplyTo && note.inReplyTo !== video.uri) {
        const parent = known.get(note.inReplyTo);
        if (parent) parentId = parent.parentId ?? parent.id;
      }
      const id = uuidv7();
      await db
        .insert(remoteComments)
        .values({
          id,
          remoteVideoId: video.id,
          uri: note.id,
          parentId,
          remoteActorId: authorActor?.id ?? null,
          authorName:
            authorActor?.name || authorActor?.handle || authorUri?.split('/').pop() || 'Unbekannt',
          text: stripHtml(note.content).slice(0, 5000),
          publishedAt: note.published ? Date.parse(note.published) || Date.now() : Date.now(),
          createdAt: Date.now(),
        })
        .onConflictDoNothing();
      known.set(note.id, {
        id,
        uri: note.id,
        parentId,
        userId: null,
        text: stripHtml(note.content).slice(0, 5000),
      });
    }

    // An der Quelle gelöschte Kommentare hier ebenfalls entfernen — aber nur,
    // wenn wir die VOLLSTÄNDIGE Collection gesehen haben (bei Paginierung
    // würde sonst alles außerhalb der ersten Seite verschwinden). Eigene
    // Kommentare bleiben immer: die Origin hat sie eventuell noch gar nicht
    // verarbeitet.
    if (complete) {
      const seen = new Set(notes.filter((n): n is ApNote => Boolean(n?.id)).map((n) => n.id!));
      const stale = [...known.values()].filter((c) => c.userId === null && !seen.has(c.uri));
      for (const c of stale) {
        await db
          .delete(remoteComments)
          .where(or(eq(remoteComments.id, c.id), eq(remoteComments.parentId, c.id)));
      }
    }
  } catch (err) {
    log?.warn({ err, video: video.uri }, 'Remote-Kommentare konnten nicht geladen werden');
  }
}

interface CommentRow {
  comment: typeof remoteComments.$inferSelect;
  authorAvatar: string | null;
  localName: string | null;
  localAvatar: string | null;
}

// local=true ⇒ von einem Nutzer DIESER Instanz geschrieben (nur solche sind
// hier löschbar — die UI blendet den Löschen-Button entsprechend ein/aus).
export type RemotePublicComment = Omit<PublicComment, 'replies'> & {
  local: boolean;
  replies?: RemotePublicComment[];
};

function toPublicRemoteComment(
  row: CommentRow,
  replies: RemotePublicComment[] = [],
): RemotePublicComment {
  const c = row.comment;
  return {
    id: c.id,
    text: c.text,
    createdAt: c.publishedAt,
    editedAt: null,
    parentId: c.parentId,
    // Kommentar-Reaktionen gibt es nur lokal — für föderierte Threads neutral
    likes: 0,
    dislikes: 0,
    myReaction: null,
    local: c.userId !== null,
    author: {
      id: c.userId ?? c.remoteActorId ?? 'remote',
      displayName: row.localName ?? c.authorName ?? 'Unbekannt',
      avatarUrl: row.localAvatar ? mediaUrl(row.localAvatar) : row.authorAvatar,
    },
    replyCount: replies.length,
    replies,
  };
}

export async function listRemoteComments(
  remoteVideoId: string,
  log?: FastifyBaseLogger,
): Promise<{ items: RemotePublicComment[]; nextCursor: number | null; total: number }> {
  const { video } = await findRemoteVideoWithActor(remoteVideoId);
  await syncRemoteComments(video, log);

  const rows = await db
    .select({
      comment: remoteComments,
      authorAvatar: remoteActors.avatarUrl,
      localName: sql<
        string | null
      >`(select display_name from users where users.id = ${remoteComments.userId})`,
      localAvatar: sql<
        string | null
      >`(select avatar_path from users where users.id = ${remoteComments.userId})`,
    })
    .from(remoteComments)
    .leftJoin(remoteActors, eq(remoteComments.remoteActorId, remoteActors.id))
    .where(eq(remoteComments.remoteVideoId, remoteVideoId))
    .orderBy(asc(remoteComments.publishedAt))
    .limit(200)
    .all();

  const byParent = new Map<string, CommentRow[]>();
  const top: CommentRow[] = [];
  for (const row of rows) {
    if (row.comment.parentId) {
      const list = byParent.get(row.comment.parentId) ?? [];
      list.push(row);
      byParent.set(row.comment.parentId, list);
    } else {
      top.push(row);
    }
  }
  // neueste Top-Level zuerst (wie lokal), Antworten chronologisch
  top.reverse();
  const items = top.map((row) =>
    toPublicRemoteComment(
      row,
      (byParent.get(row.comment.id) ?? []).map((r) => toPublicRemoteComment(r)),
    ),
  );
  const total = Math.max(rows.length, video.commentsCount);
  return { items, nextCursor: null, total };
}

export async function createRemoteComment(
  user: DbUser,
  remoteVideoId: string,
  text: string,
  parentId: string | null,
  log?: FastifyBaseLogger,
): Promise<RemotePublicComment> {
  const { video, actor } = await findRemoteVideoWithActor(remoteVideoId);
  const person = await personActorFor(user.id);
  if (!person) throw new ApiError(400, 'NO_CHANNEL', 'Kein Kanal für dieses Konto.');

  // eine Antwort-Ebene: Antwort auf eine Antwort hängt an deren Top-Level-Parent
  let parent: typeof remoteComments.$inferSelect | undefined;
  if (parentId) {
    parent = await db
      .select()
      .from(remoteComments)
      .where(and(eq(remoteComments.id, parentId), eq(remoteComments.remoteVideoId, remoteVideoId)))
      .get();
    if (!parent) throw new ApiError(404, 'NOT_FOUND', 'Kommentar nicht gefunden.');
    if (parent.parentId) {
      parent = await db
        .select()
        .from(remoteComments)
        .where(eq(remoteComments.id, parent.parentId))
        .get();
    }
  }

  const id = uuidv7();
  const noteUri = `${baseUrl()}/ap/comments/${id}`;
  const now = Date.now();
  await db.insert(remoteComments).values({
    id,
    remoteVideoId,
    uri: noteUri,
    parentId: parent?.id ?? null,
    userId: user.id,
    authorName: user.displayName,
    text,
    publishedAt: now,
    createdAt: now,
  });
  await db
    .update(remoteVideos)
    .set({ commentsCount: sql`${remoteVideos.commentsCount} + 1` })
    .where(eq(remoteVideos.id, remoteVideoId));

  await deliver(
    {
      inboxUrl: actor.inboxUrl,
      activity: {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${noteUri}/activity`,
        type: 'Create',
        actor: person.actorUri,
        to: [PUBLIC_AUDIENCE],
        cc: [actor.uri],
        object: {
          id: noteUri,
          type: 'Note',
          url: noteUri,
          content: `<p>${escapeHtml(text)}</p>`,
          inReplyTo: parent?.uri ?? video.uri,
          attributedTo: person.actorUri,
          to: [PUBLIC_AUDIENCE],
          cc: [actor.uri],
          published: new Date(now).toISOString(),
        },
      },
      signAs: { type: 'account', channelId: person.channelId },
    },
    log,
  );

  return toPublicRemoteComment(
    {
      comment: (await db.select().from(remoteComments).where(eq(remoteComments.id, id)).get())!,
      authorAvatar: null,
      localName: user.displayName,
      localAvatar: user.avatarPath,
    },
    [],
  );
}

export async function deleteRemoteComment(
  user: DbUser,
  remoteVideoId: string,
  commentId: string,
  log?: FastifyBaseLogger,
): Promise<void> {
  const { actor } = await findRemoteVideoWithActor(remoteVideoId);
  const comment = await db
    .select()
    .from(remoteComments)
    .where(and(eq(remoteComments.id, commentId), eq(remoteComments.remoteVideoId, remoteVideoId)))
    .get();
  if (!comment) throw new ApiError(404, 'NOT_FOUND', 'Kommentar nicht gefunden.');
  if (comment.userId === null) {
    // gesynchronisierte Origin-Kommentare: eine lokale Löschung würde der
    // nächste Sync sofort wieder überschreiben — Moderation nur an der Quelle.
    throw new ApiError(
      403,
      'REMOTE_COMMENT',
      'Föderierte Kommentare können nur auf der Original-Instanz moderiert werden.',
    );
  }
  if (comment.userId !== user.id && user.role !== 'admin' && user.role !== 'moderator') {
    throw new ApiError(403, 'FORBIDDEN', 'Nur eigene Kommentare löschbar.');
  }

  const removed = await db
    .delete(remoteComments)
    .where(or(eq(remoteComments.id, commentId), eq(remoteComments.parentId, commentId)))
    .returning({ id: remoteComments.id });
  await db
    .update(remoteVideos)
    .set({ commentsCount: sql`max(0, ${remoteVideos.commentsCount} - ${removed.length})` })
    .where(eq(remoteVideos.id, remoteVideoId));

  // Delete-Activity als Person-Actor des AUTORS (nicht des Löschenden) —
  // die Origin akzeptiert Deletes nur vom Besitzer der Note.
  {
    const person = await personActorFor(comment.userId);
    if (person) {
      await deliver(
        {
          inboxUrl: actor.inboxUrl,
          activity: {
            '@context': 'https://www.w3.org/ns/activitystreams',
            id: `${comment.uri}/delete`,
            type: 'Delete',
            actor: person.actorUri,
            object: comment.uri,
          },
          signAs: { type: 'account', channelId: person.channelId },
        },
        log,
      );
    }
  }
}

// AP-Note eines EIGENEN Kommentars (Dereferenzierbarkeit für die Origin)
export async function buildCommentNote(commentId: string): Promise<Record<string, unknown> | null> {
  const comment = await db
    .select()
    .from(remoteComments)
    .where(eq(remoteComments.id, commentId))
    .get();
  if (!comment || comment.userId === null) return null;
  const video = await db
    .select()
    .from(remoteVideos)
    .where(eq(remoteVideos.id, comment.remoteVideoId))
    .get();
  let parentUri: string | null = null;
  if (comment.parentId) {
    const parent = await db
      .select({ uri: remoteComments.uri })
      .from(remoteComments)
      .where(eq(remoteComments.id, comment.parentId))
      .get();
    parentUri = parent?.uri ?? null;
  }
  // Muss dieselbe Validierung bestehen wie die eingebettete Note im Create —
  // PeerTube dereferenziert Notes beim Thread-Auflösen erneut per GET.
  const person = await personActorFor(comment.userId);
  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: comment.uri,
    type: 'Note',
    url: comment.uri,
    content: `<p>${escapeHtml(comment.text)}</p>`,
    inReplyTo: parentUri ?? video?.uri ?? null,
    ...(person ? { attributedTo: person.actorUri } : {}),
    to: [PUBLIC_AUDIENCE],
    published: new Date(comment.publishedAt).toISOString(),
  };
}
