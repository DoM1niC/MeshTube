import { and, asc, desc, eq, inArray, isNull, like, lt, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import {
  channelEditors,
  channels,
  commentReactions,
  comments,
  remoteActors,
  users,
  videoReactions,
  videos,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { findChannelById } from './channels.js';
import { mediaUrl, videoMediaUrl } from './media.js';
import { notifyCommentCreated } from './notifications.js';
import { findVideoById, getVideoForViewer } from './videos.js';
import { isInstanceModerator, type DbUser } from './users.js';

export type ReactionType = 'like' | 'dislike';

// ── Likes / Dislikes ─────────────────────────────────────────────────

// Zählt lokale UND föderierte Reaktionen (siehe federatedEngagement.ts) —
// sonst würde ein lokaler Like die Likes fremder Instanzen wegrechnen.
async function refreshReactionCounters(videoId: string): Promise<void> {
  const { refreshVideoReactionCounters } = await import('./federatedEngagement.js');
  await refreshVideoReactionCounters(videoId);
}

// type=null entfernt die Reaktion; gleiche Reaktion erneut = Toggle-Off
export async function setReaction(
  user: DbUser,
  videoId: string,
  type: ReactionType | null,
): Promise<{ likes: number; dislikes: number; myReaction: ReactionType | null }> {
  await getVideoForViewer(videoId, user); // erzwingt Sichtbarkeit

  const existing = await db
    .select()
    .from(videoReactions)
    .where(and(eq(videoReactions.videoId, videoId), eq(videoReactions.userId, user.id)))
    .get();

  let myReaction: ReactionType | null = type;
  if (type === null || existing?.type === type) {
    await db
      .delete(videoReactions)
      .where(and(eq(videoReactions.videoId, videoId), eq(videoReactions.userId, user.id)));
    myReaction = null;
  } else if (existing) {
    await db
      .update(videoReactions)
      .set({ type, createdAt: Date.now() })
      .where(and(eq(videoReactions.videoId, videoId), eq(videoReactions.userId, user.id)));
  } else {
    await db
      .insert(videoReactions)
      .values({ videoId, userId: user.id, type, createdAt: Date.now() });
  }

  await refreshReactionCounters(videoId);

  // Reaktion an die Instanzen melden, die diesem Kanal folgen — sonst bleibt
  // ein hiesiger Like drüben unsichtbar (PeerTube liest fremde Zähler nicht
  // von sich aus nach). Nebenläufig: die Antwort wartet nicht auf das Netz.
  try {
    const { federateVideoReaction } = await import('./federatedEngagement.js');
    if (existing && existing.type !== myReaction) {
      // gewechselt oder zurückgenommen → alte Reaktion erst zurückziehen
      void federateVideoReaction(videoId, user.id, { type: existing.type, undo: true });
    }
    if (myReaction) void federateVideoReaction(videoId, user.id, { type: myReaction, undo: false });
  } catch {
    /* Föderation darf das Reagieren nie brechen */
  }
  // Reaktionen sind das stärkste Interessensignal — Kanal, Kategorie und Tags
  // des Videos werden entsprechend fortgeschrieben (auch die Rücknahme).
  const { trackInterest } = await import('./interests.js');
  if (myReaction === 'like') trackInterest(user.id, videoId, 'like');
  else if (myReaction === 'dislike') trackInterest(user.id, videoId, 'dislike');
  else if (existing?.type === 'like') trackInterest(user.id, videoId, 'unlike');

  const video = (await findVideoById(videoId))!;
  return { likes: video.likesCount, dislikes: video.dislikesCount, myReaction };
}

export async function getMyReaction(
  user: DbUser | null,
  videoId: string,
): Promise<ReactionType | null> {
  if (!user) return null;
  const row = await db
    .select({ type: videoReactions.type })
    .from(videoReactions)
    .where(and(eq(videoReactions.videoId, videoId), eq(videoReactions.userId, user.id)))
    .get();
  return row?.type ?? null;
}

// ── Kommentare ───────────────────────────────────────────────────────

export interface PublicComment {
  id: string;
  text: string;
  createdAt: number;
  editedAt: number | null;
  parentId: string | null;
  likes: number;
  /** Dislikes sind bei uns — anders als bei YouTube — öffentlich sichtbar */
  dislikes: number;
  /** Reaktion des eingeloggten Betrachters (Gäste: null) */
  myReaction: ReactionType | null;
  author: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    /** Bei föderierten Kommentaren die Instanz des Autors (sonst null) */
    domain?: string | null;
  };
  /** Antwort-Anzahl (nur bei Top-Level-Kommentaren) */
  replyCount?: number;
  replies?: PublicComment[];
}

// author ist null, wenn der Kommentar über ActivityPub hereinkam — dann steht
// der Autor in remoteAuthor (bzw. als Klartext in comments.authorName).
type CommentRow = {
  comment: typeof comments.$inferSelect;
  author: typeof users.$inferSelect | null;
  remoteAuthor: typeof remoteActors.$inferSelect | null;
};

// Kommentar-Query mit beiden Autor-Quellen (lokaler Nutzer ODER Remote-Actor)
function commentSelect() {
  return db
    .select({ comment: comments, author: users, remoteAuthor: remoteActors })
    .from(comments)
    .leftJoin(users, eq(comments.userId, users.id))
    .leftJoin(remoteActors, eq(comments.remoteActorId, remoteActors.id));
}

function toPublicComment(row: CommentRow, myReactions?: Map<string, ReactionType>): PublicComment {
  const remote = row.remoteAuthor;
  return {
    id: row.comment.id,
    text: row.comment.text,
    createdAt: row.comment.createdAt,
    editedAt: row.comment.editedAt,
    parentId: row.comment.parentId,
    likes: row.comment.likesCount,
    dislikes: row.comment.dislikesCount,
    myReaction: myReactions?.get(row.comment.id) ?? null,
    author: row.author
      ? {
          id: row.author.id,
          displayName: row.author.displayName,
          avatarUrl: mediaUrl(row.author.avatarPath),
          domain: null,
        }
      : {
          // Föderierter Autor: Avatar-URL zeigt auf die fremde Instanz
          id: remote?.id ?? 'remote',
          displayName: remote?.name || row.comment.authorName || remote?.handle || 'Unbekannt',
          avatarUrl: remote?.avatarUrl ?? null,
          domain: remote?.domain ?? null,
        },
  };
}

// Reaktionen des Betrachters auf die gegebenen Kommentare (ein Batch-Query)
async function myCommentReactions(
  viewer: DbUser | null,
  commentIds: string[],
): Promise<Map<string, ReactionType>> {
  if (!viewer || commentIds.length === 0) return new Map();
  const rows = await db
    .select({ commentId: commentReactions.commentId, type: commentReactions.type })
    .from(commentReactions)
    .where(
      and(eq(commentReactions.userId, viewer.id), inArray(commentReactions.commentId, commentIds)),
    )
    .all();
  return new Map(rows.map((r) => [r.commentId, r.type]));
}

async function refreshCommentCounter(videoId: string): Promise<void> {
  const count = await db
    .select({ c: sql<number>`count(*)` })
    .from(comments)
    .where(eq(comments.videoId, videoId))
    .get();
  await db
    .update(videos)
    .set({ commentsCount: count?.c ?? 0 })
    .where(eq(videos.id, videoId));
}

export async function createComment(
  user: DbUser,
  videoId: string,
  text: string,
  parentId: string | null,
): Promise<PublicComment> {
  await getVideoForViewer(videoId, user);

  if (parentId) {
    const parent = await db.select().from(comments).where(eq(comments.id, parentId)).get();
    if (!parent || parent.videoId !== videoId) {
      throw new ApiError(
        404,
        'NOT_FOUND',
        'Der Kommentar, auf den du antwortest, existiert nicht.',
      );
    }
    // nur eine Antwort-Ebene: Antworten auf Antworten hängen am Top-Level-Kommentar
    if (parent.parentId) parentId = parent.parentId;
  }

  const id = uuidv7();
  await db.insert(comments).values({
    id,
    videoId,
    userId: user.id,
    parentId,
    text: text.trim(),
    createdAt: Date.now(),
  });
  await refreshCommentCounter(videoId);

  // Kanal-Inhaber bzw. Parent-Autor benachrichtigen — Fehler hier dürfen
  // das Kommentieren nie brechen.
  try {
    await notifyCommentCreated(id);
  } catch {
    /* bewusst ignoriert */
  }

  // Kommentar an die Instanzen pushen, die diesem Kanal folgen — sonst sähen
  // sie ihn erst beim nächsten Pull ihrer Kommentar-Synchronisation.
  try {
    const { federateLocalComment } = await import('./federatedEngagement.js');
    void federateLocalComment(id);
  } catch {
    /* Föderation darf das Kommentieren nie brechen */
  }

  const row = await commentSelect().where(eq(comments.id, id)).get();
  return toPublicComment(row!);
}

export async function updateComment(
  user: DbUser,
  commentId: string,
  text: string,
): Promise<PublicComment> {
  const comment = await db.select().from(comments).where(eq(comments.id, commentId)).get();
  if (!comment) throw new ApiError(404, 'NOT_FOUND', 'Kommentar nicht gefunden.');
  if (comment.userId !== user.id) {
    throw new ApiError(403, 'FORBIDDEN', 'Nur eigene Kommentare können bearbeitet werden.');
  }
  await db
    .update(comments)
    .set({ text: text.trim(), editedAt: Date.now() })
    .where(eq(comments.id, commentId));
  const row = await commentSelect().where(eq(comments.id, commentId)).get();
  return toPublicComment(row!);
}

// Löschen dürfen: Autor, Video-/Kanal-Inhaber, Instanz-Moderation
export async function deleteComment(user: DbUser, commentId: string): Promise<void> {
  const comment = await db.select().from(comments).where(eq(comments.id, commentId)).get();
  if (!comment) throw new ApiError(404, 'NOT_FOUND', 'Kommentar nicht gefunden.');

  // Föderierte Kommentare (userId === null) darf nur die Moderation bzw. der
  // Kanal-Inhaber entfernen — ein Autor von drüben ist hier kein Nutzer.
  let allowed =
    (comment.userId !== null && comment.userId === user.id) || isInstanceModerator(user);
  if (!allowed) {
    const video = await findVideoById(comment.videoId);
    const channel = video ? await findChannelById(video.channelId) : undefined;
    allowed = channel?.userId === user.id;
  }
  if (!allowed) {
    throw new ApiError(403, 'FORBIDDEN', 'Du darfst diesen Kommentar nicht löschen.');
  }

  // Antworten mit entfernen
  await db.delete(comments).where(eq(comments.parentId, commentId));
  await db.delete(comments).where(eq(comments.id, commentId));
  await refreshCommentCounter(comment.videoId);
}

// ── Kommentar-Reaktionen (Like/Dislike, Toggle wie bei Videos) ───────

export async function setCommentReaction(
  user: DbUser,
  commentId: string,
  type: ReactionType,
  opts: { toggle: boolean } = { toggle: true },
): Promise<{ likes: number; dislikes: number; myReaction: ReactionType | null }> {
  const comment = await db.select().from(comments).where(eq(comments.id, commentId)).get();
  if (!comment) throw new ApiError(404, 'NOT_FOUND', 'Kommentar nicht gefunden.');
  await getVideoForViewer(comment.videoId, user); // erzwingt Sichtbarkeit

  const existing = await db
    .select({ type: commentReactions.type })
    .from(commentReactions)
    .where(and(eq(commentReactions.commentId, commentId), eq(commentReactions.userId, user.id)))
    .get();

  let myReaction: ReactionType | null = type;
  if (existing?.type === type) {
    // gleiche Reaktion erneut = Toggle-Off; beim reinen Setzen (toggle:false)
    // bleibt sie stehen
    if (opts.toggle) {
      await db
        .delete(commentReactions)
        .where(
          and(eq(commentReactions.commentId, commentId), eq(commentReactions.userId, user.id)),
        );
      myReaction = null;
    }
  } else if (existing) {
    await db
      .update(commentReactions)
      .set({ type, createdAt: Date.now() })
      .where(and(eq(commentReactions.commentId, commentId), eq(commentReactions.userId, user.id)));
  } else {
    await db
      .insert(commentReactions)
      .values({ commentId, userId: user.id, type, createdAt: Date.now() });
  }

  const count = async (reaction: ReactionType) =>
    (
      await db
        .select({ c: sql<number>`count(*)` })
        .from(commentReactions)
        .where(and(eq(commentReactions.commentId, commentId), eq(commentReactions.type, reaction)))
        .get()
    )?.c ?? 0;
  const likes = await count('like');
  const dislikes = await count('dislike');
  await db
    .update(comments)
    .set({ likesCount: likes, dislikesCount: dislikes })
    .where(eq(comments.id, commentId));
  return { likes, dislikes, myReaction };
}

export async function listComments(
  viewer: DbUser | null,
  videoId: string,
  opts: { cursor?: number; limit?: number } = {},
): Promise<{ items: PublicComment[]; nextCursor: number | null; total: number }> {
  await getVideoForViewer(videoId, viewer);
  const limit = Math.min(opts.limit ?? 20, 50);

  const conditions = [eq(comments.videoId, videoId), isNull(comments.parentId)];
  if (opts.cursor) conditions.push(lt(comments.createdAt, opts.cursor));

  const rows = await commentSelect()
    .where(and(...conditions))
    .orderBy(desc(comments.createdAt))
    .limit(limit + 1)
    .all();

  const page = rows.slice(0, limit);
  // Antworten ALLER Kommentare der Seite in einer Abfrage — vorher eine je
  // Kommentar, also bis zu 21 Abfragen für eine Seite
  const parentIds = page.map((row) => row.comment.id);
  const replyRows =
    parentIds.length > 0
      ? await commentSelect()
          .where(inArray(comments.parentId, parentIds))
          .orderBy(asc(comments.createdAt))
          .all()
      : [];
  const replyRowsByParent = new Map<string, CommentRow[]>();
  for (const reply of replyRows) {
    const parentId = reply.comment.parentId!;
    replyRowsByParent.set(parentId, [...(replyRowsByParent.get(parentId) ?? []), reply]);
  }
  const allIds = [...parentIds, ...replyRows.map((reply) => reply.comment.id)];
  const myReactions = await myCommentReactions(viewer, allIds);

  const items: PublicComment[] = [];
  for (const row of page) {
    const item = toPublicComment(row, myReactions);
    const replies = replyRowsByParent.get(row.comment.id) ?? [];
    item.replies = replies.map((r) => toPublicComment(r, myReactions));
    item.replyCount = replies.length;
    items.push(item);
  }

  const video = (await findVideoById(videoId))!;
  return {
    items,
    nextCursor: rows.length > limit ? (page[page.length - 1]?.comment.createdAt ?? null) : null,
    total: video.commentsCount,
  };
}

// ── Studio: Kommentare auf den eigenen Videos verwalten ──────────────

export interface StudioComment {
  id: string;
  text: string;
  createdAt: number;
  parentId: string | null;
  likes: number;
  author: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    /** Instanz des Autors bei föderierten Kommentaren (sonst null) */
    domain: string | null;
  };
  video: { id: string; title: string; thumbnailUrl: string | null; isShort: boolean };
}

