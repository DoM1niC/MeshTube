// Engagement AUF LOKALEN VIDEOS, das über ActivityPub hereinkommt bzw.
// hinausgeht: Likes/Dislikes und Kommentare fremder Instanzen sowie die
// Collections, über die wir unser eigenes Engagement veröffentlichen.
//
// Gegenstück ist `remoteInteractions.ts` (unsere Nutzer interagieren mit
// FREMDEN Videos). Hier ist das Video lokal und der Actor remote.
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { sha256hex } from '../lib/crypto.js';
import {
  channelFollowers,
  channels,
  comments,
  remoteActors,
  videoReactions,
  videoRemoteReactions,
  videos,
} from '../db/schema.js';
import {
  accountActorUri,
  localDomain,
  PUBLIC_AUDIENCE,
  videoCollectionUri,
  videoCommentNoteUri,
  videoObjectUri,
} from './activitypub.js';
import { upsertRemoteActor } from './federation.js';
import type { DbVideo } from './videos.js';

// ── Helfer ───────────────────────────────────────────────────────────

// „…/ap/videos/<id>" → lokales, öffentlich föderiertes Video (sonst null).
// Nicht-öffentliche/nicht-fertige Videos gibt es aus AP-Sicht nicht.
export async function localVideoFromUri(uri: unknown): Promise<DbVideo | null> {
  if (typeof uri !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }
  if (parsed.host !== localDomain()) return null;
  const match = parsed.pathname.match(/^\/ap\/videos\/([0-9a-fA-F-]{36})$/);
  if (!match) return null;
  const video = await db.select().from(videos).where(eq(videos.id, match[1]!)).get();
  if (!video || video.visibility !== 'public' || video.status !== 'ready') return null;
  if (video.publishedAt !== null && video.publishedAt > Date.now()) return null;
  return video;
}

