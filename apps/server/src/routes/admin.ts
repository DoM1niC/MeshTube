import type { FastifyPluginAsync } from 'fastify';
import { instanceSettingsPatchSchema } from '@meshtube/shared';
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
};

export default adminRoutes;
