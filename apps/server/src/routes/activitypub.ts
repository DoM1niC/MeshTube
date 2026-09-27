import { and, desc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { db } from '../db/index.js';
import { channelFollowers, users, videos } from '../db/schema.js';
import { parseSignatureHeader, sha256Digest, verifySignature } from '../lib/httpSignature.js';
import {
  accountActorUri,
  AP_CONTENT_TYPE,
  AP_CONTEXT,
  buildAccountActor,
  buildChannelActor,
  buildInstanceActor,
  buildVideoAnnounce,
  buildVideoObject,
  channelActorUri,
  ensureChannelKeys,
  ensureInstanceKeys,
  localDomain,
} from '../services/activitypub.js';
import { findChannelByHandle, findChannelById } from '../services/channels.js';
import {
  buildVideoCommentNote,
  buildVideoCommentsCollection,
  buildVideoReactionCollection,
  buildVideoSharesCollection,
} from '../services/federatedEngagement.js';
import {
  handleInboxActivity,
  isDomainBlocked,
  resolveActorPublicKey,
} from '../services/federation.js';
import { getSettings } from '../services/settings.js';
import { findVideoById } from '../services/videos.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawApBody?: string;
  }
}

const apRoutes: FastifyPluginAsync = async (app) => {
  // AP-Bodies als String einlesen (Signatur/Digest brauchen den Roh-Body)
  for (const type of ['application/activity+json', 'application/ld+json']) {
    app.addContentTypeParser(type, { parseAs: 'string' }, (req, body, done) => {
      (req as FastifyRequest).rawApBody = body as string;
      try {
        done(null, JSON.parse(body as string));
      } catch (err) {
        done(err as Error);
      }
    });
  }

  const send = (reply: import('fastify').FastifyReply, payload: unknown, code = 200) =>
    reply.code(code).header('content-type', AP_CONTENT_TYPE).send(JSON.stringify(payload));

  async function federationGuard(reply: import('fastify').FastifyReply): Promise<boolean> {
    const settings = await getSettings();
    if (!settings.federationEnabled) {
      await reply
        .code(403)
        .send({ error: { code: 'FEDERATION_DISABLED', message: 'Föderation ist deaktiviert.' } });
      return false;
    }
    return true;
  }

  // ── WebFinger ──────────────────────────────────────────────────────
  app.get('/.well-known/webfinger', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const resource = (req.query as { resource?: string }).resource ?? '';
    const match = resource.match(/^acct:([^@]+)@(.+)$/);
    if (!match || match[2] !== localDomain()) {
      return reply
        .code(404)
        .send({ error: { code: 'NOT_FOUND', message: 'Unbekannte Ressource.' } });
    }
    const name = match[1]!;
    const channel = await findChannelByHandle(name);
    // Nicht-öffentliche Kanäle (private/registered/circle) sind über AP unsichtbar
    if (channel && channel.bannedAt === null && channel.audience === 'public') {
      return reply.header('content-type', 'application/jrd+json').send(
        JSON.stringify({
          subject: `acct:${channel.handle}@${localDomain()}`,
          aliases: [channelActorUri(channel.handle)],
          links: [
            {
              rel: 'self',
              type: AP_CONTENT_TYPE,
              href: channelActorUri(channel.handle),
            },
          ],
        }),
      );
    }
    // Person-Actors heißen »<handle>.account« (PeerTube-Kompatibilität, siehe
    // buildAccountActor) — WebFinger muss sie auflösen können, sonst markiert
    // PeerTube den Kommentar-Autor beim Actor-Refresh als verwaist.
    // Exakte Kanal-Handles haben oben Vorrang (Handles dürfen Punkte enthalten).
    if (name.endsWith('.account')) {
      const accountChannel = await findChannelByHandle(name.slice(0, -'.account'.length));
      if (
        accountChannel &&
        accountChannel.bannedAt === null &&
        accountChannel.audience === 'public'
      ) {
        return reply.header('content-type', 'application/jrd+json').send(
          JSON.stringify({
            subject: `acct:${name}@${localDomain()}`,
            aliases: [accountActorUri(accountChannel.handle)],
            links: [
              {
                rel: 'self',
                type: AP_CONTENT_TYPE,
                href: accountActorUri(accountChannel.handle),
              },
            ],
          }),
        );
      }
    }
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Unbekanntes Konto.' } });
  });

  // ── NodeInfo ───────────────────────────────────────────────────────
  app.get('/.well-known/nodeinfo', async (_req, reply) => {
    return reply.send({
      links: [
        {
          rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0',
          href: `${channelActorUri('x').replace('/ap/channels/x', '')}/nodeinfo/2.0`,
        },
      ],
    });
  });

  app.get('/nodeinfo/2.0', async (_req, reply) => {
    const settings = await getSettings();
    const userCount = (await db.select({ id: users.id }).from(users).all()).length ?? 0;
    const videoCount = (await db.select({ id: videos.id }).from(videos).all()).length;
    return reply.send({
      version: '2.0',
      software: { name: 'meshtube', version: '0.1.0' },
      protocols: ['activitypub'],
      services: { inbound: [], outbound: [] },
      openRegistrations: settings.registrationMode === 'open',
      usage: { users: { total: userCount }, localPosts: videoCount },
      metadata: { nodeName: settings.instanceName, nodeDescription: settings.instanceDescription },
    });
  });

  // ── Actors ─────────────────────────────────────────────────────────
  app.get('/ap/actor', async (_req, reply) => {
    const keys = await ensureInstanceKeys();
    const { instanceName } = await getSettings();
    return send(reply, buildInstanceActor(keys.publicKeyPem, instanceName));
  });

  app.get('/ap/channels/:handle', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const { handle } = req.params as { handle: string };
    const channel = await findChannelByHandle(handle);
    if (!channel || channel.bannedAt !== null || channel.audience !== 'public') {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Kanal unbekannt.' } });
    }
    const keys = await ensureChannelKeys(channel);
    return send(reply, buildChannelActor(channel, keys.publicKeyPem));
  });

  app.get('/ap/accounts/:handle', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const { handle } = req.params as { handle: string };
    const channel = await findChannelByHandle(handle);
    if (!channel || channel.bannedAt !== null || channel.audience !== 'public') {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Konto unbekannt.' } });
    }
    const owner = await db.select().from(users).where(eq(users.id, channel.userId)).get();
    const keys = await ensureChannelKeys(channel);
    return send(
      reply,
      buildAccountActor(channel, owner?.displayName ?? channel.name, keys.publicKeyPem),
    );
  });

  // ── Eigene Kommentare zu Remote-Videos (AP-Note, dereferenzierbar) ─
  app.get('/ap/comments/:id', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const { id } = req.params as { id: string };
    const { buildCommentNote } = await import('../services/remoteInteractions.js');
    const note = await buildCommentNote(id);
    if (!note) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Unbekannt.' } });
    }
    return send(reply, note);
  });

  // ── Video-Objekte ──────────────────────────────────────────────────

  // Öffentlich föderierbares Video laden (sonst undefined → 404). Dieselbe
  // Bedingung gilt für das Objekt und alle seine Collections.
  async function federatedVideo(id: string) {
    const video = await findVideoById(id);
    if (
      !video ||
      video.visibility !== 'public' ||
      video.status !== 'ready' ||
      (video.publishedAt !== null && video.publishedAt > Date.now())
    ) {
      return undefined;
    }
    const channel = await findChannelById(video.channelId);
    if (!channel || channel.bannedAt !== null || channel.audience !== 'public') return undefined;
    return { video, channel };
  }

  app.get('/ap/videos/:id', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const found = await federatedVideo((req.params as { id: string }).id);
    if (!found) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Video unbekannt.' } });
    }
    return send(reply, buildVideoObject(found.video, found.channel));
  });

  // ── Engagement-Collections eines Videos ────────────────────────────
  // PeerTube crawlt likes/dislikes/comments über diese URLs; MeshTube liest
  // die Zähler zwar direkt aus dem Video-Objekt, holt die Kommentar-Notes
  // aber ebenfalls hier.
  for (const kind of ['likes', 'dislikes'] as const) {
    app.get(`/ap/videos/:id/${kind}`, async (req, reply) => {
      if (!(await federationGuard(reply))) return;
      const found = await federatedVideo((req.params as { id: string }).id);
      if (!found) {
        return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Video unbekannt.' } });
      }
      return send(reply, await buildVideoReactionCollection(found.video, kind));
    });
  }

  app.get('/ap/videos/:id/shares', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const found = await federatedVideo((req.params as { id: string }).id);
    if (!found) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Video unbekannt.' } });
    }
    return send(reply, buildVideoSharesCollection(found.video));
  });

  app.get('/ap/videos/:id/comments', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const found = await federatedVideo((req.params as { id: string }).id);
    if (!found) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Video unbekannt.' } });
    }
    const pageParam = (req.query as { page?: string }).page;
    const page = pageParam === undefined ? null : Math.max(1, Number.parseInt(pageParam, 10) || 1);
    return send(reply, await buildVideoCommentsCollection(found.video, page));
  });

  // Einzelne Kommentar-Note unter einem lokalen Video (dereferenzierbar, weil
  // PeerTube Notes beim Thread-Auflösen erneut per GET holt).
  app.get('/ap/video-comments/:id', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const note = await buildVideoCommentNote((req.params as { id: string }).id);
    if (!note) {
      return reply
        .code(404)
        .send({ error: { code: 'NOT_FOUND', message: 'Kommentar unbekannt.' } });
    }
    return send(reply, note);
  });

  // ── Followers / Outbox ─────────────────────────────────────────────
  app.get('/ap/channels/:handle/followers', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const { handle } = req.params as { handle: string };
    const channel = await findChannelByHandle(handle);
    if (!channel || channel.bannedAt !== null || channel.audience !== 'public') {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '' } });
    }
    const count = await db
      .select({ id: channelFollowers.remoteActorId })
      .from(channelFollowers)
      .where(eq(channelFollowers.channelId, channel.id))
      .all();
    return send(reply, {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${channelActorUri(channel.handle)}/followers`,
      type: 'OrderedCollection',
      totalItems: count.length,
      orderedItems: [],
    });
  });

  app.get('/ap/channels/:handle/following', async (req, reply) => {
    const { handle } = req.params as { handle: string };
    return send(reply, {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${channelActorUri(handle)}/following`,
      type: 'OrderedCollection',
      totalItems: 0,
      orderedItems: [],
    });
  });

  // Person-Actor: followers/following sind bei PeerTube Pflichtfelder —
  // die Collections müssen dereferenzierbar sein (inhaltlich leer reicht,
  // Abos laufen bei uns über den Kanal-Group-Actor).
  for (const collection of ['followers', 'following'] as const) {
    app.get(`/ap/accounts/:handle/${collection}`, async (req, reply) => {
      if (!(await federationGuard(reply))) return;
      const { handle } = req.params as { handle: string };
      const channel = await findChannelByHandle(handle);
      if (!channel || channel.bannedAt !== null || channel.audience !== 'public') {
        return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '' } });
      }
      return send(reply, {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${accountActorUri(channel.handle)}/${collection}`,
        type: 'OrderedCollection',
        totalItems: 0,
        orderedItems: [],
      });
    });
  }

  // PeerTube backfillt beim Folgen die Videos aus der Outbox. Sein Crawler folgt
  // NUR `first`/`next` (nicht inline orderedItems) und verarbeitet ausschließlich
  // Aktivitäten (Announce/Create) — nackte Video-Objekte werden ignoriert. Daher:
  // Wurzel = OrderedCollection{first}, Seiten = OrderedCollectionPage mit Announce.
  app.get('/ap/channels/:handle/outbox', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const { handle } = req.params as { handle: string };
    const channel = await findChannelByHandle(handle);
    if (!channel || channel.bannedAt !== null || channel.audience !== 'public') {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '' } });
    }
    const now = Date.now();
    // In SQL filtern, damit Zählung UND Paginierung stimmen (früher wurde erst
    // auf 20 limitiert und dann gefiltert → falsche totalItems).
    const pub = and(
      eq(videos.channelId, channel.id),
      eq(videos.visibility, 'public'),
      eq(videos.status, 'ready'),
      or(isNull(videos.publishedAt), lte(videos.publishedAt, now)),
    );
    const outboxUrl = `${channelActorUri(channel.handle)}/outbox`;
    const totalRow = await db
      .select({ n: sql<number>`count(*)` })
      .from(videos)
      .where(pub)
      .get();
    const total = Number(totalRow?.n ?? 0);

    const pageParam = (req.query as { page?: string }).page;
    if (pageParam === undefined) {
      return send(reply, {
        '@context': AP_CONTEXT,
        id: outboxUrl,
        type: 'OrderedCollection',
        totalItems: total,
        first: `${outboxUrl}?page=1`,
      });
    }
    const PAGE = 20;
    const page = Math.max(1, Number.parseInt(pageParam, 10) || 1);
    const offset = (page - 1) * PAGE;
    const rows = await db
      .select()
      .from(videos)
      .where(pub)
      // Stabile Reihenfolge über Seiten hinweg: veröffentlicht (Fallback erstellt)
      // absteigend, id als eindeutiger Tiebreaker (NULL-publishedAt sonst instabil).
      .orderBy(sql`coalesce(${videos.publishedAt}, ${videos.createdAt}) desc`, desc(videos.id))
      .limit(PAGE)
      .offset(offset)
      .all();
    const hasNext = offset + rows.length < total;
    return send(reply, {
      '@context': AP_CONTEXT,
      id: `${outboxUrl}?page=${page}`,
      type: 'OrderedCollectionPage',
      totalItems: total,
      partOf: outboxUrl,
      ...(page > 1 ? { prev: `${outboxUrl}?page=${page - 1}` } : {}),
      ...(hasNext ? { next: `${outboxUrl}?page=${page + 1}` } : {}),
      orderedItems: rows.map((v) => buildVideoAnnounce(v, channel)),
    });
  });

  // Person-Actor bewirbt eine outbox (buildAccountActor) — leer, aber
  // dereferenzierbar halten (Videos laufen über die Group-Outbox des Kanals).
  app.get('/ap/accounts/:handle/outbox', async (req, reply) => {
    if (!(await federationGuard(reply))) return;
    const { handle } = req.params as { handle: string };
    const channel = await findChannelByHandle(handle);
    if (!channel || channel.bannedAt !== null) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: '' } });
    }
    const outboxUrl = `${accountActorUri(channel.handle)}/outbox`;
    if ((req.query as { page?: string }).page === undefined) {
      return send(reply, {
        '@context': AP_CONTEXT,
        id: outboxUrl,
        type: 'OrderedCollection',
        totalItems: 0,
        first: `${outboxUrl}?page=1`,
      });
    }
    return send(reply, {
      '@context': AP_CONTEXT,
      id: `${outboxUrl}?page=1`,
      type: 'OrderedCollectionPage',
      totalItems: 0,
      partOf: outboxUrl,
      orderedItems: [],
    });
  });

  // ── Inbox (shared + pro Actor) ─────────────────────────────────────
  async function inboxHandler(req: FastifyRequest, reply: import('fastify').FastifyReply) {
    if (!(await federationGuard(reply))) return;

    // 1. Signatur prüfen
    const signatureHeader = req.headers.signature as string | undefined;
    const parsed = signatureHeader ? parseSignatureHeader(signatureHeader) : null;
    if (!parsed) {
      return reply.code(401).send({ error: { code: 'UNSIGNED', message: 'HTTP-Signatur fehlt.' } });
    }
    const senderDomain = new URL(parsed.keyId).host;
    if (await isDomainBlocked(senderDomain)) {
      return reply
        .code(403)
        .send({ error: { code: 'BLOCKED', message: 'Instanz ist blockiert.' } });
    }
    const publicKeyPem = await resolveActorPublicKey(parsed.keyId);
    const url = new URL(req.raw.url ?? req.url, 'http://localhost');
    const valid =
      publicKeyPem !== null &&
      verifySignature({
        parsed,
        publicKeyPem,
        method: req.method,
        path: url.pathname + url.search,
        headers: req.headers,
      });
    if (!valid) {
      return reply
        .code(401)
        .send({ error: { code: 'BAD_SIGNATURE', message: 'Ungültige HTTP-Signatur.' } });
    }

    // 2. Digest prüfen (falls mitgesendet)
    const digest = req.headers.digest as string | undefined;
    if (digest && req.rawApBody !== undefined && sha256Digest(req.rawApBody) !== digest) {
      return reply
        .code(401)
        .send({ error: { code: 'BAD_DIGEST', message: 'Digest stimmt nicht überein.' } });
    }

    // 3. Aktivität verarbeiten (asynchron-fehlertolerant)
    try {
      // Authentifizierter Absender = Actor hinter dem verifizierten keyId
      // (ohne #-Fragment) — bindet body.actor an die geprüfte Signatur.
      const signerActor = parsed.keyId.split('#')[0];
      await handleInboxActivity(req.body as Record<string, unknown>, req.log, signerActor);
    } catch (err) {
      req.log.warn({ err }, 'Inbox-Aktivität fehlgeschlagen');
    }
    return reply.code(202).send({ ok: true });
  }

  app.post('/ap/inbox', inboxHandler);
  app.post('/ap/channels/:handle/inbox', inboxHandler);
  app.post('/ap/accounts/:handle/inbox', inboxHandler);
};

export default apRoutes;
