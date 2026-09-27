import type { FastifyPluginAsync } from 'fastify';
import { env } from '../env.js';

// Digital Asset Links für Android App Links: Damit https://<domain>/…-Links
// direkt in der installierten MeshTube-App öffnen (autoVerify im Manifest),
// muss die Domain /.well-known/assetlinks.json mit dem Package-Namen und den
// Signatur-Fingerprints der App ausliefern. Konfiguration über ANDROID_APP_*.
// Läuft im Root-Scope (kein /api-Prefix); Web reicht /.well-known/ durch.
const wellKnownAndroidRoutes: FastifyPluginAsync = async (app) => {
  const fingerprints = env.ANDROID_APP_FINGERPRINTS.split(',')
    .map((f) => f.trim())
    .filter((f) => f.length > 0);

  const assetLinks = [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: env.ANDROID_APP_PACKAGE,
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];

  app.get('/.well-known/assetlinks.json', async (_req, reply) => {
    // Ohne konfigurierte Fingerprints keine (leere, nutzlose) Datei ausliefern.
    if (fingerprints.length === 0) {
      return reply
        .code(404)
        .send({ error: { code: 'NOT_FOUND', message: 'assetlinks.json nicht konfiguriert.' } });
    }
    return (
      reply
        .code(200)
        .header('content-type', 'application/json; charset=utf-8')
        // Verifikation cacht das ohnehin; ein Tag ist ein guter Kompromiss.
        .header('cache-control', 'public, max-age=86400')
        .send(JSON.stringify(assetLinks))
    );
  });
};

export default wellKnownAndroidRoutes;
