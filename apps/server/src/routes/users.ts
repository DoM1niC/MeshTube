import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { currentSessionToken } from '../plugins/auth.js';
import { deleteMediaFile, mediaUrl, processImage, saveMediaFile } from '../services/media.js';
import { changePasswordSchema, sensitivePrefsSchema, updateProfileSchema } from '@meshtube/shared';
import { parseSensitivePrefs } from '../services/sensitive.js';
import { getHiddenFeed, mutateHiddenFeed } from '../services/hiddenFeed.js';
import {
  changePassword,
  rememberUserLocale,
  toPublicUser,
  updateDisplayName,
} from '../services/users.js';
import {
  blockChannel,
  blockRemoteActor,
  listBlockedChannels,
  unblockChannel,
  unblockRemoteActor,
} from '../services/blocks.js';

const userRoutes: FastifyPluginAsync = async (app) => {
  const rateLimit = (max: number) =>
    isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

  // Eigenes Profil: Anzeigename. Bei OIDC-Konten pflegt ihn der SSO-Provider
  // (Anmeldung und Intervall-Sync überschreiben ihn) — dort also gesperrt.
  app.patch('/users/me', { preHandler: app.requireAuth }, async (req, reply) => {
    const { displayName } = updateProfileSchema.parse(req.body);
    return reply.send(toPublicUser(await updateDisplayName(req.user!, displayName)));
  });

  // Passwort ändern (nur lokale Konten). Beendet alle anderen Sitzungen; die
  // aktuelle bleibt. Session-only (keine apiScopes): Ein API-Token darf das
  // Passwort seines Kontos nie ändern. Drossel gegen Durchprobieren des
  // aktuellen Passworts mit einer entwendeten Sitzung.
  app.post(
    '/users/me/password',
    { preHandler: app.requireAuth, ...rateLimit(5) },
    async (req, reply) => {
      const body = changePasswordSchema.parse(req.body);
      await changePassword(
        req.user!,
        body.currentPassword,
        body.newPassword,
        currentSessionToken(req),
      );
      return reply.send({ ok: true });
    },
  );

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

  // Oberflächensprache merken — Push-Nachrichten und Mails entstehen ohne
  // Anfrage und kennen sonst keine Sprache. Die Oberfläche meldet jeden Wechsel.
  app.patch('/users/me/locale', { preHandler: app.requireAuth }, async (req, reply) => {
    const { locale } = z.object({ locale: z.enum(['de', 'en']) }).parse(req.body);
    await rememberUserLocale(req.user!.id, locale);
    return reply.send({ locale });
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

  // „Empfehlungen zurücksetzen": Interessenprofil UND Auslieferungs-Gedächtnis
  // verwerfen. Der Feed startet danach wie bei einem frischen Konto.
  app.delete('/users/me/interests', { preHandler: app.requireAuth }, async (req, reply) => {
    const { resetInterests } = await import('../services/interests.js');
    const { forgetImpressions } = await import('../services/feedMemory.js');
    await resetInterests(req.user!.id);
    await forgetImpressions(req.user!.id);
    return reply.send({ ok: true });
  });

  // Blockierte Kanäle: deren Videos/Shorts verschwinden aus Feeds, Empfehlungen
  // und Suche. POST/DELETE geben die aktualisierte Liste zurück.
  app.get('/users/me/blocked-channels', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await listBlockedChannels(req.user!.id));
  });
  app.post('/users/me/blocked-channels', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = z
      .object({
        channelId: z.string().min(1).optional(),
        remoteActorId: z.string().min(1).optional(),
      })
      .parse(req.body);
    if (body.channelId) await blockChannel(req.user!.id, body.channelId);
    else if (body.remoteActorId) await blockRemoteActor(req.user!.id, body.remoteActorId);
    else throw new ApiError(400, 'INVALID_TARGET', 'channelId oder remoteActorId nötig.');
    return reply.send(await listBlockedChannels(req.user!.id));
  });
  app.delete('/users/me/blocked-channels', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = z
      .object({
        channelId: z.string().min(1).optional(),
        remoteActorId: z.string().min(1).optional(),
      })
      .parse(req.body);
    if (body.channelId) await unblockChannel(req.user!.id, body.channelId);
    else if (body.remoteActorId) await unblockRemoteActor(req.user!.id, body.remoteActorId);
    else throw new ApiError(400, 'INVALID_TARGET', 'channelId oder remoteActorId nötig.');
    return reply.send(await listBlockedChannels(req.user!.id));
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
