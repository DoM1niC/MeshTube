import { or, notInArray, and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import { db } from '../db/index.js';
import { hiddenSensitiveTypes } from '../services/sensitive.js';
import { blockedChannelIds, blockedRemoteActorIds } from '../services/blocks.js';
import {
  channels,
  follows,
  remoteActors,
  remoteVideos,
  videos,
  watchHistory,
} from '../db/schema.js';
import { isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { findChannelById, toPublicChannel } from '../services/channels.js';
import {
  backfillRemoteActorVideos,
  followRemoteActor,
  refreshRemoteVideo,
  refreshUserRemoteVideos,
  resolveRemoteHandle,
  unfollowRemoteActor,
} from '../services/federation.js';
import { toRemoteVideoDto } from '../services/remoteInteractions.js';
import { remoteHlsFields } from '../services/remoteMediaHosts.js';
import { toPublicVideo } from '../services/videos.js';

// Best-effort-Drosselung des Outbox-Refreshs beim Aufruf einer Remote-Kanalseite
// (In-Memory, überlebt keinen Neustart — reicht als Fetch-Amplifier-Schutz).
const remoteChannelRefreshAt = new Map<string, number>();
const REMOTE_CHANNEL_REFRESH_MS = 10 * 60 * 1000;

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
    // Ein Abo ist die deutlichste Interessensbekundung für einen Kanal.
    const { applyChannelInterest, SUBSCRIBE_WEIGHT } = await import('../services/interests.js');
    await applyChannelInterest(req.user!.id, id, SUBSCRIBE_WEIGHT).catch(() => {});
    return reply.send({ subscribed: true });
  });

  app.delete('/subscriptions/channel/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await db
      .delete(follows)
      .where(and(eq(follows.userId, req.user!.id), eq(follows.channelId, id)));
    const { applyChannelInterest, SUBSCRIBE_WEIGHT } = await import('../services/interests.js');
    await applyChannelInterest(req.user!.id, id, -SUBSCRIBE_WEIGHT).catch(() => {});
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
    const hidden = await hiddenSensitiveTypes(req.user);
    const userFollows = await db
      .select()
      .from(follows)
      .where(eq(follows.userId, req.user!.id))
      .all();

    // blockierte (lokale wie föderierte) Kanäle aus dem Abo-Feed nehmen
    const blockedLocal = new Set(await blockedChannelIds(req.user!.id));
    const blockedRemote = new Set(await blockedRemoteActorIds(req.user!.id));
    const channelIds = userFollows
      .map((f) => f.channelId)
      .filter((c): c is string => c !== null && !blockedLocal.has(c));
    const remoteIds = userFollows
      .map((f) => f.remoteActorId)
      .filter((r): r is string => r !== null && !blockedRemote.has(r));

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
                hidden.length > 0
                  ? or(isNull(videos.sensitiveType), notInArray(videos.sensitiveType, hidden))!
                  : undefined,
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
    const visibleRemoteRows = hidden.includes('other')
      ? remoteRows.filter((r) => !r.video.sensitive)
      : remoteRows;
    const remote = visibleRemoteRows.map(({ video, actor }) => ({
      remote: true as const,
      publishedAt: video.publishedAt ?? video.createdAt,
      video: {
        id: video.id,
        uri: video.uri,
        title: video.title,
        description: video.description,
        durationSeconds: video.durationSeconds,
        isShort: video.isShort,
        sensitive: video.sensitive,
        views: video.views,
        likesCount: video.likesCount,
        dislikesCount: video.dislikesCount,
        commentsCount: video.commentsCount,
        thumbnailUrl: video.thumbnailUrl,
        ...remoteHlsFields(video.hlsUrl),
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

  // Einzelnes Remote-Video (für die interne Wiedergabe-Seite + Shorts-Deeplinks).
  // Öffentlich wie die Fediverse-Reihe der Startseite — es sind ohnehin
  // öffentlich föderierte Metadaten.
  // „Weitere Videos" zu einem föderierten Video — wie /videos/:id/related, damit
  // die Remote-Seite dieselbe rechte Spalte zeigt (Shorts-Reihe + Liste).
  app.get('/subscriptions/remote-videos/:id/related', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { filter } = z
      .object({
        filter: z
          .enum(['alle', 'kanal', 'aehnlich', 'empfehlungen', 'neu', 'angesehen'])
          .optional(),
      })
      .parse(req.query);
    const { listRemoteRelatedVideos } = await import('../services/videos.js');
    return reply.send({
      items: await listRemoteRelatedVideos(id, { filter, userId: req.user?.id }),
    });
  });

  app.get('/subscriptions/remote-videos/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { remoteVideos } = await import('../db/schema.js');
    const row = await db
      .select({ video: remoteVideos, actor: remoteActors })
      .from(remoteVideos)
      .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
      .where(eq(remoteVideos.id, id))
      .get();
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Remote-Video nicht gefunden.');

    // Zähler (Likes/Dislikes/Kommentare/Views) entstehen auf der Origin —
    // beim Öffnen der Seite einmal pro Minute nachziehen, sonst zeigt die
    // Wiedergabe bis zum nächsten Scheduler-Lauf veraltete Zahlen.
    if (req.user && !isTest) {
      await refreshRemoteVideo(row.video, row.actor).catch((err) => {
        req.log.warn({ err }, 'Remote-Video-Refresh fehlgeschlagen');
      });
      const fresh = await db
        .select()
        .from(remoteVideos)
        .where(eq(remoteVideos.id, row.video.id))
        .get();
      if (fresh) row.video = fresh;
    }

    // Kapitel der Origin (JSON-Text) — defensiv parsen
    let chapters: Array<{ start: number; title: string }> = [];
    if (row.video.chapters) {
      try {
        const parsed = JSON.parse(row.video.chapters) as unknown;
        if (Array.isArray(parsed)) chapters = parsed;
      } catch {
        /* kaputtes JSON ⇒ keine Kapitel */
      }
    }
    return reply.send({
      id: row.video.id,
      uri: row.video.uri,
      title: row.video.title,
      description: row.video.description,
      durationSeconds: row.video.durationSeconds,
      isShort: row.video.isShort,
      sensitive: row.video.sensitive,
      views: row.video.views,
      likesCount: row.video.likesCount,
      dislikesCount: row.video.dislikesCount,
      commentsCount: row.video.commentsCount,
      chapters,
      thumbnailUrl: row.video.thumbnailUrl,
      ...remoteHlsFields(row.video.hlsUrl),
      watchUrl: row.video.watchUrl,
      publishedAt: row.video.publishedAt,
      channel: {
        id: row.actor.id,
        handle: row.actor.handle,
        name: row.actor.name || row.actor.handle,
        avatarUrl: row.actor.avatarUrl,
      },
    });
  });

  // ── Föderierte (Remote-)Kanalseite ─────────────────────────────────

  // Remote-Actor als Kanal (Kopfdaten + Abo-Status + Videozahl). Öffentlich;
  // isFollowing nur, wenn eingeloggt. Löst zusätzlich einen gedrosselten
  // Hintergrund-Outbox-Pull aus, damit die Videoliste beim Besuch frisch wird.
  app.get(
    '/subscriptions/remote-channels/:id',
    isTest ? {} : { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const actor = await db.select().from(remoteActors).where(eq(remoteActors.id, id)).get();
      if (!actor) throw new ApiError(404, 'NOT_FOUND', 'Remote-Kanal nicht gefunden.');

      // Sensible AP-Videos je nach Betrachter-Einstellung ausblenden (wie /videos/home-remote)
      const hideSensitive = (await hiddenSensitiveTypes(req.user)).includes('other');
      const countRow = await db
        .select({ n: sql<number>`count(*)` })
        .from(remoteVideos)
        .where(
          and(
            eq(remoteVideos.remoteActorId, id),
            ...(hideSensitive ? [eq(remoteVideos.sensitive, false)] : []),
          ),
        )
        .get();

      let isFollowing = false;
      if (req.user) {
        const f = await db
          .select({ id: follows.id })
          .from(follows)
          .where(and(eq(follows.userId, req.user.id), eq(follows.remoteActorId, id)))
          .get();
        isFollowing = Boolean(f);
      }

      // Nicht blockierend + gedrosselt: neue Videos aus der Outbox nachziehen — NUR
      // für eingeloggte Abonnenten. Sonst wäre der Endpoint über enumerierbare
      // Actor-ids ein anonymer Fetch-Amplifier gegen fremde Instanzen; gefolgte
      // Actors deckt der 30-min-Scheduler ohnehin ab.
      const last = remoteChannelRefreshAt.get(id) ?? 0;
      if (req.user && isFollowing && !isTest && Date.now() - last > REMOTE_CHANNEL_REFRESH_MS) {
        remoteChannelRefreshAt.set(id, Date.now());
        void backfillRemoteActorVideos(actor, { maxVideos: 30 }).catch((err) => {
          req.log.warn({ err }, 'Remote-Kanal-Refresh fehlgeschlagen');
        });
      }

      return reply.send({
        id: actor.id,
        handle: actor.handle,
        name: actor.name || actor.handle,
        domain: actor.domain,
        avatarUrl: actor.avatarUrl,
        bannerUrl: actor.bannerUrl,
        description: actor.description,
        uri: actor.uri,
        type: actor.type,
        videoCount: countRow?.n ?? 0,
        isFollowing,
      });
    },
  );

  // Videos eines Remote-Kanals (paginiert, nach Veröffentlichung absteigend).
  // type=video|short filtert wie lokal auf lange Videos bzw. Stories.
  app.get(
    '/subscriptions/remote-channels/:id/videos',
    isTest ? {} : { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { cursor, type } = z
        .object({
          cursor: z.coerce.number().int().nonnegative().optional(),
          type: z.enum(['video', 'short']).optional(),
        })
        .parse(req.query);
      const hideSensitive = (await hiddenSensitiveTypes(req.user)).includes('other');
      const limit = 24;
      const offset = cursor ?? 0;
      const conds = [eq(remoteVideos.remoteActorId, id)];
      if (type === 'video') conds.push(eq(remoteVideos.isShort, false));
      if (type === 'short') conds.push(eq(remoteVideos.isShort, true));
      if (hideSensitive) conds.push(eq(remoteVideos.sensitive, false));
      const rows = await db
        .select({ video: remoteVideos, actor: remoteActors })
        .from(remoteVideos)
        .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
        .where(and(...conds))
        .orderBy(desc(remoteVideos.publishedAt))
        .limit(limit + 1)
        .offset(offset)
        .all();
      const hasMore = rows.length > limit;
      const items = rows.slice(0, limit).map(({ video, actor }) => toRemoteVideoDto(video, actor));
      return reply.send({ items, nextCursor: hasMore ? offset + limit : null });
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

  // Verlauf löschen räumt AUCH das Auslieferungs-Gedächtnis ab — sonst löscht
  // jemand den Verlauf und bekommt die Videos wegen des Cooldowns trotzdem nicht
  // wieder zu sehen.
  app.delete('/history', { preHandler: app.requireAuth }, async (req, reply) => {
    await db.delete(watchHistory).where(eq(watchHistory.userId, req.user!.id));
    const { forgetImpressions } = await import('../services/feedMemory.js');
    await forgetImpressions(req.user!.id);
    return reply.send({ ok: true });
  });

  app.delete('/history/:videoId', { preHandler: app.requireAuth }, async (req, reply) => {
    const { videoId } = req.params as { videoId: string };
    await db
      .delete(watchHistory)
      .where(and(eq(watchHistory.userId, req.user!.id), eq(watchHistory.videoId, videoId)));
    const { forgetImpressions } = await import('../services/feedMemory.js');
    await forgetImpressions(req.user!.id, videoId);
    return reply.send({ ok: true });
  });

  // ── Interaktionen mit föderierten Videos (View/Like/Kommentare) ──────

  // Aufruf zählen + View-Activity an die Origin (Client pingt nach ≥ 10 s)
  app.post('/subscriptions/remote-videos/:id/view', async (req, reply) => {
    const { id } = req.params as { id: string };
    const viewerKey = req.user?.id ?? `${req.ip}|${req.headers['user-agent'] ?? ''}`;
    const { registerRemoteView } = await import('../services/remoteInteractions.js');
    await registerRemoteView(app.redis ?? null, id, viewerKey, req.log);
    return reply.send({ ok: true });
  });

  app.get(
    '/subscriptions/remote-videos/:id/reaction',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { getRemoteReaction } = await import('../services/remoteInteractions.js');
      return reply.send({ myReaction: await getRemoteReaction(req.user!.id, id) });
    },
  );

  app.post(
    '/subscriptions/remote-videos/:id/reaction',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { type } = z.object({ type: z.enum(['like', 'dislike']) }).parse(req.body);
      const { setRemoteReaction } = await import('../services/remoteInteractions.js');
      return reply.send(await setRemoteReaction(req.user!, id, type, req.log));
    },
  );

  app.get('/subscriptions/remote-videos/:id/comments', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { listRemoteComments } = await import('../services/remoteInteractions.js');
    return reply.send(await listRemoteComments(id, req.log));
  });

  app.post(
    '/subscriptions/remote-videos/:id/comments',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { text, parentId } = z
        .object({ text: z.string().trim().min(1).max(2000), parentId: z.string().nullish() })
        .parse(req.body);
      const { createRemoteComment } = await import('../services/remoteInteractions.js');
      return reply
        .code(201)
        .send(await createRemoteComment(req.user!, id, text, parentId ?? null, req.log));
    },
  );

  app.delete(
    '/subscriptions/remote-videos/:id/comments/:commentId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id, commentId } = req.params as { id: string; commentId: string };
      const { deleteRemoteComment } = await import('../services/remoteInteractions.js');
      await deleteRemoteComment(req.user!, id, commentId, req.log);
      return reply.send({ ok: true });
    },
  );
};

export default subscriptionRoutes;