function htmlToText(html: string): string {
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

// Zähler auf dem Video neu berechnen: lokale Reaktionen + föderierte.
export async function refreshVideoReactionCounters(videoId: string): Promise<void> {
  const countLocal = async (type: 'like' | 'dislike') =>
    (
      await db
        .select({ c: sql<number>`count(*)` })
        .from(videoReactions)
        .where(and(eq(videoReactions.videoId, videoId), eq(videoReactions.type, type)))
        .get()
    )?.c ?? 0;
  const countRemote = async (type: 'like' | 'dislike') =>
    (
      await db
        .select({ c: sql<number>`count(*)` })
        .from(videoRemoteReactions)
        .where(and(eq(videoRemoteReactions.videoId, videoId), eq(videoRemoteReactions.type, type)))
        .get()
    )?.c ?? 0;
  await db
    .update(videos)
    .set({
      likesCount: (await countLocal('like')) + (await countRemote('like')),
      dislikesCount: (await countLocal('dislike')) + (await countRemote('dislike')),
    })
    .where(eq(videos.id, videoId));
}

async function refreshVideoCommentCounter(videoId: string): Promise<void> {
  const row = await db
    .select({ c: sql<number>`count(*)` })
    .from(comments)
    .where(eq(comments.videoId, videoId))
    .get();
  await db
    .update(videos)
    .set({ commentsCount: row?.c ?? 0 })
    .where(eq(videos.id, videoId));
}

// ── Eingehend: Likes / Dislikes ──────────────────────────────────────

// Ein Actor hat genau EINE Reaktion je Video (wie lokal). `undo` nimmt sie
// zurück — aber nur, wenn sie zum gemeldeten Typ passt.
export async function applyRemoteVideoReaction(
  actorUri: string,
  objectUri: unknown,
  type: 'like' | 'dislike',
  opts: { undo?: boolean } = {},
  log?: FastifyBaseLogger,
): Promise<boolean> {
  const video = await localVideoFromUri(objectUri);
  if (!video) return false;
  const actor = await upsertRemoteActor(actorUri);
  if (!actor) return false;

  const where = and(
    eq(videoRemoteReactions.videoId, video.id),
    eq(videoRemoteReactions.remoteActorId, actor.id),
  );
  if (opts.undo) {
    const existing = await db.select().from(videoRemoteReactions).where(where).get();
    if (!existing || existing.type !== type) return false;
    await db.delete(videoRemoteReactions).where(where);
  } else {
    await db
      .insert(videoRemoteReactions)
      .values({ videoId: video.id, remoteActorId: actor.id, type, createdAt: Date.now() })
      .onConflictDoUpdate({
        target: [videoRemoteReactions.videoId, videoRemoteReactions.remoteActorId],
        set: { type, createdAt: Date.now() },
      });
  }
  await refreshVideoReactionCounters(video.id);
  log?.info(
    { video: video.id, actor: actor.handle, type, undo: opts.undo === true },
    'Föderierte Video-Reaktion verarbeitet',
  );
  return true;
}

// ── Eingehend: Kommentare ────────────────────────────────────────────

export interface ApNoteDoc {
  id?: string;
  type?: string;
  content?: string;
  attributedTo?: string | { id?: string };
  inReplyTo?: string;
  published?: string;
  updated?: string;
}

const MAX_COMMENT_LENGTH = 5000;

// Note → Kommentar unter einem lokalen Video. inReplyTo zeigt entweder auf das
// Video (Top-Level) oder auf einen bereits bekannten Kommentar (Antwort, eine
// Ebene wie lokal). Zeigt es woanders hin, geht uns die Note nichts an.
export async function applyRemoteVideoComment(
  actorUri: string,
  note: ApNoteDoc,
  log?: FastifyBaseLogger,
): Promise<boolean> {
  if (!note.id || (note.type && note.type !== 'Note') || !note.content) return false;
  const attributed =
    typeof note.attributedTo === 'string' ? note.attributedTo : note.attributedTo?.id;
  // Die Note muss dem signierenden Actor gehören — sonst könnte jede Instanz
  // Kommentare im Namen fremder Konten einstellen.
  if (attributed && attributed !== actorUri) return false;

  let video = await localVideoFromUri(note.inReplyTo);
  let parentId: string | null = null;
  if (!video) {
    const parent = note.inReplyTo
      ? await db.select().from(comments).where(eq(comments.remoteUri, note.inReplyTo)).get()
      : undefined;
    const localParent =
      !parent && note.inReplyTo ? await localCommentFromUri(note.inReplyTo) : undefined;
    const found = parent ?? localParent;
    if (!found) return false;
    video = (await db.select().from(videos).where(eq(videos.id, found.videoId)).get()) ?? null;
    if (!video) return false;
    parentId = found.parentId ?? found.id;
  }

  const actor = await upsertRemoteActor(actorUri);
  if (!actor) return false;

  const text = htmlToText(note.content).slice(0, MAX_COMMENT_LENGTH);
  if (!text) return false;

  const existing = await db.select().from(comments).where(eq(comments.remoteUri, note.id)).get();
  if (existing) {
    // Update derselben Note (Bearbeitung an der Quelle)
    if (existing.text === text) return false;
    await db
      .update(comments)
      .set({ text, editedAt: Date.now() })
      .where(eq(comments.id, existing.id));
    return true;
  }

  const id = uuidv7();
  await db.insert(comments).values({
    id,
    videoId: video.id,
    userId: null,
    remoteActorId: actor.id,
    remoteUri: note.id,
    authorName: actor.name || actor.handle,
    parentId,
    text,
    createdAt: note.published ? Date.parse(note.published) || Date.now() : Date.now(),
  });
  await refreshVideoCommentCounter(video.id);
  log?.info({ video: video.id, actor: actor.handle }, 'Föderierten Kommentar übernommen');

  // Kanal-Inhaber bzw. Parent-Autor benachrichtigen (wie bei lokalen Kommentaren)
  try {
    const { notifyCommentCreated } = await import('./notifications.js');
    await notifyCommentCreated(id);
  } catch {
    /* Benachrichtigungen dürfen die Föderation nie brechen */
  }
  return true;
}

// „…/ap/video-comments/<id>" → lokaler Kommentar (für inReplyTo-Auflösung)
async function localCommentFromUri(uri: string): Promise<typeof comments.$inferSelect | undefined> {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return undefined;
  }
  if (parsed.host !== localDomain()) return undefined;
  const match = parsed.pathname.match(/^\/ap\/video-comments\/([0-9a-fA-F-]{36})$/);
  if (!match) return undefined;
  return db.select().from(comments).where(eq(comments.id, match[1]!)).get();
}

