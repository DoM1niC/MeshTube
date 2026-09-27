import { and, isNull, like, or } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { channels, remoteActors } from '../db/schema.js';
import { mediaUrl } from '../services/media.js';

// Vorschläge für @-Erwähnungen in Kommentaren: Kanäle dieser Instanz
// (Mention = @handle — Nutzer werden über ihren Kanal erwähnt) sowie
// bekannte föderierte Kanäle (@handle@domain, ohne Benachrichtigung).
const mentionRoutes: FastifyPluginAsync = async (app) => {
  app.get('/mentions/suggest', { preHandler: app.requireAuth }, async (req, reply) => {
    const { q } = z.object({ q: z.string().trim().max(60).default('') }).parse(req.query);
    if (q === '') return reply.send({ items: [] });
    const prefix = `${q.toLowerCase()}%`;
    const contains = `%${q.toLowerCase()}%`;

    const local = await db
      .select({
        handle: channels.handle,
        name: channels.name,
        avatarPath: channels.avatarPath,
      })
      .from(channels)
      .where(
        and(
          isNull(channels.bannedAt),
          or(like(channels.handle, prefix), like(channels.name, contains)),
        ),
      )
      .limit(6)
      .all();

    const remote = await db
      .select({
        handle: remoteActors.handle,
        domain: remoteActors.domain,
        name: remoteActors.name,
        avatarUrl: remoteActors.avatarUrl,
      })
      .from(remoteActors)
      .where(or(like(remoteActors.handle, prefix), like(remoteActors.name, contains)))
      .limit(4)
      .all();

    return reply.send({
      items: [
        ...local.map((c) => ({
          kind: 'channel' as const,
          name: c.name,
          handle: c.handle,
          avatarUrl: mediaUrl(c.avatarPath),
        })),
        ...remote.map((a) => ({
          kind: 'remote' as const,
          name: a.name || a.handle,
          // remote_actors.handle ist bereits name@domain — nicht doppeln
          handle: a.handle.includes('@') ? a.handle : `${a.handle}@${a.domain}`,
          avatarUrl: a.avatarUrl,
        })),
      ],
    });
  });
};

export default mentionRoutes;
