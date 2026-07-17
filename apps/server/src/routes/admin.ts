import type { FastifyPluginAsync } from 'fastify';
import { instanceSettingsPatchSchema } from '@meshtube/shared';
import { z } from 'zod';
import {
  audit,
  deleteUser,
  getStats,
  listAllChannels,
  listAllVideos,
  listAuditLog,
  listUsers,
  setUserBanned,
  setUserRole,
} from '../services/admin.js';
import { deleteChannel, findChannelById } from '../services/channels.js';
import { createRunner, deleteRunner, listRunners } from '../services/runners.js';
import { getSettings, updateSettings } from '../services/settings.js';
import { deleteVideo, findVideoById } from '../services/videos.js';

// Das Client-Secret verlässt den Server nie — nur ob eines gesetzt ist.
function maskSettings(settings: Awaited<ReturnType<typeof getSettings>>) {
  const { oidcClientSecret, ...rest } = settings;
  return { ...rest, oidcClientSecretSet: oidcClientSecret !== '' };
}

const adminRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', app.requireAdmin);

  app.get('/admin/settings', async (_req, reply) => {
    return reply.send(maskSettings(await getSettings()));
  });

  app.patch('/admin/settings', async (req, reply) => {
    const patch = instanceSettingsPatchSchema.parse(req.body);
    // Leeres Secret im Patch heißt "nicht ändern"
    if (patch.oidcClientSecret === '') delete patch.oidcClientSecret;
    const next = await updateSettings(patch);
    await audit(req.user!, 'settings.update', undefined, Object.keys(patch).join(', '));
    return reply.send(maskSettings(next));
  });

  // --- Transcoding-Runner ---

  app.get('/admin/runners', async (_req, reply) => {
    return reply.send(await listRunners());
  });

  app.post('/admin/runners', async (req, reply) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(64) }).parse(req.body);
    const { runner, token } = await createRunner(name);
    await audit(req.user!, 'runner.create', { type: 'runner', id: runner.id }, runner.name);
    // Token wird nur EINMAL im Klartext ausgegeben
    return reply.code(201).send({ id: runner.id, name: runner.name, token });
  });

  app.delete('/admin/runners/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteRunner(id);
    await audit(req.user!, 'runner.delete', { type: 'runner', id });
    return reply.send({ ok: true });
  });

  // --- Dashboard & Audit ---

  app.get('/admin/stats', async (_req, reply) => reply.send(await getStats()));

  app.get('/admin/audit', async (_req, reply) => reply.send(await listAuditLog()));

  // --- Nutzerverwaltung ---

  app.get('/admin/users', async (req, reply) => {
    const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query);
    return reply.send(await listUsers(q));
  });

  app.patch('/admin/users/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ role: z.enum(['admin', 'user']).optional(), banned: z.boolean().optional() })
      .parse(req.body);
    if (body.role !== undefined) await setUserRole(req.user!, id, body.role);
    if (body.banned !== undefined) await setUserBanned(req.user!, id, body.banned);
    return reply.send({ ok: true });
  });

  app.delete('/admin/users/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteUser(req.user!, id);
    return reply.send({ ok: true });
  });

  // --- Video-Moderation ---

  app.get('/admin/videos', async (req, reply) => {
    const query = z
      .object({
        status: z.enum(['uploading', 'queued', 'processing', 'ready', 'failed']).optional(),
        q: z.string().max(100).optional(),
        cursor: z.coerce.number().int().positive().optional(),
      })
      .parse(req.query);
    return reply.send(await listAllVideos(query));
  });

  app.delete('/admin/videos/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const video = await findVideoById(id);
    // deleteVideo erlaubt Admins den Zugriff auf fremde Videos
    await deleteVideo(req.user!, id);
    await audit(req.user!, 'video.delete', { type: 'video', id }, video?.title);
    return reply.send({ ok: true });
  });

  // --- Kanal-Moderation ---

  app.get('/admin/channels', async (req, reply) => {
    const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query);
    return reply.send(await listAllChannels(q));
  });

  app.delete('/admin/channels/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const channel = await findChannelById(id);
    await deleteChannel(req.user!, id);
    await audit(req.user!, 'channel.delete', { type: 'channel', id }, channel?.handle);
    return reply.send({ ok: true });
  });
};

export default adminRoutes;