// Delete einer Note: nur der Autor darf seinen eigenen föderierten Kommentar
// (und dessen Antworten) entfernen.
export async function applyRemoteCommentDelete(
  actorUri: string,
  objectUri: unknown,
): Promise<boolean> {
  if (typeof objectUri !== 'string') return false;
  const comment = await db.select().from(comments).where(eq(comments.remoteUri, objectUri)).get();
  if (!comment || comment.remoteActorId === null) return false;
  const actor = await db.select().from(remoteActors).where(eq(remoteActors.uri, actorUri)).get();
  if (!actor || actor.id !== comment.remoteActorId) return false;

  await db.delete(comments).where(eq(comments.parentId, comment.id));
  await db.delete(comments).where(eq(comments.id, comment.id));
  await refreshVideoCommentCounter(comment.videoId);
  return true;
}

// ── Eingehend: Views ─────────────────────────────────────────────────

// Andere Instanzen melden Aufrufe ihrer Zuschauer als View-Activity. Ohne
// Dedup-Möglichkeit (wir sehen den Zuschauer nicht) zählen wir pro Activity
// einen Aufruf — die sendende Instanz dedupliziert bereits selbst.
export async function applyRemoteVideoView(objectUri: unknown): Promise<boolean> {
  const video = await localVideoFromUri(objectUri);
  if (!video) return false;
  await db
    .update(videos)
    .set({ views: sql`${videos.views} + 1` })
    .where(eq(videos.id, video.id));
  return true;
}

// ── Ausgehend: Collections & Notes ───────────────────────────────────

// Actor-URI eines Kommentar-Autors: lokale Nutzer sprechen über den
// Person-Actor ihres Standard-Kanals (wie in remoteInteractions.ts).
async function commentAuthorActorUri(comment: {
  userId: string | null;
  remoteActorId: string | null;
}): Promise<string | null> {
  if (comment.remoteActorId) {
    const actor = await db
      .select({ uri: remoteActors.uri })
      .from(remoteActors)
      .where(eq(remoteActors.id, comment.remoteActorId))
      .get();
    return actor?.uri ?? null;
  }
  if (!comment.userId) return null;
  const channel =
    (await db
      .select({ handle: channels.handle })
      .from(channels)
      .where(and(eq(channels.userId, comment.userId), eq(channels.isDefault, true)))
      .get()) ??
    (await db
      .select({ handle: channels.handle })
      .from(channels)
      .where(eq(channels.userId, comment.userId))
      .get());
  return channel ? accountActorUri(channel.handle) : null;
}