// Kanäle, die dem Nutzer gehören ODER die er als Bearbeiter verwaltet
function studioChannelCondition(userId: string) {
  return or(
    eq(channels.userId, userId),
    sql`exists (select 1 from ${channelEditors} ce where ce.channel_id = ${channels.id} and ce.user_id = ${userId})`,
  );
}

export type StudioCommentSort = 'createdAt' | 'title' | 'author';

export async function listStudioComments(
  user: DbUser,
  opts: {
    q?: string;
    cursor?: number;
    limit?: number;
    sort?: StudioCommentSort;
    dir?: 'asc' | 'desc';
    channelId?: string;
  } = {},
): Promise<{ items: StudioComment[]; nextCursor: number | null; total: number }> {
  const limit = Math.min(opts.limit ?? 30, 100);
  const offset = Math.max(opts.cursor ?? 0, 0);
  const dirFn = opts.dir === 'asc' ? asc : desc;
  // Föderierte Autoren haben keinen users-Eintrag — nach dem Namen sortieren
  // und suchen muss deshalb beide Quellen abdecken.
  const authorNameSql = sql<string>`coalesce(${users.displayName}, ${remoteActors.name}, ${comments.authorName}, '')`;
  const sortCol =
    opts.sort === 'title'
      ? videos.title
      : opts.sort === 'author'
        ? authorNameSql
        : comments.createdAt;

  const conditions = [studioChannelCondition(user.id)];
  if (opts.channelId) conditions.push(eq(videos.channelId, opts.channelId));
  if (opts.q) {
    const pattern = `%${opts.q.replace(/[%_]/g, '')}%`;
    conditions.push(
      or(like(comments.text, pattern), like(authorNameSql, pattern), like(videos.title, pattern))!,
    );
  }

  const base = db
    .select({ comment: comments, author: users, remoteAuthor: remoteActors, video: videos })
    .from(comments)
    .innerJoin(videos, eq(comments.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .leftJoin(users, eq(comments.userId, users.id))
    .leftJoin(remoteActors, eq(comments.remoteActorId, remoteActors.id))
    .where(and(...conditions));

  const rows = await base
    // Tie-Breaker über die ID (gleiche Richtung) → stabile Offset-Pagination
    .orderBy(dirFn(sortCol), dirFn(comments.id))
    .limit(limit + 1)
    .offset(offset)
    .all();

  const countRow = await db
    .select({ c: sql<number>`count(*)` })
    .from(comments)
    .innerJoin(videos, eq(comments.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    .leftJoin(users, eq(comments.userId, users.id))
    .leftJoin(remoteActors, eq(comments.remoteActorId, remoteActors.id))
    .where(and(...conditions))
    .get();

  const page = rows.slice(0, limit);
  return {
    items: await Promise.all(
      page.map(async ({ comment, author, remoteAuthor, video }) => ({
        id: comment.id,
        text: comment.text,
        createdAt: comment.createdAt,
        parentId: comment.parentId,
        likes: comment.likesCount,
        author: author
          ? {
              id: author.id,
              displayName: author.displayName,
              avatarUrl: mediaUrl(author.avatarPath),
              domain: null,
            }
          : {
              id: remoteAuthor?.id ?? 'remote',
              displayName:
                remoteAuthor?.name || comment.authorName || remoteAuthor?.handle || 'Unbekannt',
              avatarUrl: remoteAuthor?.avatarUrl ?? null,
              domain: remoteAuthor?.domain ?? null,
            },
        video: {
          id: video.id,
          title: video.title,
          thumbnailUrl: await videoMediaUrl(video.thumbnailPath, video.id),
          isShort: video.isShort,
        },
      })),
    ),
    nextCursor: rows.length > limit ? offset + limit : null,
    total: countRow?.c ?? 0,
  };
}

// „Alle Kommentare dieses Kontos löschen": entfernt sämtliche Kommentare des
// Autors auf den Videos des aufrufenden Kanal-Inhabers/Bearbeiters — inklusive
// der Antworten ANDERER unter dessen Top-Level-Kommentaren.
export async function purgeAuthorComments(user: DbUser, authorId: string): Promise<number> {
  const targets = await db
    .select({ id: comments.id, videoId: comments.videoId, parentId: comments.parentId })
    .from(comments)
    .innerJoin(videos, eq(comments.videoId, videos.id))
    .innerJoin(channels, eq(videos.channelId, channels.id))
    // authorId ist die Nutzer-ID ODER — bei föderierten Autoren — die ID des
    // Remote-Actors (getrennte ID-Räume, deshalb ist ein OR eindeutig).
    .where(
      and(
        or(eq(comments.userId, authorId), eq(comments.remoteActorId, authorId)),
        studioChannelCondition(user.id),
      ),
    )
    .all();
  if (targets.length === 0) return 0;

  const topLevelIds = targets.filter((t) => t.parentId === null).map((t) => t.id);
  if (topLevelIds.length > 0) {
    await db.delete(comments).where(inArray(comments.parentId, topLevelIds));
  }
  await db.delete(comments).where(
    inArray(
      comments.id,
      targets.map((t) => t.id),
    ),
  );

  const videoIds = [...new Set(targets.map((t) => t.videoId))];
  for (const videoId of videoIds) await refreshCommentCounter(videoId);
  return targets.length;
}
