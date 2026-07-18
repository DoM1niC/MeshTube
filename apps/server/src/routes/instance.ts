import type { FastifyPluginAsync } from 'fastify';
import type { InstanceConfig } from '@meshtube/shared';
import { mediaBaseUrl } from '../services/media.js';
import { getSettings } from '../services/settings.js';

const instanceRoutes: FastifyPluginAsync = async (app) => {
  // Öffentlich: das Frontend rendert daraus die Login-/Registrierungsseite
  app.get('/instance/config', async (_req, reply) => {
    const settings = await getSettings();
    const config: InstanceConfig = {
      instanceName: settings.instanceName,
      instanceDescription: settings.instanceDescription,
      registrationMode: settings.registrationMode,
      auth: {
        local: settings.authLocalEnabled,
        oidc: settings.authOidcEnabled,
      },
      livestreaming: settings.livestreamingEnabled,
      mediaBaseUrl: mediaBaseUrl(),
      legal: {
        imprint: settings.imprint,
        privacy: settings.privacyPolicy,
        terms: settings.terms,
        contact: settings.contact,
      },
    };
    return reply.send(config);
  });
};

export default instanceRoutes;
