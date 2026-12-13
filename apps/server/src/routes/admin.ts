import type { FastifyPluginAsync } from 'fastify';
import {
  createCategorySchema,
  instanceSettingsPatchSchema,
  reportStatusSchema,
  updateCategorySchema,
} from '@meshtube/shared';
import { z } from 'zod';
import { ApiError, errorBody } from '../lib/errors.js';
import {
  createCategory,
  deleteCategory,
  listCategoriesWithCounts,
  updateCategory,
} from '../services/categories.js';
import {
  audit,
  deleteUser,
  getStats,
  getStorageStats,
  listAllChannels,
  listAllVideos,
  listAuditActions,
  listAuditLog,
  listUsers,
  setChannelBanned,
  setUserBanned,
  setUserCanLivestream,
  setUserQuota,
  setUserRole,
} from '../services/admin.js';
import { deleteChannel, findChannelById, transferChannel } from '../services/channels.js';
import { killStream, listLiveStreams } from '../services/liveStreams.js';
import { listReports, resolveReportsForVideo, setReportStatus } from '../services/reports.js';
import { createRunner, deleteRunner, listRunners, setRunnerEnabled } from '../services/runners.js';
import { getSettings, updateSettings } from '../services/settings.js';
import {
  getJobLog,
  getVideoTranscodeLog,
  listRecentJobs,
  requeueAllFailedVideos,
  requeueJob,
  requeueVideo,
} from '../services/transcodeJobs.js';
import { findUserById } from '../services/users.js';
import {
  deleteAllFailedVideos,
  deleteVideo,
  findVideoById,
  updateVideo,
} from '../services/videos.js';

import { localeOf, tr } from '../lib/i18n.js';
// Secrets verlassen den Server nie — nur ob eines gesetzt ist.
function maskSettings(settings: Awaited<ReturnType<typeof getSettings>>) {
  const {
    oidcClientSecret,
    mediamtxAuthSecret,
    fcmServiceAccountJson,
    smtpUrl,
    ytdlpCookiesTxt,
    aiApiKey,
    ...rest
  } = settings;
  return {
    ...rest,
    oidcClientSecretSet: oidcClientSecret !== '',
    mediamtxAuthSecretSet: mediamtxAuthSecret !== '',
    fcmServiceAccountJsonSet: fcmServiceAccountJson !== '',
    smtpUrlSet: smtpUrl !== '',
    ytdlpCookiesTxtSet: ytdlpCookiesTxt !== '',
    aiApiKeySet: aiApiKey !== '',
  };
}

/** Die Bereinigung läuft nie zweimal gleichzeitig (Knopf im Admin) */
let cleanupRunning = false;

