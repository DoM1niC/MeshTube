import type { FastifyPluginAsync } from 'fastify';
import { rkey } from '../lib/redisKeys.js';
import { z } from 'zod';
import {
  createLiveDestinationSchema,
  inviteLiveCollaboratorSchema,
  liveUnlockSchema,
  updateLiveDestinationSchema,
  updateLiveStreamSchema,
} from '@meshtube/shared';
import { isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { randomToken } from '../lib/crypto.js';
import {
  getPath,
  pathBytesReceived,
  pathCodecs,
  pathReady,
  pathVideoDimensions,
} from '../lib/mediamtx.js';
import { probeStream } from '../lib/liveProbe.js';
import { assertChannelEditor, findChannelById } from '../services/channels.js';
import { canViewChannel } from '../services/channelAccess.js';
import {
  addLiveAudienceMember,
  listLiveAudienceMembers,
  removeLiveAudienceMember,
  searchUsersForLiveAudience,
  unlockLiveStream,
} from '../services/liveAccess.js';
import {
  acceptedLiveCollaborators,
  inviteLiveCollaborator,
  listLiveCollaborators,
  listLiveInvitesForUser,
  removeLiveCollaborator,
  respondLiveCollaboration,
} from '../services/liveCollaborators.js';
import {
  createLiveDestination,
  deleteLiveDestination,
  listLiveDestinations,
  updateLiveDestination,
} from '../services/liveRestream.js';
import {
  canUserLivestream,
  endStreamByEditor,
  ensureStream,
  findStreamWithChannel,
  grantLiveView,
  listLiveStreams,
  rotateStreamKey,
  streamPath,
  streamViewers,
  toPublicLiveStream,
  toStudioLiveStream,
  updateLiveStream,
} from '../services/liveStreams.js';
import { getLiveIngestHealth } from '../services/liveHealth.js';
import { countViewers } from '../services/liveViewers.js';
import { getSettings } from '../services/settings.js';
import { storeTicketInMemory } from '../services/publishTickets.js';

const PUBLISH_TICKET_TTL_S = 120;

const liveRoutes: FastifyPluginAsync = async (app) => {
  // ── Öffentlich ─────────────────────────────────────────────────────

  // Live-Sektion (Startseite): alle laufenden Streams
  app.get('/live/feed', { config: { apiScopes: ['live:read'] } }, async (req, reply) => {
    const settings = await getSettings();
    if (!settings.livestreamingEnabled) return reply.send({ items: [] });
    return reply.send({ items: await listLiveStreams(req.user) });
  });

  // Watch-Seite /live/[handle].
  //
  // `ticket` ist ein bereits erworbenes Wiedergabe-Ticket (Passwort-Freischaltung
  // im sessionStorage) — damit überlebt eine Freischaltung das Neuladen der Seite.
  app.get('/live/:handle', { config: { apiScopes: ['live:read'] } }, async (req, reply) => {
    const { handle } = req.params as { handle: string };
    const { ticket } = req.query as { ticket?: string };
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
    // Stream-eigener Schutz: 404 wäre hier falsch — der Kanal DARF gesehen
    // werden, nur der Stream nicht. Die Seite braucht Titel und Kanalkopf, um
    // den Passwort-Schirm überhaupt sinnvoll zeigen zu können.
    const grant = await grantLiveView(found.stream, found.channel, req.user, ticket);
    const viewers = await streamViewers(found.channel, found.stream);
    return reply.send(
      toPublicLiveStream(
        found.stream,
        found.channel,
        viewers,
        settings,
        grant,
        await acceptedLiveCollaborators(found.stream.id),
      ),
    );
  });

  // Stream mit Passwort freischalten. Antwort ist das Wiedergabe-Ticket; der
  // Client hebt es je Kanal im sessionStorage auf.
  app.post(
    '/live/:handle/unlock',
    isTest ? {} : { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { handle } = req.params as { handle: string };
      const { password } = liveUnlockSchema.parse(req.body);
      const settings = await getSettings();
      if (!settings.livestreamingEnabled) {
        throw new ApiError(404, 'NOT_FOUND', 'Livestreaming ist deaktiviert.');
      }
      const found = await findStreamWithChannel(handle.replace(/^@/, ''));
      if (!found || found.channel.bannedAt !== null) {
        throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
      }
      if (!(await canViewChannel(found.channel, req.user))) {
        throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
      }
      const ticket = unlockLiveStream(found.stream, found.channel, password);
      if (!ticket) throw new ApiError(403, 'WRONG_PASSWORD', 'Passwort stimmt nicht.');
      const viewers = await streamViewers(found.channel, found.stream);
      return reply.send(
        toPublicLiveStream(
          found.stream,
          found.channel,
          viewers,
          settings,
          { allowed: true, reason: null, ticket },
          await acceptedLiveCollaborators(found.stream.id),
        ),
      );
    },
  );

  // Leichter Status-Poll (Watch-Seite: Zuschauerzahl + live/offline)
  app.get('/live/:handle/status', { config: { apiScopes: ['live:read'] } }, async (req, reply) => {
    const { handle } = req.params as { handle: string };
    const { ticket } = req.query as { ticket?: string };
    const found = await findStreamWithChannel(handle.replace(/^@/, ''));
    if (!found) return reply.send({ status: 'offline', viewers: 0 });
    // Für Unberechtigte sieht der Kanal aus wie offline (keine Existenz-Aussage).
    if (!(await canViewChannel(found.channel, req.user))) {
      return reply.send({ status: 'offline', viewers: 0 });
    }
    const grant = await grantLiveView(found.stream, found.channel, req.user, ticket);
    if (!grant.allowed) return reply.send({ status: 'offline', viewers: 0, locked: true });
    const viewers = await streamViewers(found.channel, found.stream);
    // Gnadenfrist: Streamer kurz weg — Player zeigen „geht gleich weiter"
    const reconnecting = found.stream.status === 'live' && found.stream.offlineSince !== null;
    return reply.send({ status: found.stream.status, viewers, reconnecting });
  });

  // ── Studio (Owner) ─────────────────────────────────────────────────

  // Stream-Konfiguration + Ingest-URLs eines eigenen Kanals
  app.get(
    '/live/studio/:channelId',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:read'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const settings = await getSettings();
      const stream = await ensureStream(channel.id);
      const viewers = await streamViewers(channel, stream);
      const canStream = canUserLivestream(req.user!, settings);
      return reply.send(toStudioLiveStream(stream, channel, viewers, settings, canStream));
    },
  );

  // Stream-Key erzeugen/rotieren (Klartext nur hier)
  app.post(
    '/live/studio/:channelId/key',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:write'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const key = await rotateStreamKey(req.user!, channelId);
      return reply.send({ key });
    },
  );

  // Titel/Beschreibung/Aufnahme ändern (auch während des Streams)
  app.patch(
    '/live/studio/:channelId',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:write'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const patch = updateLiveStreamSchema.parse(req.body);
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      await updateLiveStream(req.user!, channelId, patch);
      const settings = await getSettings();
      const stream = await ensureStream(channel.id);
      const viewers = await streamViewers(channel, stream);
      const canStream = canUserLivestream(req.user!, settings);
      return reply.send(toStudioLiveStream(stream, channel, viewers, settings, canStream));
    },
  );

  /**
   * Ingest-Gesundheit des eigenen Streams (Studio-Dashboard).
   *
   * Nur für Kanalverwalter: Bitrate, Paketverlust und Encoder-Kennung sagen
   * etwas über die LEITUNG und die Software des Streamers aus — das geht
   * Zuschauer nichts an. Jeder Aufruf zieht (gedrosselt) einen frischen
   * Messpunkt, damit ein offenes Dashboard eine feinere Auflösung bekommt als
   * der 15-s-Reconciler im Hintergrund.
   */
  app.get(
    '/live/studio/:channelId/health',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:read'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      return reply.send(await getLiveIngestHealth(channel.id, channel.handle));
    },
  );

  /**
   * Der Streamer beendet selbst. Trennt den Publisher und beendet SOFORT —
   * ohne die Gnadenfrist, die sonst auf ein Wiederverbinden wartet. Studio und
   * App rufen das nach „Stream beenden" auf; OBS-Nutzer können es im Dashboard.
   */
  app.post(
    '/live/studio/:channelId/end',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:write'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const stream = await endStreamByEditor(req.user!, channelId, req.log);
      const channel = (await findChannelById(channelId))!;
      const settings = await getSettings();
      const canStream = canUserLivestream(req.user!, settings);
      return reply.send(toStudioLiveStream(stream, channel, 0, settings, canStream));
    },
  );

  // ── Multistreaming (Weiterleitung an weitere Plattformen) ──────────
  // Bewusst OHNE apiScopes: Ein API-Token könnte sonst den Stream an ein
  // beliebiges eigenes Ziel umleiten — das bleibt einer echten Anmeldung
  // vorbehalten (Default-Deny in plugins/auth.ts).

  app.get(
    '/live/studio/:channelId/destinations',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      return reply.send(await listLiveDestinations(req.user!, channelId));
    },
  );

  app.post(
    '/live/studio/:channelId/destinations',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const body = createLiveDestinationSchema.parse(req.body);
      return reply.code(201).send(await createLiveDestination(req.user!, channelId, body, req.log));
    },
  );

  app.patch(
    '/live/studio/:channelId/destinations/:id',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId, id } = req.params as { channelId: string; id: string };
      const patch = updateLiveDestinationSchema.parse(req.body);
      return reply.send(await updateLiveDestination(req.user!, channelId, id, patch, req.log));
    },
  );

  app.delete(
    '/live/studio/:channelId/destinations/:id',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId, id } = req.params as { channelId: string; id: string };
      return reply.send(await deleteLiveDestination(req.user!, channelId, id, req.log));
    },
  );

  // ── Live-Kreis (access='circle') ───────────────────────────────────
  // Eigene Mitgliederliste je STREAM, nicht die des Kanals: ein öffentlicher
  // Kanal soll einzelne Streams an einen geschlossenen Kreis senden können.

  app.get(
    '/live/studio/:channelId/audience-members',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:read'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const stream = await ensureStream(channel.id);
      return reply.send(await listLiveAudienceMembers(stream.id));
    },
  );

  // Nutzersuche für den Kreis-Picker. Bewusst hinter der Kanalverwaltung —
  // sonst wäre es ein offenes Nutzerverzeichnis der Instanz.
  app.get(
    '/live/studio/:channelId/audience-search',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const { q } = req.query as { q?: string };
      await assertChannelEditor(await findChannelById(channelId), req.user!);
      return reply.send(await searchUsersForLiveAudience(q ?? ''));
    },
  );

  app.post(
    '/live/studio/:channelId/audience-members',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:write'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const { userId } = z.object({ userId: z.string().min(1) }).parse(req.body);
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const stream = await ensureStream(channel.id);
      await addLiveAudienceMember(stream.id, userId);
      return reply.send({ ok: true });
    },
  );

  app.delete(
    '/live/studio/:channelId/audience-members/:userId',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:write'] } },
    async (req, reply) => {
      const { channelId, userId } = req.params as { channelId: string; userId: string };
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const stream = await ensureStream(channel.id);
      await removeLiveAudienceMember(stream.id, userId);
      return reply.send({ ok: true });
    },
  );

  // ── Mit-Streamer („gemeinsam mit …") ───────────────────────────────

  app.get(
    '/live/studio/:channelId/collaborators',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:read'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const stream = await ensureStream(channel.id);
      return reply.send(await listLiveCollaborators(stream.id));
    },
  );

  app.post(
    '/live/studio/:channelId/collaborators',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:write'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const { handle } = inviteLiveCollaboratorSchema.parse(req.body);
      await inviteLiveCollaborator(req.user!, channelId, handle);
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const stream = await ensureStream(channel.id);
      return reply.send(await listLiveCollaborators(stream.id));
    },
  );

  app.delete(
    '/live/studio/:channelId/collaborators/:collabChannelId',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:write'] } },
    async (req, reply) => {
      const { channelId, collabChannelId } = req.params as {
        channelId: string;
        collabChannelId: string;
      };
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const stream = await ensureStream(channel.id);
      await removeLiveCollaborator(req.user!, stream.id, collabChannelId);
      return reply.send({ ok: true });
    },
  );

  // Offene Einladungen an die eigenen Kanäle (Studio → Einladungen)
  app.get('/live/collab-invites', { preHandler: app.requireAuth }, async (req, reply) => {
    return reply.send(await listLiveInvitesForUser(req.user!));
  });

  app.post(
    '/live/collab-invites/:streamId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { streamId } = req.params as { streamId: string };
      const { channelId, accept } = z
        .object({ channelId: z.string().min(1), accept: z.boolean() })
        .parse(req.body);
      await respondLiveCollaboration(req.user!, streamId, channelId, accept);
      return reply.send({ ok: true });
    },
  );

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
        .set(rkey(`mtx_ticket:${token}`), channel.id, 'EX', PUBLISH_TICKET_TTL_S)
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
  app.get(
    '/live/studio/:channelId/stats',
    { preHandler: app.requireAuth, config: { apiScopes: ['live:read'] } },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const stream = await ensureStream(channel.id);
      const path = await getPath(streamPath(channel));
      // Zeitmarke gehört zum bytesReceived-Stand — der Client rechnet daraus
      // das Bitrate-Delta, jede spätere Stempelung verfälscht es.
      const sampledAt = Date.now();
      // Auflösung bevorzugt aus der Control-API (tracks2.codecProps);
      // ffprobe bleibt Fallback für ältere MediaMTX-Versionen und liefert FPS.
      const dims = path ? pathVideoDimensions(path) : null;
      const probe = stream.status === 'live' ? probeStream(streamPath(channel)) : null;
      return reply.send({
        status: stream.status,
        ready: path ? pathReady(path) : false,
        tracks: path ? pathCodecs(path) : [],
        bytesReceived: path ? pathBytesReceived(path) : 0,
        // Dieselbe Zählung wie überall sonst (countViewers): `readers.length`
        // zählt auch unsere eigenen ffmpeg-Zugriffe und inaktive HLS-Sessions
        // mit — das Dashboard zeigte damit mehr Zuschauer als die Live-Seite.
        viewers: path ? await countViewers(streamPath(channel)) : 0,
        width: dims?.width ?? probe?.width ?? null,
        height: dims?.height ?? probe?.height ?? null,
        fps: probe?.fps ?? null,
        sampledAt,
        startedAt: stream.startedAt,
        // Publisher weg, Gnadenfrist läuft (Stream wartet auf Wiederverbindung)
        reconnecting: stream.status === 'live' && stream.offlineSince !== null,
      });
    },
  );
};

export default liveRoutes;
