import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { deleteMediaFile, mediaUrl, processImage, saveMediaFile } from '../services/media.js';
import { sensitivePrefsSchema } from '@meshtube/shared';
import { parseSensitivePrefs } from '../services/sensitive.js';
import { getHiddenFeed, mutateHiddenFeed } from '../services/hiddenFeed.js';

const userRoutes: FastifyPluginAsync = async (app) => {
  // Richtlinie für sensible Inhalte (global + je Kategorie); Patch-Semantik:
  // mitgesendete Felder ersetzen, null setzt aufs jeweilige Standard-Verhalten zurück
  app.patch('/users/me/sensitive-prefs', { preHandler: app.requireAuth }, async (req, reply) => {
    const patch = sensitivePrefsSchema.parse(req.body);
    const current = parseSensitivePrefs(req.user!.sensitivePrefs) ?? {};
    const merged = { ...current, ...patch };
    // vollständig leere Prefs (alles null/undefined) → NULL speichern
    const isEmpty = [merged.default, merged.violent, merged.sexual].every((v) => v == null);
    await db
      .update(users)
      .set({ sensitivePrefs: isEmpty ? null : JSON.stringify(merged) })
      .where(eq(users.id, req.user!.id));
    return reply.send({ sensitivePrefs: isEmpty ? null : merged });
  });

  // Ausgeblendete Feed-Inhalte (Kategorien/Tags) — greifen in „Für dich" und im
  // Shorts-Zufallsfeed. Aufgelöst zurückgeben (Kategorie-Namen fürs UI).
  app.get('/users/me/hidden-feed', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await getHiddenFeed(req.user!.id));
  });
  // Kategorie/Tag ausblenden bzw. wieder einblenden ({ kind, value }).
  app.post('/users/me/hidden-feed', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await mutateHiddenFeed(req.user!.id, req.body, 'add'));
  });
  app.delete('/users/me/hidden-feed', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await mutateHiddenFeed(req.user!.id, req.body, 'remove'));
  });

  // Eigenes Avatar hochladen (zugeschnitten im Browser, Server re-encodiert).
  // Nur lokale Konten: bei OIDC verwaltet der SSO-Provider das Bild (der
  // Intervall-Sync würde ein manuell gesetztes ohnehin wieder überschreiben).
  app.post('/users/me/avatar', { preHandler: app.requireAuth }, async (req, reply) => {
    if (req.user!.authProvider === 'oidc') {
      throw new ApiError(403, 'OIDC_MANAGED', 'Der Avatar wird vom SSO-Provider verwaltet.');
    }
    if (!Buffer.isBuffer(req.body)) {
      throw new ApiError(400, 'INVALID_IMAGE', 'Bilddaten als image/* Body senden.');
    }
    const user = req.user!;
    const processed = await processImage(req.body, { width: 256, height: 256 });
    const relPath = await saveMediaFile('avatars', `${user.id}-${Date.now()}.webp`, processed);
    await deleteMediaFile(user.avatarPath);
    await db.update(users).set({ avatarPath: relPath }).where(eq(users.id, user.id));
    return reply.send({ url: mediaUrl(relPath) });
  });
};

export default userRoutes;
