import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  createComment,
  deleteComment,
  getMyReaction,
  listComments,
  listStudioComments,
  purgeAuthorComments,
  setCommentReaction,
  setReaction,
  updateComment,
} from '../services/engagement.js';

const commentTextSchema = z.string().trim().min(1).max(2000);

const engagementRoutes: FastifyPluginAsync = async (app) => {
  // ── Likes / Dislikes ───────────────────────────────────────────────
  app.post('/videos/:id/reaction', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { type } = z.object({ type: z.enum(['like', 'dislike']).nullable() }).parse(req.body);
    return reply.send(await setReaction(req.user!, id, type));
  });

  app.get('/videos/:id/reaction', async (req, reply) => {
    const { id } = req.params as { id: string };
    return reply.send({ myReaction: await getMyReaction(req.user, id) });
  });

  // ── Kommentare ─────────────────────────────────────────────────────
  app.get('/videos/:id/comments', async (req, reply) => {
    const { id } = req.params as { id: string };
    const query = z
      .object({
        cursor: z.coerce.number().int().positive().optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
      })
      .parse(req.query);
    return reply.send(await listComments(req.user, id, query));
  });

  app.post('/videos/:id/comments', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ text: commentTextSchema, parentId: z.string().nullable().default(null) })
      .parse(req.body);
    const comment = await createComment(req.user!, id, body.text, body.parentId);
    return reply.code(201).send(comment);
  });

  app.patch('/comments/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { text } = z.object({ text: commentTextSchema }).parse(req.body);
    return reply.send(await updateComment(req.user!, id, text));
  });

  app.delete('/comments/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteComment(req.user!, id);
    return reply.send({ ok: true });
  });

  // Kommentar-Reaktion (Like/Dislike, Toggle-Semantik wie bei Videos).
  // toggle:false SETZT nur — für Knöpfe, die den Stand nicht kennen: Der
  // „Liken"-Knopf einer Push-Benachrichtigung nahm sonst das Like eines schon
  // gelikten Kommentars wieder zurück.
  app.post('/comments/:id/reaction', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { type, toggle } = z
      .object({ type: z.enum(['like', 'dislike']), toggle: z.boolean().optional() })
      .parse(req.body);
    return reply.send(await setCommentReaction(req.user!, id, type, { toggle: toggle ?? true }));
  });

  // ── Studio: Kommentare zu meinen Videos ────────────────────────────
  app.get('/studio/comments', { preHandler: app.requireAuth }, async (req, reply) => {
    const query = z
      .object({
        q: z.string().max(100).optional(),
        cursor: z.coerce.number().int().nonnegative().optional(),
        sort: z.enum(['createdAt', 'title', 'author']).optional(),
        dir: z.enum(['asc', 'desc']).optional(),
        // Nur ein Kanal (App: Studio → Kanal → Kommentare). Fremde Kanäle filtert
        // studioChannelCondition ohnehin weg – ein fremder channelId ergibt leer.
        channelId: z.string().min(1).max(64).optional(),
      })
      .parse(req.query);
    return reply.send(await listStudioComments(req.user!, query));
  });

  // Alle Kommentare eines Kontos auf den eigenen Videos löschen
  app.post('/studio/comments/purge-author', { preHandler: app.requireAuth }, async (req, reply) => {
    const { authorId } = z.object({ authorId: z.string().min(1) }).parse(req.body);
    const deleted = await purgeAuthorComments(req.user!, authorId);
    return reply.send({ deleted });
  });
};

export default engagementRoutes;
