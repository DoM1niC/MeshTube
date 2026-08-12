import type { FastifyPluginAsync } from 'fastify';
import { createApiTokenSchema, updateApiTokenSchema } from '@meshtube/shared';
import {
  createApiToken,
  deleteApiToken,
  listApiTokens,
  toApiTokenInfo,
  updateApiToken,
} from '../services/apiTokens.js';

// Verwaltung der eigenen API-Token.
//
// Bewusst OHNE `apiScopes`: Token dürfen keine Token verwalten. Sonst könnte
// ein einmal entwendeter Token sich selbst verlängern oder einen zweiten mit
// mehr Rechten ausstellen — der Widerruf wäre wertlos.
const apiTokenRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api-tokens', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await listApiTokens(req.user!.id));
  });

  app.post('/api-tokens', { preHandler: app.requireAuth }, async (req, reply) => {
    const input = createApiTokenSchema.parse(req.body);
    const { row, secret } = await createApiToken(req.user!, input);
    // Der Klartext erscheint NUR hier — danach existiert nur noch sein Hash.
    return reply.code(201).send({ token: await toApiTokenInfo(row), secret });
  });

  app.patch('/api-tokens/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = updateApiTokenSchema.parse(req.body);
    const row = await updateApiToken(req.user!, id, patch);
    return reply.send(await toApiTokenInfo(row));
  });

  app.delete('/api-tokens/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteApiToken(req.user!, id);
    return reply.send({ ok: true });
  });
};

export default apiTokenRoutes;