export async function buildVideoCommentNote(
  commentId: string,
): Promise<Record<string, unknown> | null> {
  const comment = await db.select().from(comments).where(eq(comments.id, commentId)).get();
  if (!comment) return null;
  const video = await db.select().from(videos).where(eq(videos.id, comment.videoId)).get();
  if (!video || video.visibility !== 'public' || video.status !== 'ready') return null;

  let inReplyTo = videoObjectUri(video.id);
  if (comment.parentId) {
    const parent = await db
      .select({ id: comments.id, remoteUri: comments.remoteUri })
      .from(comments)
      .where(eq(comments.id, comment.parentId))
      .get();
    if (parent) inReplyTo = parent.remoteUri ?? videoCommentNoteUri(parent.id);
  }
  const attributedTo = await commentAuthorActorUri(comment);
  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    // Föderierte Kommentare behalten ihre Original-URI — sonst hielte die
    // Ursprungsinstanz sie beim Zurücklesen für einen zweiten Kommentar.
    id: comment.remoteUri ?? videoCommentNoteUri(comment.id),
    type: 'Note',
    url: comment.remoteUri ?? videoCommentNoteUri(comment.id),
    content: `<p>${escapeHtml(comment.text)}</p>`,
    inReplyTo,
    ...(attributedTo ? { attributedTo } : {}),
    to: [PUBLIC_AUDIENCE],
    published: new Date(comment.createdAt).toISOString(),
    ...(comment.editedAt ? { updated: new Date(comment.editedAt).toISOString() } : {}),
  };
}

const COMMENTS_PAGE_SIZE = 50;

