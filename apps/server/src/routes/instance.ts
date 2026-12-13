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
      accentColor: settings.accentColor,
      registrationMode: settings.registrationMode,
      auth: {
        local: settings.authLocalEnabled,
        oidc: settings.authOidcEnabled,
      },
      livestreaming: settings.livestreamingEnabled,
      ai: settings.aiEnabled && settings.aiApiUrl !== '' && settings.aiChatModel !== '',
      sensitiveDefaultPolicy: settings.sensitiveDefaultPolicy,
      mediaBaseUrl: mediaBaseUrl(),
      shortMaxSeconds: settings.shortMaxSeconds,
      legal: {
        imprint: { text: settings.imprint, url: settings.imprintUrl },
        privacy: { text: settings.privacyPolicy, url: settings.privacyPolicyUrl },
        terms: { text: settings.terms, url: settings.termsUrl },
        contact: { text: settings.contact, url: settings.contactUrl },
      },
    };
    return reply.send(config);
  });
};

export default instanceRoutes;