const adminRoutes: FastifyPluginAsync = async (app) => {
  // Grundzugang: Admins UND Moderatoren (Moderationsbereich). Reine
  // Verwaltungs-Routen (Einstellungen, Runner, Kategorien, Rollen, Kontingente,
  // Löschen/Übertragen) erzwingen zusätzlich requireAdmin.
  app.addHook('preHandler', app.requireModerator);
  const adminOnly = { preHandler: app.requireAdmin };

  app.get('/admin/settings', adminOnly, async (_req, reply) => {
    return reply.send(maskSettings(await getSettings()));
  });

  // Höheres bodyLimit als der 1-MiB-Default: eine reale ytdlpCookiesTxt kann
  // JSON-escaped mehrere hundert KB groß sein (siehe Schema-Kommentar).
  app.patch('/admin/settings', { ...adminOnly, bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const patch = instanceSettingsPatchSchema.parse(req.body);
    // Leeres Secret im Patch heißt "nicht ändern"
    if (patch.oidcClientSecret === '') delete patch.oidcClientSecret;
    if (patch.mediamtxAuthSecret === '') delete patch.mediamtxAuthSecret;
    if (patch.fcmServiceAccountJson === '') delete patch.fcmServiceAccountJson;
    if (patch.smtpUrl === '') delete patch.smtpUrl;
    // Leerer Cookie-Wert heißt „unverändert" — Löschen geht über den DELETE-Endpunkt.
    if (patch.ytdlpCookiesTxt === '') delete patch.ytdlpCookiesTxt;
    if (patch.aiApiKey === '') delete patch.aiApiKey;
    const next = await updateSettings(patch);
    await audit(req.user!, 'settings.update', undefined, Object.keys(patch).join(', '));
    // Auto-Untertitel umgestellt (oder der KI-Server): Was bisher keine Spur
    // hat, bekommt sie nachträglich — in Schüben, siehe captionBackfill.ts
    if (Object.keys(patch).some((key) => key.startsWith('autoCaption') || key.startsWith('ai'))) {
      const { continueCaptionBackfill } = await import('../services/captionBackfill.js');
      await continueCaptionBackfill({ recheck: true }).catch((err) =>
        req.log.warn({ err }, 'Nachrüsten der Untertitel fehlgeschlagen'),
      );
      // … und vorhandene automatische Spuren bekommen die Sprecherwechsel nachgetragen
      const { queueMissingSpeakerSplits } = await import('../services/captionSpeakers.js');
      await queueMissingSpeakerSplits().catch((err) =>
        req.log.warn({ err }, 'Sprecherwechsel konnten nicht eingereiht werden'),
      );
    }
    return reply.send(maskSettings(next));
  });

  // yt-dlp-Cookies entfernen (leerer PATCH-Wert bedeutet „unverändert").
  app.delete('/admin/settings/ytdlp-cookies', adminOnly, async (req, reply) => {
    await updateSettings({ ytdlpCookiesTxt: '' });
    await audit(req.user!, 'settings.update', undefined, 'ytdlpCookiesTxt entfernt');
    return reply.send({ ok: true });
  });

  // KI-Server prüfen: Modelle abfragen und eine kurze Antwort holen. Nimmt die
  // GESPEICHERTEN Einstellungen — erst speichern, dann testen.
  app.post('/admin/settings/test-ai', adminOnly, async (_req, reply) => {
    const { testAiServer } = await import('../services/ai.js');
    return reply.send(await testAiServer());
  });

  // Bereinigung sofort starten statt auf den stündlichen Lauf zu warten —
  // derselbe Durchgang (services/retention.ts), mit den GESPEICHERTEN Fristen.
  // Nicht zweimal gleichzeitig: Die Portionen griffen sonst dieselben Zeilen.
  app.post('/admin/maintenance/cleanup', adminOnly, async (req, reply) => {
    if (cleanupRunning) {
      throw new ApiError(409, 'CLEANUP_RUNNING', 'Die Bereinigung läuft bereits.');
    }
    cleanupRunning = true;
    try {
      const { runRetention } = await import('../services/retention.js');
      const result = await runRetention(req.log);
      await audit(req.user!, 'maintenance.cleanup', undefined, JSON.stringify(result));
      return await reply.send(result);
    } finally {
      cleanupRunning = false;
    }
  });

  // SMTP-Konfiguration prüfen: Test-Mail an die eigene Admin-Adresse
  app.post('/admin/settings/test-mail', adminOnly, async (req, reply) => {
    const { mailEnabled, sendMail } = await import('../services/mail.js');
    if (!(await mailEnabled())) {
      throw new ApiError(400, 'MAIL_NOT_CONFIGURED', 'SMTP ist nicht konfiguriert.');
    }
    try {
      const { instanceName } = await getSettings();
      const locale = localeOf(req);
      await sendMail({
        to: req.user!.email,
        subject: tr('{instance}: Test-Mail', locale, { instance: instanceName }),
        text: tr('Der SMTP-Versand deiner Instanz „{instance}" funktioniert. ✔', locale, {
          instance: instanceName,
        }),
      });
    } catch (err) {
      throw new ApiError(502, 'MAIL_SEND_FAILED', 'Versand fehlgeschlagen: {reason}', {
        // Die Ursache kommt vom Mailserver (meist Englisch) und bleibt, wie sie ist
        reason: (locale) =>
          err instanceof Error ? err.message.slice(0, 300) : tr('Unbekannt', locale),
      });
    }
    return reply.send({ ok: true });
  });

  // --- Transcoding-Runner ---

  app.get('/admin/runners', adminOnly, async (_req, reply) => {
    return reply.send(await listRunners());
  });

  app.post('/admin/runners', adminOnly, async (req, reply) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(64) }).parse(req.body);
    const { runner, token } = await createRunner(name);
    await audit(req.user!, 'runner.create', { type: 'runner', id: runner.id }, runner.name);
    // Token wird nur EINMAL im Klartext ausgegeben
    return reply.code(201).send({ id: runner.id, name: runner.name, token });
  });

  // Runner (de)aktivieren: deaktiviert bekommt er keine NEUEN Jobs mehr,
  // ein laufender Job läuft noch zu Ende (Drain).
  app.patch('/admin/runners/:id', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    const runner = await setRunnerEnabled(id, enabled);
    if (!runner) throw new ApiError(404, 'NOT_FOUND', 'Runner nicht gefunden.');
    await audit(
      req.user!,
      enabled ? 'runner.enable' : 'runner.disable',
      { type: 'runner', id },
      runner.name,
    );
    return reply.send({ ok: true });
  });

  app.delete('/admin/runners/:id', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteRunner(id);
    await audit(req.user!, 'runner.delete', { type: 'runner', id });
    return reply.send({ ok: true });
  });

  // --- Transcoding-Jobs (Runner-Tab): Liste + Einzel-Log ---

  app.get('/admin/jobs', adminOnly, async (req, reply) => {
    const { status, cursor } = z
      .object({
        status: z.enum(['pending', 'processing', 'done', 'failed']).optional(),
        // „cursor" = Offset (wie bei /admin/channels|videos|users).
        cursor: z.coerce.number().int().nonnegative().optional(),
      })
      .parse(req.query);
    return reply.send(await listRecentJobs({ status, offset: cursor }));
  });

  app.get('/admin/jobs/:id/log', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const job = await getJobLog(id);
    if (!job) {
      return reply.code(404).send(errorBody(req, 'NOT_FOUND', 'Job nicht gefunden.'));
    }
    return reply.send(job);
  });

  // Job manuell zurücksetzen (z. B. festhängender „processing"-Job) → neu einreihen.
  app.post('/admin/jobs/:id/requeue', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const videoId = await requeueJob(id);
    if (!videoId) {
      return reply.code(404).send(errorBody(req, 'NOT_FOUND', 'Job nicht gefunden.'));
    }
    await audit(req.user!, 'job.requeue', { type: 'video', id: videoId });
    return reply.send({ ok: true });
  });

  // --- Video-Kategorien ---

  app.get('/admin/categories', adminOnly, async (_req, reply) => {
    return reply.send(await listCategoriesWithCounts());
  });

  app.post('/admin/categories', adminOnly, async (req, reply) => {
    const body = createCategorySchema.parse(req.body);
    const category = await createCategory(body);
    await audit(req.user!, 'category.create', { type: 'category', id: category.id }, category.name);
    return reply.code(201).send(category);
  });

  app.patch('/admin/categories/:id', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const patch = updateCategorySchema.parse(req.body);
    const category = await updateCategory(id, patch);
    await audit(req.user!, 'category.update', { type: 'category', id }, category.name);
    return reply.send(category);
  });

  app.delete('/admin/categories/:id', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteCategory(id);
    await audit(req.user!, 'category.delete', { type: 'category', id });
    return reply.send({ ok: true });
  });

  // --- Dashboard & Audit ---

  app.get('/admin/stats', async (_req, reply) => reply.send(await getStats()));

  // Speicher-/Auslastungsübersicht (nur Admins — Infrastruktur-Kennzahlen)
  app.get('/admin/storage', adminOnly, async (_req, reply) => reply.send(await getStorageStats()));

  app.get('/admin/audit', async (req, reply) => {
    const { action, q, limit } = z
      .object({
        action: z.string().max(64).optional(),
        q: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      })
      .parse(req.query);
    const [entries, actions] = await Promise.all([
      listAuditLog({ action, q, limit }),
      listAuditActions(),
    ]);
    return reply.send({ entries, actions });
  });

  // --- Nutzerverwaltung ---

  app.get('/admin/users', async (req, reply) => {
    const query = z
      .object({
        q: z.string().max(100).optional(),
        cursor: z.coerce.number().int().nonnegative().optional(),
        sort: z.string().max(30).optional(),
        dir: z.enum(['asc', 'desc']).optional(),
      })
      .parse(req.query);
    return reply.send(
      await listUsers({ q: query.q, offset: query.cursor, sort: query.sort, dir: query.dir }),
    );
  });

  app.patch('/admin/users/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({
        role: z.enum(['admin', 'moderator', 'user']).optional(),
        banned: z.boolean().optional(),
        canLivestream: z.boolean().optional(),
        // Bytes; -1 = unbegrenzt
        videoQuotaBytes: z.number().int().min(-1).max(1_000_000_000_000_000).optional(),
        videoQuotaDailyBytes: z.number().int().min(-1).max(1_000_000_000_000_000).optional(),
      })
      .parse(req.body);
    // Moderatoren dürfen NUR sperren/entsperren — Rollen, Streaming-Freigabe
    // und Kontingente sind Verwaltung (Admin).
    const adminFields =
      body.role !== undefined ||
      body.canLivestream !== undefined ||
      body.videoQuotaBytes !== undefined ||
      body.videoQuotaDailyBytes !== undefined;
    if (adminFields && req.user!.role !== 'admin') {
      throw new ApiError(403, 'FORBIDDEN', 'Admin-Rechte erforderlich.');
    }
    if (body.role !== undefined) await setUserRole(req.user!, id, body.role);
    if (body.banned !== undefined) await setUserBanned(req.user!, id, body.banned);
    if (body.canLivestream !== undefined)
      await setUserCanLivestream(req.user!, id, body.canLivestream);
    if (body.videoQuotaBytes !== undefined || body.videoQuotaDailyBytes !== undefined) {
      await setUserQuota(req.user!, id, {
        ...(body.videoQuotaBytes !== undefined ? { videoQuotaBytes: body.videoQuotaBytes } : {}),
        ...(body.videoQuotaDailyBytes !== undefined
          ? { videoQuotaDailyBytes: body.videoQuotaDailyBytes }
          : {}),
      });
    }
    return reply.send({ ok: true });
  });

  app.delete('/admin/users/:id', adminOnly, async (req, reply) => {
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
        cursor: z.coerce.number().int().nonnegative().optional(),
        sort: z.string().max(30).optional(),
        dir: z.enum(['asc', 'desc']).optional(),
      })
      .parse(req.query);
    return reply.send(
      await listAllVideos({
        status: query.status,
        q: query.q,
        offset: query.cursor,
        sort: query.sort,
        dir: query.dir,
      }),
    );
  });

  app.delete('/admin/videos/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const video = await findVideoById(id);
    // deleteVideo erlaubt Admins den Zugriff auf fremde Videos
    await deleteVideo(req.user!, id);
    await audit(req.user!, 'video.delete', { type: 'video', id }, video?.title);
    return reply.send({ ok: true });
  });

  // Video auf einen beliebigen Kanal verschieben (Besitzerwechsel möglich).
  // updateVideo lässt Admins auf fremde Kanäle verschieben.
  app.post('/admin/videos/:id/move', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { channelId } = z.object({ channelId: z.string().min(1) }).parse(req.body);
    const target = await findChannelById(channelId);
    const video = await updateVideo(req.user!, id, { channelId });
    await audit(
      req.user!,
      'video.move',
      { type: 'video', id },
      target ? `→ @${target.handle}` : channelId,
    );
    return reply.send(video);
  });

  // Alle fehlgeschlagenen Videos auf einmal neu einreihen. Kein Pfad-Konflikt mit
  // /admin/videos/:id/retry (andere Segmentzahl).
  app.post('/admin/videos/retry-all-failed', async (req, reply) => {
    const result = await requeueAllFailedVideos();
    await audit(
      req.user!,
      'video.retryAllFailed',
      undefined,
      `${result.requeued} neu eingereiht, ${result.skipped} übersprungen`,
    );
    return reply.send(result);
  });

  // Alle fehlgeschlagenen Videos LÖSCHEN (statt neu einreihen) — für Importe,
  // die dauerhaft scheitern (Quelle weg, Geoblock) und die Liste nur zumüllen.
  // Läuft über deleteVideo, damit Mediendateien, Suchindex, Playlist-Einträge
  // und ggf. die Föderations-Löschung denselben Weg gehen wie beim Einzelfall.
  app.post('/admin/videos/delete-all-failed', async (req, reply) => {
    const result = await deleteAllFailedVideos(req.user!);
    await audit(
      req.user!,
      'video.deleteAllFailed',
      undefined,
      `${result.deleted} gelöscht, ${result.skipped} übersprungen`,
    );
    return reply.send(result);
  });

  // Fehlgeschlagenes Video erneut verarbeiten (Import/Transcode neu einreihen).
  app.post('/admin/videos/:id/retry', async (req, reply) => {
    const { id } = req.params as { id: string };
    await requeueVideo(id);
    await audit(req.user!, 'video.retry', { type: 'video', id });
    return reply.send({ ok: true });
  });

  // Transcoding-Log eines Videos (neuester Job) zum Nachprüfen im Admin.
  app.get('/admin/videos/:id/transcode-log', async (req, reply) => {
    const { id } = req.params as { id: string };
    const job = await getVideoTranscodeLog(id);
    if (!job) {
      return reply.code(404).send(errorBody(req, 'NOT_FOUND', 'Kein Transcoding-Job gefunden.'));
    }
    return reply.send(job);
  });

  // --- Meldungen (Reports) ---

  app.get('/admin/reports', async (req, reply) => {
    const { status } = z.object({ status: reportStatusSchema.optional() }).parse(req.query);
    return reply.send(await listReports(status ?? 'open'));
  });

  app.patch('/admin/reports/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { status } = z.object({ status: z.enum(['resolved', 'dismissed']) }).parse(req.body);
    await setReportStatus(req.user!, id, status);
    await audit(req.user!, `report.${status}`, { type: 'report', id });
    return reply.send({ ok: true });
  });

  // Alle offenen Meldungen eines Videos auf einmal abschließen.
  app.post('/admin/reports/video/:videoId/resolve', async (req, reply) => {
    const { videoId } = req.params as { videoId: string };
    const { status } = z.object({ status: z.enum(['resolved', 'dismissed']) }).parse(req.body);
    await resolveReportsForVideo(req.user!, videoId, status);
    await audit(req.user!, `report.${status}`, { type: 'video', id: videoId }, 'alle Meldungen');
    return reply.send({ ok: true });
  });

  // --- Livestreams ---

  // Laufende Streams (Moderation)
  app.get('/admin/live', async (req, reply) => {
    // Admin sieht bewusst alles — channelViewableSql() lässt role=admin durch.
    return reply.send(await listLiveStreams(req.user));
  });

  // Laufenden Stream zwangsweise beenden (MediaMTX-Publisher kicken + offline)
  app.post('/admin/live/:channelId/kill', async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    const channel = await findChannelById(channelId);
    if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    await killStream(channel, req.log);
    await audit(req.user!, 'live.kill', { type: 'channel', id: channelId }, channel.handle);
    return reply.send({ ok: true });
  });

  // --- Föderation: fremde Fediverse-Quellen (PeerTube & Co.) ---
  //
  // Zwei Richtungen, bewusst getrennt aufgelistet:
  //   „Abonniert"  — unsere Instanz folgt einer fremden Quelle
  //   „Abonnenten" — eine fremde Instanz folgt einem unserer Kanäle
  // Eingehende Follows nimmt MeshTube automatisch an (Accept), es gibt also
  // keine Warteschlange; „Entfernen" ist hier die Ablehnung.

  app.get('/admin/federation', adminOnly, async (_req, reply) => {
    const { federationOverview, listRemoteFollowers, listRemoteSources } =
      await import('../services/federationAdmin.js');
    const { listRemoteMediaHosts } = await import('../services/remoteMediaHosts.js');
    return reply.send({
      overview: await federationOverview(),
      sources: await listRemoteSources(),
      followers: await listRemoteFollowers(),
      mediaHosts: await listRemoteMediaHosts(),
    });
  });

  // --- Föderation: Medien-Auslieferung je fremdem Host ---
  //
  // Normalfall ist der Direktabruf durch den Browser. Scheitert der (kaputte
  // CORS-Header, http-Instanz, Hotlink-Schutz), liefert diese Instanz die
  // HLS-Dateien selbst aus. Erkannt wird das automatisch; hier lässt es sich
  // pro Host erzwingen oder verbieten.

  app.patch('/admin/federation/media-hosts/:host', adminOnly, async (req, reply) => {
    const { host } = req.params as { host: string };
    const { mode } = z.object({ mode: z.enum(['auto', 'always', 'never']) }).parse(req.body);
    const { setRemoteMediaHostMode } = await import('../services/remoteMediaHosts.js');
    const decoded = decodeURIComponent(host);
    let updated;
    try {
      updated = await setRemoteMediaHostMode(decoded, mode);
    } catch {
      throw new ApiError(404, 'NOT_FOUND', 'Dieser Medien-Host ist nicht bekannt.');
    }
    await audit(req.user!, 'federation.mediahost.mode', { type: 'domain', id: decoded }, mode);
    return reply.send(updated);
  });

  // Sofort neu prüfen (der automatische Turnus ist täglich) — der Admin sieht
  // das Ergebnis direkt, statt raten zu müssen, ob die Gegenseite repariert ist.
  app.post('/admin/federation/media-hosts/:host/recheck', adminOnly, async (req, reply) => {
    const { host } = req.params as { host: string };
    const { recheckRemoteMediaHost } = await import('../services/remoteMediaHosts.js');
    const decoded = decodeURIComponent(host);
    try {
      return reply.send(await recheckRemoteMediaHost(decoded));
    } catch {
      throw new ApiError(404, 'NOT_FOUND', 'Dieser Medien-Host ist nicht bekannt.');
    }
  });

  // Lokale Abonnenten einer Quelle — beantwortet „warum ist die überhaupt hier?"
  app.get('/admin/federation/sources/:id/subscribers', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { remoteSourceSubscribers } = await import('../services/federationAdmin.js');
    return reply.send({ items: await remoteSourceSubscribers(id) });
  });

  // Quelle vollständig entfernen: Undo-Follow raus, dann Videos, Abos und
  // eingehende Follows abräumen.
  app.delete('/admin/federation/sources/:id', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { removeRemoteSource } = await import('../services/federationAdmin.js');
    const removed = await removeRemoteSource(id, req.log);
    await audit(
      req.user!,
      'federation.source.remove',
      { type: 'remote-actor', id },
      removed.handle,
    );
    return reply.send({ ok: true });
  });

  // Nur die eingehende Verbindung kappen (fremde Instanz folgt uns nicht mehr).
  // Ohne channelId gilt es für alle unsere Kanäle.
  app.delete('/admin/federation/followers/:id', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { channelId } = z
      .object({ channelId: z.string().min(1).optional() })
      .parse(req.query ?? {});
    const { removeRemoteFollower } = await import('../services/federationAdmin.js');
    await removeRemoteFollower(id, channelId);
    await audit(req.user!, 'federation.follower.remove', { type: 'remote-actor', id }, channelId);
    return reply.send({ ok: true });
  });

  // Domain sperren UND alles von dort entfernen — eine Sperre, die Bestehendes
  // stehen lässt, wäre als Moderationsaktion wertlos.
  app.post('/admin/federation/blocked-domains', adminOnly, async (req, reply) => {
    const { domain } = z.object({ domain: z.string().trim().min(3).max(253) }).parse(req.body);
    const { blockRemoteDomain } = await import('../services/federationAdmin.js');
    const { removed } = await blockRemoteDomain(domain, req.log);
    await audit(
      req.user!,
      'federation.domain.block',
      { type: 'domain', id: domain },
      `${removed} Quelle(n) entfernt`,
    );
    return reply.send({ ok: true, removed });
  });

  app.delete('/admin/federation/blocked-domains/:domain', adminOnly, async (req, reply) => {
    const { domain } = req.params as { domain: string };
    const { unblockRemoteDomain } = await import('../services/federationAdmin.js');
    await unblockRemoteDomain(domain);
    await audit(req.user!, 'federation.domain.unblock', { type: 'domain', id: domain });
    return reply.send({ ok: true });
  });

  // --- Kanal-Moderation ---

  app.get('/admin/channels', async (req, reply) => {
    const query = z
      .object({
        q: z.string().max(100).optional(),
        cursor: z.coerce.number().int().nonnegative().optional(),
        sort: z.string().max(30).optional(),
        dir: z.enum(['asc', 'desc']).optional(),
      })
      .parse(req.query);
    return reply.send(
      await listAllChannels({ q: query.q, offset: query.cursor, sort: query.sort, dir: query.dir }),
    );
  });

  app.patch('/admin/channels/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { banned } = z.object({ banned: z.boolean() }).parse(req.body);
    await setChannelBanned(req.user!, id, banned);
    return reply.send({ ok: true });
  });

  app.delete('/admin/channels/:id', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const channel = await findChannelById(id);
    await deleteChannel(req.user!, id);
    await audit(req.user!, 'channel.delete', { type: 'channel', id }, channel?.handle);
    return reply.send({ ok: true });
  });

  // Kanal an einen beliebigen Nutzer übertragen (Inhaberwechsel).
  // transferChannel schützt den Standard-Kanal und lehnt den bisherigen Inhaber ab.
  app.post('/admin/channels/:id/transfer', adminOnly, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { userId } = z.object({ userId: z.string().min(1) }).parse(req.body);
    const channel = await findChannelById(id);
    if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    const target = await findUserById(userId);
    if (!target) throw new ApiError(404, 'USER_NOT_FOUND', 'Nutzer nicht gefunden.');
    await transferChannel(channel, target.id);
    await audit(
      req.user!,
      'channel.transfer',
      { type: 'channel', id },
      `@${channel.handle} → ${target.email}`,
    );
    return reply.send({ ok: true });
  });
};

export default adminRoutes;