// Kommentar-Collection eines Videos. Chronologisch AUFSTEIGEND, damit ein
// synchronisierender Server Eltern vor ihren Antworten sieht (sonst verliert er
// das Threading).
export async function buildVideoCommentsCollection(
  video: DbVideo,
  page: number | null,
): Promise<Record<string, unknown>> {
  const collectionUri = videoCollectionUri(video.id, 'comments');
  if (page === null) {
    return {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: collectionUri,
      type: 'OrderedCollection',
      totalItems: video.commentsCount,
      first: `${collectionUri}?page=1`,
    };
  }
  const offset = (page - 1) * COMMENTS_PAGE_SIZE;
  const rows = await db
    .select({ id: comments.id })
    .from(comments)
    .where(eq(comments.videoId, video.id))
    .orderBy(asc(comments.createdAt), asc(comments.id))
    .limit(COMMENTS_PAGE_SIZE)
    .offset(offset)
    .all();
  const notes = (await Promise.all(rows.map((r) => buildVideoCommentNote(r.id)))).filter(
    (n): n is Record<string, unknown> => n !== null,
  );
  // Der @context gehört an die Collection, nicht an jede eingebettete Note
  for (const note of notes) delete note['@context'];
  const hasNext = offset + rows.length < video.commentsCount;
  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${collectionUri}?page=${page}`,
    type: 'OrderedCollectionPage',
    totalItems: video.commentsCount,
    partOf: collectionUri,
    ...(page > 1 ? { prev: `${collectionUri}?page=${page - 1}` } : {}),
    ...(hasNext ? { next: `${collectionUri}?page=${page + 1}` } : {}),
    orderedItems: notes,
  };
}

const REACTIONS_PAGE_LIMIT = 100;

// Likes-/Dislikes-Collection: totalItems + die Actor-URIs (gedeckelt). Lokale
// Nutzer erscheinen als Person-Actor ihres Standard-Kanals.
export async function buildVideoReactionCollection(
  video: DbVideo,
  kind: 'likes' | 'dislikes',
): Promise<Record<string, unknown>> {
  const type = kind === 'likes' ? 'like' : 'dislike';
  const local = await db
    .select({ handle: channels.handle })
    .from(videoReactions)
    .innerJoin(
      channels,
      and(eq(channels.userId, videoReactions.userId), eq(channels.isDefault, true)),
    )
    .where(and(eq(videoReactions.videoId, video.id), eq(videoReactions.type, type)))
    .limit(REACTIONS_PAGE_LIMIT)
    .all();
  const remote = await db
    .select({ uri: remoteActors.uri })
    .from(videoRemoteReactions)
    .innerJoin(remoteActors, eq(videoRemoteReactions.remoteActorId, remoteActors.id))
    .where(and(eq(videoRemoteReactions.videoId, video.id), eq(videoRemoteReactions.type, type)))
    .limit(REACTIONS_PAGE_LIMIT)
    .all();

  const items = [...local.map((r) => accountActorUri(r.handle)), ...remote.map((r) => r.uri)].slice(
    0,
    REACTIONS_PAGE_LIMIT,
  );
  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: videoCollectionUri(video.id, kind),
    type: 'OrderedCollection',
    totalItems: kind === 'likes' ? video.likesCount : video.dislikesCount,
    orderedItems: items,
  };
}

// Shares (Announces) — wir kündigen Videos nur über den eigenen Kanal-Actor an,
// die Collection bleibt leer, muss aber dereferenzierbar sein.
export function buildVideoSharesCollection(video: DbVideo): Record<string, unknown> {
  return {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: videoCollectionUri(video.id, 'shares'),
    type: 'OrderedCollection',
    totalItems: 0,
    orderedItems: [],
  };
}

// ── Ausgehend: Reaktionen an Follower-Instanzen pushen ───────────────

// Eine Zahl in der likes-Collection reicht nicht: PeerTube liest die Zähler
// eines fremden Videos nicht neu, nur weil sich dort etwas geändert hat — es
// wartet auf Like-/Dislike-Activities. Ohne diese blieb ein hiesiger Like
// drüben unsichtbar, während umgekehrt jeder PeerTube-Like bei uns ankam.
export async function federateVideoReaction(
  videoId: string,
  userId: string,
  change: { type: 'like' | 'dislike'; undo: boolean },
  log?: FastifyBaseLogger,
): Promise<void> {
  const { getSettings } = await import('./settings.js');
  if (!(await getSettings()).federationEnabled) return;
  const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
  if (!video || video.visibility !== 'public' || video.status !== 'ready') return;
  if (video.publishedAt !== null && video.publishedAt > Date.now()) return;
  const channel = await db.select().from(channels).where(eq(channels.id, video.channelId)).get();
  if (!channel || channel.audience !== 'public' || channel.bannedAt !== null) return;

  const inboxes = await followerInboxesOf(channel.id);
  if (inboxes.length === 0) return;
  // Der Reagierende spricht über den Person-Actor SEINES Kanals — der teilt
  // sich dessen Schlüsselpaar, sonst passt die Signatur nicht zum Actor.
  const person = await personActorOf(userId);
  if (!person) return;

  const activityType = change.type === 'like' ? 'Like' : 'Dislike';
  const objectUri = videoObjectUri(video.id);
  // Stabile Reaktions-URI (siehe remoteInteractions.reactionActivityId): das
  // Undo muss dieselbe id nennen wie die Reaktion, und PeerTube verwirft eine
  // Undo-Activity ohne `id` am eingebetteten Objekt komplett — lautlos, mit 204.
  const reactionId = `${person.actorUri}/${activityType.toLowerCase()}s/${sha256hex(objectUri).slice(0, 32)}`;
  const activity: Record<string, unknown> = change.undo
    ? {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${person.actorUri}/undos/${uuidv7()}`,
        type: 'Undo',
        actor: person.actorUri,
        object: {
          id: reactionId,
          type: activityType,
          actor: person.actorUri,
          object: objectUri,
        },
      }
    : {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: reactionId,
        type: activityType,
        actor: person.actorUri,
        object: objectUri,
      };

  const { deliver } = await import('./federation.js');
  for (const inbox of inboxes) {
    await deliver(
      { inboxUrl: inbox, activity, signAs: { type: 'account', channelId: person.channelId } },
      log,
    );
  }
}

/**
 * Bereits vorhandene lokale Reaktionen nachreichen (Studio → „Jetzt an Follower
 * föderieren"). PeerTube führt seine Like-Zähler NUR aus Activities — Zahlen im
 * Video-Objekt oder in der likes-Collection übernimmt es beim Update nicht.
 * Alles, was vor der Einführung von federateVideoReaction geliket wurde, fehlt
 * drüben deshalb dauerhaft. Empfänger deduplizieren pro Actor + Video, ein
 * erneutes Senden ist also harmlos.
 */
