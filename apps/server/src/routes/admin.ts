import type { FastifyPluginAsync } from 'fastify';
import { instanceSettingsPatchSchema } from '@meshtube/shared';
import { z } from 'zod';
import { createRunner, deleteRunner, listRunners } from '../services/runners.js';
import { getSettings, updateSettings } from '../services/settings.js';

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
    return reply.send(maskSettings(next));
  });

  // --- Transcoding-Runner ---

  app.get('/admin/runners', async (_req, reply) => {
    return reply.send(await listRunners());
  });

  app.post('/admin/runners', async (req, reply) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(64) }).parse(req.body);
    const { runner, token } = await createRunner(name);
    // Token wird nur EINMAL im Klartext ausgegeben
    return reply.code(201).send({ id: runner.id, name: runner.name, token });
  });

  app.delete('/admin/runners/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteRunner(id);
    return reply.send({ ok: true });
  });
};

export default adminRoutes;
