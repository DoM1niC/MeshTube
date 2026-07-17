import { and, asc, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { comments, users, videoReactions, videos } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { findChannelById } from './channels.js';
import { mediaUrl } from './media.js';
import { notifyCommentCreated } from './notifications.js';
import { findVideoById, getVideoForViewer } from './videos.js';
import type { DbUser } from './users.js';

export type ReactionType = 'like' | 'dislike';

// ── Likes / Dislikes ─────────────────────────────────────────────────

async function refreshReactionCounters(videoId: string): Promise<void> {
  const likes = await db
    .select({ c: sql<number>`count(*)` })
    .from(videoReactions)
    .where(and(eq(videoReactions.videoId, videoId), eq(videoReactions.type, 'like')))
    .get();
  const dislikes = await db
    .select({ c: sql<number>`count(*)` })
    .from(videoReactions)
    .where(and(eq(videoReactions.videoId, videoId), eq(videoReactions.type, 'dislike')))
    .get();
  await db
    .update(videos)
    .set({ likesCount: likes?.c ?? 0, dislikesCount: dislikes?.c ?? 0 })
    .where(eq(videos.id, videoId));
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
  author: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  };
  /** Antwort-Anzahl (nur bei Top-Level-Kommentaren) */
  replyCount?: number;
  replies?: PublicComment[];
}

type CommentRow = { comment: typeof comments.$inferSelect; author: typeof users.$inferSelect };

function toPublicComment(row: CommentRow): PublicComment {
  return {
    id: row.comment.id,
    text: row.comment.text,
    createdAt: row.comment.createdAt,
    editedAt: row.comment.editedAt,
    parentId: row.comment.parentId,
    author: {
      id: row.author.id,
      displayName: row.author.displayName,
      avatarUrl: mediaUrl(row.author.avatarPath),
    },
  };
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

  const row = await db
    .select({ comment: comments, author: users })
    .from(comments)
    .innerJoin(users, eq(comments.userId, users.id))
    .where(eq(comments.id, id))
    .get();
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
  const row = await db
    .select({ comment: comments, author: users })
    .from(comments)
    .innerJoin(users, eq(comments.userId, users.id))
    .where(eq(comments.id, commentId))
    .get();
  return toPublicComment(row!);
}

// Löschen dürfen: Autor, Video-/Kanal-Inhaber, Admin
export async function deleteComment(user: DbUser, commentId: string): Promise<void> {
  const comment = await db.select().from(comments).where(eq(comments.id, commentId)).get();
  if (!comment) throw new ApiError(404, 'NOT_FOUND', 'Kommentar nicht gefunden.');

  let allowed = comment.userId === user.id || user.role === 'admin';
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

export async function listComments(
  viewer: DbUser | null,
  videoId: string,
  opts: { cursor?: number; limit?: number } = {},
): Promise<{ items: PublicComment[]; nextCursor: number | null; total: number }> {
  await getVideoForViewer(videoId, viewer);
  const limit = Math.min(opts.limit ?? 20, 50);

  const conditions = [eq(comments.videoId, videoId), isNull(comments.parentId)];
  if (opts.cursor) conditions.push(lt(comments.createdAt, opts.cursor));

  const rows = await db
    .select({ comment: comments, author: users })
    .from(comments)
    .innerJoin(users, eq(comments.userId, users.id))
    .where(and(...conditions))
    .orderBy(desc(comments.createdAt))
    .limit(limit + 1)
    .all();

  const page = rows.slice(0, limit);
  const items: PublicComment[] = [];
  for (const row of page) {
    const item = toPublicComment(row);
    const replyRows = await db
      .select({ comment: comments, author: users })
      .from(comments)
      .innerJoin(users, eq(comments.userId, users.id))
      .where(eq(comments.parentId, row.comment.id))
      .orderBy(asc(comments.createdAt))
      .all();
    item.replies = replyRows.map(toPublicComment);
    item.replyCount = replyRows.length;
    items.push(item);
  }

  const video = (await findVideoById(videoId))!;
  return {
    items,
    nextCursor: rows.length > limit ? (page[page.length - 1]?.comment.createdAt ?? null) : null,
    total: video.commentsCount,
  };
}
