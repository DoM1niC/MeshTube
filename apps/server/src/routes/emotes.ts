import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { audit } from '../services/admin.js';
import { deleteEmote, emoteCodeSchema, listEmotes, upsertEmote } from '../services/emotes.js';

const emoteRoutes: FastifyPluginAsync = async (app) => {
  // Öffentlich: alle Instanz-Emotes (Chat-Rendering + Picker)
  app.get('/emotes', async (_req, reply) => {
    return reply.send(await listEmotes());
  });

  // Admin: Emotes verwalten (Bild als roher image/*-Body, Code als Query)
  app.get('/admin/emotes', { preHandler: app.requireAdmin }, async (_req, reply) => {
    return reply.send(await listEmotes());
  });

  app.post('/admin/emotes', { preHandler: app.requireAdmin }, async (req, reply) => {
    const { code } = z.object({ code: emoteCodeSchema }).parse(req.query);
    if (!Buffer.isBuffer(req.body)) {
      throw new ApiError(400, 'NO_IMAGE', 'Es wurde kein Bild hochgeladen.');
    }
    const emote = await upsertEmote(code, req.body, req.user!.id);
    await audit(req.user!, 'emote.upsert', { type: 'emote', id: emote.id }, code);
    return reply.send(emote);
  });

  app.delete('/admin/emotes/:id', { preHandler: app.requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteEmote(id);
    await audit(req.user!, 'emote.delete', { type: 'emote', id });
    return reply.send({ ok: true });
  });
};

export default emoteRoutes;
