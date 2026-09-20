import type { FastifyPluginAsync } from 'fastify';
import { createChannelSchema, updateChannelSchema } from '@meshtube/shared';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { runWithoutViewer } from '../lib/requestContext.js';
import {
  addAudienceMember,
  canViewChannel,
  listAudienceMembers,
  removeAudienceMember,
  searchUsersForAudience,
} from '../services/channelAccess.js';
import {
  addChannelEditor,
  assertChannelEditor,
  assertChannelOwner,
  channelSubscriberCount,
  createChannel,
  deleteChannel,
  ensureDefaultChannel,
  findChannelById,
  findChannelByHandle,
  listChannelEditors,
  listChannelSubscribers,
  listUserChannels,
  refederateChannel,
  removeChannelEditor,
  setChannelImage,
  toPublicChannel,
  transferChannel,
  updateChannel,
} from '../services/channels.js';
import {
  deleteChannelSync,
  getChannelSync,
  runChannelSync,
  syncedChannelIds,
  upsertChannelSync,
} from '../services/channelSync.js';
import { mediaUrl } from '../services/media.js';
import { countChannelVideos, findNextChannelVideo, listChannelVideos } from '../services/videos.js';

const listQuerySchema = z.object({
  type: z.enum(['video', 'short']).optional(),
  sort: z.enum(['newest', 'popular', 'oldest']).optional(),
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

const nextQuerySchema = z.object({
  after: z.string().trim().min(1).max(64),
  type: z.enum(['video', 'short']).optional(),
  sort: z.enum(['newest', 'popular', 'oldest']).optional(),
});

const availableQuerySchema = z.object({
  handle: z.string().min(1).max(64),
  exclude: z.string().optional(),
});

const channelRoutes: FastifyPluginAsync = async (app) => {
  // Echtzeitprüfung: ist ein Handle noch frei? (exclude = eigener Kanal beim Umbenennen)
  app.get('/channels/handle-available', async (req, reply) => {
    const { handle, exclude } = availableQuerySchema.parse(req.query);
    const normalized = handle.trim().toLowerCase();
    const valid = /^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/.test(normalized);
    if (!valid) return reply.send({ available: false, reason: 'invalid' });
    const existing = await findChannelByHandle(normalized);
    const available = !existing || existing.id === exclude;
    return reply.send({ available, reason: available ? null : 'taken' });
  });

  app.post('/channels', { preHandler: app.requireAuth }, async (req, reply) => {
    const body = createChannelSchema.parse(req.body);
    const channel = await createChannel(req.user!, body);
    return reply.code(201).send(toPublicChannel(channel));
  });

  app.get(
    '/channels/mine',
    { preHandler: app.requireAuth, config: { apiScopes: ['channels:read'] } },
    async (req, reply) => {
      // Selbstheilung für Konten aus der Zeit vor der Kanal-Logik
      await ensureDefaultChannel(req.user!);
      const list = await listUserChannels(req.user!.id);
      const synced = await syncedChannelIds(list.map(({ channel }) => channel.id));
      return reply.send(
        list.map(({ channel, isOwner }) => ({
          ...toPublicChannel(channel),
          isOwner,
          synced: synced.has(channel.id),
        })),
      );
    },
  );

  // Abonnenten der eigenen Kanäle (Studio). Lokale Abos und föderierte Follower
  // in einer Liste; nur für Inhaber/Bearbeiter sichtbar — nach außen bleibt die
  // AP-Follower-Collection bewusst leer.
  app.get('/channels/subscribers', { preHandler: app.requireAuth }, async (req, reply) => {
    const query = z
      .object({
        q: z.string().max(100).optional(),
        cursor: z.coerce.number().int().nonnegative().optional(),
        channelId: z.string().min(1).optional(),
      })
      .parse(req.query);
    return reply.send(await listChannelSubscribers(req.user!, query));
  });

  // Kanal per ID für Studio-Bearbeitung — Inhaber, Bearbeiter ODER Admins
  // (assertChannelEditor lässt role=admin durch), damit Admins fremde Kanäle
  // bearbeiten können. Muss VOR '/channels/:handle' stehen (spezifischer Pfad).
  app.get(
    '/channels/by-id/:id',
    { preHandler: app.requireAuth, config: { apiScopes: ['channels:read'] } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const channel = await assertChannelEditor(await findChannelById(id), req.user!);
      const synced = await syncedChannelIds([channel.id]);
      return reply.send({
        ...toPublicChannel(channel),
        isOwner: channel.userId === req.user!.id,
        synced: synced.has(channel.id),
      });
    },
  );

  app.get('/channels/:handle', { config: { apiScopes: ['channels:read'] } }, async (req, reply) => {
    const { handle } = req.params as { handle: string };
    const channel = await findChannelByHandle(handle);
    if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    // Gesperrte Kanäle sind für Fremde/Gäste nicht auffindbar
    const isOwner =
      req.user != null && (channel.userId === req.user.id || req.user.role === 'admin');
    if (channel.bannedAt !== null && !isOwner) {
      throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    }
    // Kanal-Sichtbarkeit (private/registered/circle): Unbefugte sehen den Kanal nicht
    if (!(await canViewChannel(channel, req.user ?? null))) {
      throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    }
    // Zähler exakt wie die Liste filtern — sonst verspricht der Kopf „265 Videos",
    // während die Liste (nur status='ready') noch leer ist, weil der Import läuft.
    const [videoCount, subscriberCount] = await Promise.all([
      countChannelVideos(channel, req.user ?? null),
      channelSubscriberCount(channel.id),
    ]);
    return reply.send(toPublicChannel(channel, videoCount, subscriberCount));
  });

  // RSS 2.0-Feed eines Kanals (die neuesten öffentlichen Videos) — macht
  // Kanäle in Feed-Readern/Podcast-Apps abonnierbar. Auto-Discovery-Tag
  // liegt im <head> der Kanalseite.
  app.get('/channels/:handle/rss', async (req, reply) => {
    const { handle } = req.params as { handle: string };
    const channel = await findChannelByHandle(handle);
    if (!channel || channel.bannedAt !== null) {
      throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    }
    // RSS nur für WIRKLICH öffentliche Kanäle. Bewusst kein canViewChannel():
    // sonst könnte ein angemeldeter Nutzer den Feed eines 'registered'-Kanals
    // ziehen, dessen URLs danach in einem anonymen Reader landen.
    if (channel.audience !== 'public') {
      throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
    }
    const { env } = await import('../env.js');
    const { listChannelVideos } = await import('../services/videos.js');
    // ohne Zuschauer-Kontext ⇒ es wird garantiert kein Medien-Token signiert
    const { items } = (await runWithoutViewer(() =>
      listChannelVideos(channel, null, { limit: 30, sort: 'newest' }),
    )) as Awaited<ReturnType<typeof listChannelVideos>>;

    const esc = (s: string) =>
      s
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
    const abs = (path: string | null) =>
      path ? (path.startsWith('http') ? path : `${env.PUBLIC_BASE_URL}${path}`) : null;
    const channelUrl = `${env.PUBLIC_BASE_URL}/channel/@${channel.handle}`;

    const entries = items
      .map((v) => {
        const link = `${env.PUBLIC_BASE_URL}/${v.isShort ? 'shorts' : 'watch'}/${v.id}`;
        const thumb = abs(v.thumbnailUrl);
        return (
          `    <item>\n` +
          `      <title>${esc(v.title)}</title>\n` +
          `      <link>${esc(link)}</link>\n` +
          `      <guid isPermaLink="true">${esc(link)}</guid>\n` +
          `      <pubDate>${new Date(v.publishedAt ?? v.createdAt).toUTCString()}</pubDate>\n` +
          (v.description
            ? `      <description>${esc(v.description.slice(0, 2000))}</description>\n`
            : '') +
          (thumb ? `      <media:thumbnail url="${esc(thumb)}" />\n` : '') +
          `    </item>`
        );
      })
      .join('\n');

    const xml =
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom">\n` +
      `  <channel>\n` +
      `    <title>${esc(channel.name)}</title>\n` +
      `    <link>${esc(channelUrl)}</link>\n` +
      `    <description>${esc(channel.description || channel.name)}</description>\n` +
      `    <atom:link href="${esc(`${env.PUBLIC_BASE_URL}/api/v1/channels/${channel.handle}/rss`)}" rel="self" type="application/rss+xml" />\n` +
      `${entries}\n` +
      `  </channel>\n` +
      `</rss>\n`;
    return reply
      .header('content-type', 'application/rss+xml; charset=utf-8')
      .header('cache-control', 'public, max-age=300')
      .send(xml);
  });

  app.get(
    '/channels/:handle/videos',
    { config: { apiScopes: ['videos:read'] } },
    async (req, reply) => {
      const { handle } = req.params as { handle: string };
      const query = listQuerySchema.parse(req.query);
      const channel = await findChannelByHandle(handle);
      if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
      return reply.send(await listChannelVideos(channel, req.user, query));
    },
  );

  // Nächstes Video des Kanals nach `after` — die Watch-Seite spielt den Kanal
  // damit ab der angetippten Stelle durch, auch jenseits der ersten Listenseite.
  app.get(
    '/channels/:handle/videos/next',
    { config: { apiScopes: ['videos:read'] } },
    async (req, reply) => {
      const { handle } = req.params as { handle: string };
      const { after, type, sort } = nextQuerySchema.parse(req.query);
      const channel = await findChannelByHandle(handle);
      if (!channel) throw new ApiError(404, 'NOT_FOUND', 'Kanal nicht gefunden.');
      const item = await findNextChannelVideo(channel, req.user, { afterId: after, type, sort });
      return reply.send({ item });
    },
  );

  app.patch(
    '/channels/:id',
    { preHandler: app.requireAuth, config: { apiScopes: ['channels:write'] } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const patch = updateChannelSchema.parse(req.body);
      const channel = await updateChannel(req.user!, id, patch);
      return reply.send(toPublicChannel(channel));
    },
  );

  // Manueller Re-Push des Kanal-Actors an alle Follower-Instanzen
  app.post('/channels/:id/federate', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const result = await refederateChannel(req.user!, id);
    return reply.send(result);
  });

  app.delete('/channels/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteChannel(req.user!, id);
    return reply.send({ ok: true });
  });

  for (const kind of ['avatar', 'banner'] as const) {
    app.post(`/channels/:id/${kind}`, { preHandler: app.requireAuth }, async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!Buffer.isBuffer(req.body)) {
        throw new ApiError(400, 'INVALID_IMAGE', 'Bilddaten als image/* Body senden.');
      }
      const relPath = await setChannelImage(req.user!, id, kind, req.body);
      return reply.send({ url: mediaUrl(relPath) });
    });
  }

  // ── Bearbeiter-Verwaltung + Übertragung (nur Inhaber/Admin) ─────────────

  app.get('/channels/:id/editors', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    assertChannelOwner(await findChannelById(id), req.user!);
    return reply.send(await listChannelEditors(id));
  });

  // Bearbeiter per Handle hinzufügen (Handle → Nutzer)
  app.post('/channels/:id/editors', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { handle } = z.object({ handle: z.string().min(1).max(64) }).parse(req.body);
    const channel = assertChannelOwner(await findChannelById(id), req.user!);
    const target = await findChannelByHandle(handle.trim().replace(/^@/, '').toLowerCase());
    if (!target)
      throw new ApiError(404, 'USER_NOT_FOUND', 'Kein Kanal mit diesem Handle gefunden.');
    await addChannelEditor(channel, target.userId);
    return reply.send(await listChannelEditors(id));
  });

  app.delete(
    '/channels/:id/editors/:userId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id, userId } = req.params as { id: string; userId: string };
      assertChannelOwner(await findChannelById(id), req.user!);
      await removeChannelEditor(id, userId);
      return reply.send({ ok: true });
    },
  );

  // Kanal an einen anderen Nutzer übertragen (Handle → Nutzer)
  app.post('/channels/:id/transfer', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { handle } = z.object({ handle: z.string().min(1).max(64) }).parse(req.body);
    const channel = assertChannelOwner(await findChannelById(id), req.user!);
    const target = await findChannelByHandle(handle.trim().replace(/^@/, '').toLowerCase());
    if (!target)
      throw new ApiError(404, 'USER_NOT_FOUND', 'Kein Kanal mit diesem Handle gefunden.');
    await transferChannel(channel, target.userId);
    return reply.send({ ok: true });
  });

  // ── Kanal-Synchronisation (fortlaufender Import, nur Inhaber/Admin) ──────

  const syncPatchSchema = z.object({
    url: z.url().refine((u) => u.startsWith('http://') || u.startsWith('https://'), {
      message: 'Nur http(s)-URLs',
    }),
    enabled: z.boolean().optional(),
    syncMetadata: z.boolean().optional(),
    intervalMinutes: z.number().int().min(60).max(10080).optional(),
    // Unix-ms; null = kein Startdatum
    syncSince: z.number().int().nonnegative().nullable().optional(),
    // was geholt wird: alles, nur Langvideos oder nur Shorts
    contentKind: z.enum(['all', 'videos', 'shorts']).optional(),
    maxVideos: z.number().int().min(0).optional(), // 0 = unbegrenzt
  });

  function syncDto(sync: NonNullable<Awaited<ReturnType<typeof getChannelSync>>>) {
    return {
      channelId: sync.channelId,
      sourceUrl: sync.sourceUrl,
      source: sync.source,
      enabled: sync.enabled,
      syncMetadata: sync.syncMetadata,
      intervalMinutes: sync.intervalMinutes,
      syncSince: sync.syncSince,
      contentKind: sync.contentKind,
      maxVideos: sync.maxVideos,
      lastSyncedAt: sync.lastSyncedAt,
      lastError: sync.lastError,
      lastVideosQueued: sync.lastVideosQueued,
    };
  }

  app.get('/channels/:id/sync', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    assertChannelOwner(await findChannelById(id), req.user!);
    const sync = await getChannelSync(id);
    return reply.send(sync ? syncDto(sync) : null);
  });

  app.put('/channels/:id/sync', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = syncPatchSchema.parse(req.body);
    const sync = await upsertChannelSync(req.user!, id, {
      sourceUrl: body.url,
      enabled: body.enabled,
      syncMetadata: body.syncMetadata,
      intervalMinutes: body.intervalMinutes,
      syncSince: body.syncSince,
      contentKind: body.contentKind,
      maxVideos: body.maxVideos,
    });
    return reply.send(syncDto(sync));
  });

  // ── Nutzer-Kreis (audience='circle') — nur Inhaber/Admin ────────────────
  app.get('/channels/:id/audience-members', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    assertChannelOwner(await findChannelById(id), req.user!);
    return reply.send(await listAudienceMembers(id));
  });

  app.get(
    '/channels/:id/audience-members/search',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      assertChannelOwner(await findChannelById(id), req.user!);
      const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query);
      return reply.send(await searchUsersForAudience(q ?? '', 10));
    },
  );

  app.post(
    '/channels/:id/audience-members',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      assertChannelOwner(await findChannelById(id), req.user!);
      const { userId } = z.object({ userId: z.string().min(1) }).parse(req.body);
      await addAudienceMember(id, userId);
      return reply.send(await listAudienceMembers(id));
    },
  );

  app.delete(
    '/channels/:id/audience-members/:userId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id, userId } = req.params as { id: string; userId: string };
      assertChannelOwner(await findChannelById(id), req.user!);
      await removeAudienceMember(id, userId);
      return reply.send({ ok: true });
    },
  );

  app.delete('/channels/:id/sync', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteChannelSync(req.user!, id);
    return reply.send({ ok: true });
  });

  // „Jetzt synchronisieren" — sofort einen Sync-Lauf anstoßen.
  app.post('/channels/:id/sync/run', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    assertChannelOwner(await findChannelById(id), req.user!);
    const sync = await getChannelSync(id);
    if (!sync) throw new ApiError(404, 'NOT_FOUND', 'Für diesen Kanal ist kein Sync eingerichtet.');
    const result = await runChannelSync(sync);
    return reply.send({ result });
  });
};

export default channelRoutes;