export async function federateExistingReactions(
  videoIds: string[],
  log?: FastifyBaseLogger,
): Promise<number> {
  if (videoIds.length === 0) return 0;
  const rows = await db
    .select({
      videoId: videoReactions.videoId,
      userId: videoReactions.userId,
      type: videoReactions.type,
    })
    .from(videoReactions)
    .where(inArray(videoReactions.videoId, videoIds))
    // Deckel: ein Knopfdruck soll keine tausend Zustellungen auslösen
    .limit(200)
    .all();
  for (const row of rows) {
    await federateVideoReaction(
      row.videoId,
      row.userId,
      { type: row.type, undo: false },
      log,
    ).catch(() => {});
  }
  return rows.length;
}

async function personActorOf(
  userId: string,
): Promise<{ actorUri: string; channelId: string } | null> {
  const channel =
    (await db
      .select({ id: channels.id, handle: channels.handle })
      .from(channels)
      .where(and(eq(channels.userId, userId), eq(channels.isDefault, true)))
      .get()) ??
    (await db
      .select({ id: channels.id, handle: channels.handle })
      .from(channels)
      .where(eq(channels.userId, userId))
      .get());
  return channel ? { actorUri: accountActorUri(channel.handle), channelId: channel.id } : null;
}

// ── Ausgehend: lokale Kommentare an Follower-Instanzen pushen ────────

// Damit ein Kommentar drüben sofort auftaucht (statt erst beim nächsten Pull).
export async function federateLocalComment(
  commentId: string,
  log?: FastifyBaseLogger,
): Promise<void> {
  const { getSettings } = await import('./settings.js');
  if (!(await getSettings()).federationEnabled) return;
  const comment = await db.select().from(comments).where(eq(comments.id, commentId)).get();
  if (!comment || comment.userId === null) return;
  const video = await db.select().from(videos).where(eq(videos.id, comment.videoId)).get();
  if (!video || video.visibility !== 'public' || video.status !== 'ready') return;
  const channel = await db.select().from(channels).where(eq(channels.id, video.channelId)).get();
  if (!channel || channel.audience !== 'public' || channel.bannedAt !== null) return;

  const note = await buildVideoCommentNote(commentId);
  if (!note) return;
  delete note['@context'];
  const actorUri = note.attributedTo as string | undefined;
  if (!actorUri) return;

  const inboxes = await followerInboxesOf(channel.id);
  if (inboxes.length === 0) return;
  // Person-Actor des Kommentar-Autors teilt das Keypair SEINES Kanals — ohne
  // eigenen Kanal gibt es keinen Actor, in dessen Namen wir signieren dürften.
  const authorChannelId = await defaultChannelIdOf(comment.userId);
  if (!authorChannelId) return;
  const { deliver } = await import('./federation.js');
  for (const inbox of inboxes) {
    await deliver(
      {
        inboxUrl: inbox,
        activity: {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${note.id as string}/activity`,
          type: 'Create',
          actor: actorUri,
          to: [PUBLIC_AUDIENCE],
          cc: [videoObjectUri(video.id)],
          object: note,
        },
        signAs: { type: 'account', channelId: authorChannelId },
      },
      log,
    );
  }
}

async function defaultChannelIdOf(userId: string): Promise<string | null> {
  const channel =
    (await db
      .select({ id: channels.id })
      .from(channels)
      .where(and(eq(channels.userId, userId), eq(channels.isDefault, true)))
      .get()) ??
    (await db.select({ id: channels.id }).from(channels).where(eq(channels.userId, userId)).get());
  return channel?.id ?? null;
}

async function followerInboxesOf(channelId: string): Promise<string[]> {
  const rows = await db
    .select({ inbox: remoteActors.inboxUrl, shared: remoteActors.sharedInboxUrl })
    .from(channelFollowers)
    .innerJoin(remoteActors, eq(channelFollowers.remoteActorId, remoteActors.id))
    .where(eq(channelFollowers.channelId, channelId))
    .all();
  return [...new Set(rows.map((r) => r.shared ?? r.inbox))];
}
