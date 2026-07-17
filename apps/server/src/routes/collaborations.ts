import type { FastifyPluginAsync } from 'fastify';
import { inviteCollaboratorSchema, respondCollaborationSchema } from '@meshtube/shared';
import {
  assertVideoEditor,
  inviteCollaborator,
  listInvitesForUser,
  listVideoCollaborators,
  removeCollaborator,
  respondCollaboration,
} from '../services/collaborations.js';

const collaborationRoutes: FastifyPluginAsync = async (app) => {
  // Meine offenen Collab-Einladungen (Kanäle, die ich verwalte)
  app.get('/collaborations/invites', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await listInvitesForUser(req.user!));
  });

  // Collaborators eines Videos (Studio) — nur für Bearbeiter des Videos
  app.get('/videos/:id/collaborators', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await assertVideoEditor(req.user!, id);
    return reply.send(await listVideoCollaborators(id));
  });

  // Kanal per @handle als Mit-Produzent einladen (nur Video-Kanal-Bearbeiter)
  app.post('/videos/:id/collaborators', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { handle } = inviteCollaboratorSchema.parse(req.body);
    await inviteCollaborator(req.user!, id, handle.replace(/^@/, '').toLowerCase());
    return reply.code(201).send({ ok: true });
  });

  // Einladung annehmen/ablehnen (nur Bearbeiter des eingeladenen Kanals)
  app.post(
    '/videos/:id/collaborators/:channelId/respond',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id, channelId } = req.params as { id: string; channelId: string };
      const { accept } = respondCollaborationSchema.parse(req.body);
      await respondCollaboration(req.user!, id, channelId, accept);
      return reply.send({ ok: true });
    },
  );

  // Collaborator entfernen (Video-Kanal-Bearbeiter ODER der Collab-Kanal selbst)
  app.delete(
    '/videos/:id/collaborators/:channelId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id, channelId } = req.params as { id: string; channelId: string };
      await removeCollaborator(req.user!, id, channelId);
      return reply.send({ ok: true });
    },
  );
};

export default collaborationRoutes;
