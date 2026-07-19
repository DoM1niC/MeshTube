import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import { db } from '../db/index.js';
import { channels, follows, remoteActors, videos, watchHistory } from '../db/schema.js';
import { isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { findChannelById, toPublicChannel } from '../services/channels.js';
import {
  followRemoteActor,
  refreshUserRemoteVideos,
  resolveRemoteHandle,
  unfollowRemoteActor,
} from '../services/federation.js';
import { toPublicVideo } from '../services/videos.js';

const subscriptionRoutes: FastifyPluginAsync = async (app) => {
  // ── Abonnieren ─────────────────────────────────────────────────────

  // Lokalen Kanal abonnieren
  app.post('/subscriptions/channel/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const channel = await findChannelById(id);
    if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    if (channel.userId === req.user!.id) {
      throw new ApiError(400, 'OWN_CHANNEL', 'Den eigenen Kanal kannst du nicht abonnieren.');
    }
    await db
      .insert(follows)
      .values({ id: uuidv7(), userId: req.user!.id, channelId: id, createdAt: Date.now() })
      .onConflictDoNothing();
    return reply.send({ subscribed: true });
  });

  app.delete('/subscriptions/channel/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await db
      .delete(follows)
      .where(and(eq(follows.userId, req.user!.id), eq(follows.channelId, id)));
    return reply.send({ subscribed: false });
  });

  // Remote-Kanal abonnieren: "name@domain" oder Actor-URL
  app.post('/subscriptions/remote', { preHandler: app.requireAuth }, async (req, reply) => {
    const { handle } = z.object({ handle: z.string().min(3).max(255) }).parse(req.body);
    const actorUri = handle.startsWith('http') ? handle : await resolveRemoteHandle(handle);
    if (!actorUri) {
      throw new ApiError(404, 'REMOTE_NOT_FOUND', 'Konnte den Remote-Kanal nicht auflösen.');
    }
    const remote = await followRemoteActor(req.user!.id, actorUri, req.log);
    return reply.send({
      subscribed: true,
      remote: { id: remote.id, handle: remote.handle, name: remote.name },
    });
  });

  app.delete('/subscriptions/remote/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await unfollowRemoteActor(req.user!.id, id, req.log);
    return reply.send({ subscribed: false });
  });

  // Remote-Abos manuell auffrischen (Outbox-Pull) — „Aktualisieren"-Button.
  // Zieht neue Videos aller abonnierten Remote-Kanäle nach. Rate-Limit +
  // Per-Nutzer-Guard verhindern Missbrauch als Fetch-Amplifier.
  app.post(
    '/subscriptions/refresh',
    {
      preHandler: app.requireAuth,
      ...(isTest ? {} : { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }),
    },
    async (req, reply) => {
      const refreshed = await refreshUserRemoteVideos(req.user!.id, req.log);
      if (refreshed < 0) {
        throw new ApiError(429, 'REFRESH_IN_PROGRESS', 'Aktualisierung läuft bereits.');
      }
      return reply.send({ refreshed });
    },
  );

  // Abo-Status für einen lokalen Kanal (inkl. „ist mein eigener Kanal")
  app.get('/subscriptions/status/:channelId', async (req, reply) => {
    if (!req.user) {
      return reply.send({ subscribed: false, isOwner: false, notifyLevel: 'personalized' });
    }
    const { channelId } = req.params as { channelId: string };
    const channel = await findChannelById(channelId);
    const isOwner = channel?.userId === req.user.id;
    const row = await db
      .select({ id: follows.id, notifyLevel: follows.notifyLevel })
      .from(follows)
      .where(and(eq(follows.userId, req.user.id), eq(follows.channelId, channelId)))
      .get();
    return reply.send({
      subscribed: row !== undefined,
      isOwner,
      notifyLevel: row?.notifyLevel ?? 'personalized',
    });
  });

  // Benachrichtigungsstufe eines Abos ändern (Glocke am Abonnieren-Button)
  app.patch('/subscriptions/channel/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { notifyLevel } = z
      .object({ notifyLevel: z.enum(['all', 'personalized', 'none']) })
      .parse(req.body);
    const result = await db
      .update(follows)
      .set({ notifyLevel })
      .where(and(eq(follows.userId, req.user!.id), eq(follows.channelId, id)));
    if (result.rowsAffected === 0) {
      throw new ApiError(404, 'NOT_SUBSCRIBED', 'Du hast diesen Kanal nicht abonniert.');
    }
    return reply.send({ subscribed: true, notifyLevel });
  });

  // Liste aller Abos
  app.get('/subscriptions', { preHandler: app.requireAuth }, async (req, reply) => {
    const rows = await db
      .select({ follow: follows, channel: channels, remote: remoteActors })
      .from(follows)
      .leftJoin(channels, eq(follows.channelId, channels.id))
      .leftJoin(remoteActors, eq(follows.remoteActorId, remoteActors.id))
      .where(eq(follows.userId, req.user!.id))
      .orderBy(desc(follows.createdAt))
      .all();
    return reply.send(
      rows.map(({ follow, channel, remote }) => ({
        id: follow.id,
        createdAt: follow.createdAt,
        channel: channel ? toPublicChannel(channel) : null,
        remote: remote
          ? {
              id: remote.id,
              handle: remote.handle,
              name: remote.name,
              avatarUrl: remote.avatarUrl,
              domain: remote.domain,
            }
          : null,
      })),
    );
  });

  // ── Abo-Feed (lokale + Remote-Videos, nach Datum gemischt) ─────────
  app.get('/subscriptions/feed', { preHandler: app.requireAuth }, async (req, reply) => {
    const userFollows = await db
      .select()
      .from(follows)
      .where(eq(follows.userId, req.user!.id))
      .all();

    const channelIds = userFollows.map((f) => f.channelId).filter((c): c is string => c !== null);
    const remoteIds = userFollows
      .map((f) => f.remoteActorId)
      .filter((r): r is string => r !== null);

    const now = Date.now();
    const localRows =
      channelIds.length > 0
        ? await db
            .select({ video: videos, channel: channels })
            .from(videos)
            .innerJoin(channels, eq(videos.channelId, channels.id))
            .where(
              and(
                inArray(videos.channelId, channelIds),
                eq(videos.status, 'ready'),
                isNull(channels.bannedAt),
              ),
            )
            .orderBy(desc(videos.publishedAt))
            .limit(50)
            .all()
        : [];
    const local = await Promise.all(
      localRows
        .filter(
          (r) =>
            r.video.visibility === 'public' &&
            (r.video.publishedAt === null || r.video.publishedAt <= now),
        )
        .map(async (r) => ({
          remote: false as const,
          publishedAt: r.video.publishedAt ?? r.video.createdAt,
          video: await toPublicVideo(r.video, r.channel),
        })),
    );

    const remoteRows =
      remoteIds.length > 0
        ? await db
            .select({ video: (await import('../db/schema.js')).remoteVideos, actor: remoteActors })
            .from((await import('../db/schema.js')).remoteVideos)
            .innerJoin(
              remoteActors,
              eq((await import('../db/schema.js')).remoteVideos.remoteActorId, remoteActors.id),
            )
            .where(inArray((await import('../db/schema.js')).remoteVideos.remoteActorId, remoteIds))
            .orderBy(desc((await import('../db/schema.js')).remoteVideos.publishedAt))
            .limit(50)
            .all()
        : [];
    const remote = remoteRows.map(({ video, actor }) => ({
      remote: true as const,
      publishedAt: video.publishedAt ?? video.createdAt,
      video: {
        id: video.id,
        uri: video.uri,
        title: video.title,
        description: video.description,
        durationSeconds: video.durationSeconds,
        isShort: video.isShort,
        thumbnailUrl: video.thumbnailUrl,
        hlsUrl: video.hlsUrl,
        watchUrl: video.watchUrl,
        publishedAt: video.publishedAt,
        channel: {
          id: actor.id,
          handle: actor.handle,
          name: actor.name || actor.handle,
          avatarUrl: actor.avatarUrl,
        },
      },
    }));

    const items = [...local, ...remote].sort((a, b) => b.publishedAt - a.publishedAt).slice(0, 60);
    return reply.send({ items });
  });

  // Einzelnes Remote-Video (für die interne Wiedergabe-Seite)
  app.get(
    '/subscriptions/remote-videos/:id',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { remoteVideos } = await import('../db/schema.js');
      const row = await db
        .select({ video: remoteVideos, actor: remoteActors })
        .from(remoteVideos)
        .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
        .where(eq(remoteVideos.id, id))
        .get();
      if (!row) throw new ApiError(404, 'NOT_FOUND', 'Remote-Video nicht gefunden.');
      return reply.send({
        id: row.video.id,
        uri: row.video.uri,
        title: row.video.title,
        description: row.video.description,
        durationSeconds: row.video.durationSeconds,
        isShort: row.video.isShort,
        thumbnailUrl: row.video.thumbnailUrl,
        hlsUrl: row.video.hlsUrl,
        watchUrl: row.video.watchUrl,
        publishedAt: row.video.publishedAt,
        channel: {
          id: row.actor.id,
          handle: row.actor.handle,
          name: row.actor.name || row.actor.handle,
          avatarUrl: row.actor.avatarUrl,
        },
      });
    },
  );

  // ── Wiedergabeverlauf ──────────────────────────────────────────────
  app.get('/history', { preHandler: app.requireAuth }, async (req, reply) => {
    const rows = await db
      .select({ entry: watchHistory, video: videos, channel: channels })
      .from(watchHistory)
      .innerJoin(videos, eq(watchHistory.videoId, videos.id))
      .innerJoin(channels, eq(videos.channelId, channels.id))
      .where(eq(watchHistory.userId, req.user!.id))
      .orderBy(desc(watchHistory.watchedAt))
      .limit(100)
      .all();
    return reply.send({
      items: await Promise.all(
        rows.map(async ({ entry, video, channel }) => ({
          watchedAt: entry.watchedAt,
          video: await toPublicVideo(video, channel),
        })),
      ),
    });
  });

  app.delete('/history', { preHandler: app.requireAuth }, async (req, reply) => {
    await db.delete(watchHistory).where(eq(watchHistory.userId, req.user!.id));
    return reply.send({ ok: true });
  });

  app.delete('/history/:videoId', { preHandler: app.requireAuth }, async (req, reply) => {
    const { videoId } = req.params as { videoId: string };
    await db
      .delete(watchHistory)
      .where(and(eq(watchHistory.userId, req.user!.id), eq(watchHistory.videoId, videoId)));
    return reply.send({ ok: true });
  });
};

export default subscriptionRoutes;
