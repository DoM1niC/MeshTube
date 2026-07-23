import type { FastifyPluginAsync } from 'fastify';
import { updateLiveStreamSchema } from '@meshtube/shared';
import { ApiError } from '../lib/errors.js';
import { randomToken } from '../lib/crypto.js';
import { getPath } from '../lib/mediamtx.js';
import { probeStream } from '../lib/liveProbe.js';
import { assertChannelEditor, findChannelById } from '../services/channels.js';
import { canViewChannel } from '../services/channelAccess.js';
import {
  canUserLivestream,
  ensureStream,
  findStreamWithChannel,
  listLiveStreams,
  rotateStreamKey,
  streamPath,
  streamViewers,
  toPublicLiveStream,
  toStudioLiveStream,
  updateLiveStream,
} from '../services/liveStreams.js';
import { getSettings } from '../services/settings.js';
import { storeTicketInMemory } from '../services/publishTickets.js';

const PUBLISH_TICKET_TTL_S = 120;

const liveRoutes: FastifyPluginAsync = async (app) => {
  // ── Öffentlich ─────────────────────────────────────────────────────

  // Live-Sektion (Startseite): alle laufenden Streams
  app.get('/live/feed', async (req, reply) => {
    const settings = await getSettings();
    if (!settings.livestreamingEnabled) return reply.send({ items: [] });
    return reply.send({ items: await listLiveStreams(req.user) });
  });

  // Watch-Seite /live/[handle]
  app.get('/live/:handle', async (req, reply) => {
    const { handle } = req.params as { handle: string };
    const settings = await getSettings();
    if (!settings.livestreamingEnabled) {
      throw new ApiError(404, 'NOT_FOUND', 'Livestreaming ist deaktiviert.');
    }
    const found = await findStreamWithChannel(handle.replace(/^@/, ''));
    if (!found) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    const isOwner =
      req.user !== null && (found.channel.userId === req.user.id || req.user.role === 'admin');
    if (found.channel.bannedAt !== null && !isOwner) {
      throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    }
    // Kanal-Sichtbarkeit gilt auch live — sonst wäre der Stream eines
    // privaten/Kreis-Kanals über den Handle für jeden abrufbar.
    if (!(await canViewChannel(found.channel, req.user))) {
      throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    }
    const viewers = await streamViewers(found.channel, found.stream);
    return reply.send(toPublicLiveStream(found.stream, found.channel, viewers, settings));
  });

  // Leichter Status-Poll (Watch-Seite: Zuschauerzahl + live/offline)
  app.get('/live/:handle/status', async (req, reply) => {
    const { handle } = req.params as { handle: string };
    const found = await findStreamWithChannel(handle.replace(/^@/, ''));
    if (!found) return reply.send({ status: 'offline', viewers: 0 });
    // Für Unberechtigte sieht der Kanal aus wie offline (keine Existenz-Aussage).
    if (!(await canViewChannel(found.channel, req.user))) {
      return reply.send({ status: 'offline', viewers: 0 });
    }
    const viewers = await streamViewers(found.channel, found.stream);
    return reply.send({ status: found.stream.status, viewers });
  });

  // ── Studio (Owner) ─────────────────────────────────────────────────

  // Stream-Konfiguration + Ingest-URLs eines eigenen Kanals
  app.get('/live/studio/:channelId', { preHandler: app.requireAuth }, async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
    const settings = await getSettings();
    const stream = await ensureStream(channel.id);
    const viewers = await streamViewers(channel, stream);
    const canStream = canUserLivestream(req.user!, settings);
    return reply.send(toStudioLiveStream(stream, channel, viewers, settings, canStream));
  });

  // Stream-Key erzeugen/rotieren (Klartext nur hier)
  app.post('/live/studio/:channelId/key', { preHandler: app.requireAuth }, async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    const key = await rotateStreamKey(req.user!, channelId);
    return reply.send({ key });
  });

  // Titel/Beschreibung/Aufnahme ändern (auch während des Streams)
  app.patch('/live/studio/:channelId', { preHandler: app.requireAuth }, async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    const patch = updateLiveStreamSchema.parse(req.body);
    const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
    await updateLiveStream(req.user!, channelId, patch);
    const settings = await getSettings();
    const stream = await ensureStream(channel.id);
    const viewers = await streamViewers(channel, stream);
    const canStream = canUserLivestream(req.user!, settings);
    return reply.send(toStudioLiveStream(stream, channel, viewers, settings, canStream));
  });

  // Kurzlebiges Ticket fürs Browser-Publishing (WHIP, Kamera/Screen) — der
  // Klartext-Key muss dafür nicht erneut angezeigt werden.
  app.post(
    '/live/studio/:channelId/publish-ticket',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const settings = await getSettings();
      if (!settings.livestreamingEnabled || !canUserLivestream(req.user!, settings)) {
        throw new ApiError(403, 'FORBIDDEN', 'Du darfst nicht streamen.');
      }
      await ensureStream(channel.id);
      const token = randomToken();
      // Valkey (multi-instanz) + in-memory (Fallback ohne Valkey)
      storeTicketInMemory(token, channel.id, PUBLISH_TICKET_TTL_S);
      await app.redis
        .set(`mtx_ticket:${token}`, channel.id, 'EX', PUBLISH_TICKET_TTL_S)
        .catch(() => {});
      const whipBase = settings.mediamtxWhipUrl.trim().replace(/\/+$/, '');
      return reply.send({
        token,
        whipUrl: whipBase ? `${whipBase}/${channel.handle}/whip` : '',
        expiresIn: PUBLISH_TICKET_TTL_S,
      });
    },
  );

  // Live-Statistik (Bitrate/Codec/Auflösung/Zuschauer) aus der MediaMTX-Control-API.
  // Bitrate berechnet der Client aus dem bytesReceived-Delta zweier Abfragen.
  app.get('/live/studio/:channelId/stats', { preHandler: app.requireAuth }, async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
    const stream = await ensureStream(channel.id);
    const path = await getPath(streamPath(channel));
    // Auflösung + FPS via ffprobe (best effort, gecacht) — auch für OBS/RTMP
    const probe = stream.status === 'live' ? await probeStream(streamPath(channel)) : null;
    return reply.send({
      status: stream.status,
      ready: path?.ready ?? false,
      tracks: path?.tracks ?? [],
      bytesReceived: path?.bytesReceived ?? 0,
      viewers: path?.readers?.length ?? 0,
      width: probe?.width ?? null,
      height: probe?.height ?? null,
      fps: probe?.fps ?? null,
      sampledAt: Date.now(),
      startedAt: stream.startedAt,
    });
  });
};

export default liveRoutes;
