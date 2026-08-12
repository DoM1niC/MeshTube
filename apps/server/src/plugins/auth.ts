import cookie from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { ApiTokenScope } from '@meshtube/shared';
import { env, isDev } from '../env.js';
import { openViewerContext, setApiToken, setViewer } from '../lib/requestContext.js';
import {
  looksLikeApiToken,
  resolveApiToken,
  touchApiToken,
  type ResolvedApiToken,
} from '../services/apiTokens.js';
import { deleteSession, SESSION_TTL_MS, validateSession } from '../services/sessions.js';
import { findUserById, type DbUser } from '../services/users.js';

export const SESSION_COOKIE = 'mt_session';

declare module 'fastify' {
  interface FastifyRequest {
    user: DbUser | null;
    /** Gesetzt, wenn die Anmeldung über ein API-Token kam (statt einer Session). */
    apiToken: ResolvedApiToken | null;
    /** /media: darf die Datei auch ohne Anmeldung gelesen werden? Steuert die Cache-Klasse. */
    mediaPublic?: boolean;
  }
  interface FastifyInstance {
    requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    // Admin ODER Moderator (Moderationsbereich)
    requireModerator: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyContextConfig {
    /**
     * Rechte, mit denen ein API-TOKEN diese Route aufrufen darf (eines genügt).
     * Fehlt die Angabe, ist die Route für Token GESPERRT — Default-Deny.
     *
     * Das ist bewusst so herum: eine neue Route ist damit automatisch nur per
     * Session erreichbar. Andersherum würde jeder künftige Endpunkt (löschen,
     * übertragen, moderieren) stillschweigend für alle Token aufgehen.
     */
    apiScopes?: readonly ApiTokenScope[];
  }
}

export function sessionCookieOptions() {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: !isDev && env.NODE_ENV !== 'test',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

export default fp(
  async (app) => {
    await app.register(cookie, { secret: env.APP_SECRET });

    app.decorateRequest('user', null);
    app.decorateRequest('apiToken', null);

    // Zuschauer-Kontext für die restliche Request-Kette. Damit können Serializer
    // (services/media.ts) geschützte Medien-URLs signieren, ohne den Viewer
    // durch ~25 Aufrufstellen zu reichen.
    //
    // BEWUSST ZWEI HOOKS — Details in lib/requestContext.ts: Der Store muss
    // SYNCHRON geöffnet werden, also vor dem ersten `await`. enterWith() bindet
    // an den gerade laufenden Async-Kontext; nach einem await wäre das ein
    // Kind-Kontext, den Fastifys eigene Fortsetzung nie sieht. Dieser Hook muss
    // der ERSTE onRequest-Hook der Instanz bleiben.
    app.addHook('onRequest', (_req, _reply, done) => {
      openViewerContext();
      done();
    });

    app.addHook('onRequest', async (req) => {
      // Cookie (Web) oder Authorization: Bearer (App/WebView) — gleiche Sessions.
      // Ein Bearer mit `mta_`-Präfix ist stattdessen ein API-Token.
      const token = req.cookies[SESSION_COOKIE] ?? bearerToken(req);
      if (token) {
        if (looksLikeApiToken(token)) {
          const resolved = await resolveApiToken(token);
          if (resolved) {
            const user = await findUserById(resolved.userId);
            // Gesperrte Konten: der Token ist damit sofort wertlos, ohne dass
            // ihn jemand einzeln widerrufen müsste.
            if (user && user.bannedAt === null) {
              req.user = user;
              req.apiToken = {
                id: resolved.id,
                scopes: resolved.scopes,
                channelIds: resolved.channelIds,
              };
              touchApiToken(resolved.id);
            }
          }
        } else {
          req.user = await validateSession(token);
        }
      }
      setViewer(req.user);
      setApiToken(req.apiToken);
    });

    /**
     * Default-Deny für API-Token: Eine Route ist für Token nur erreichbar, wenn
     * sie über `config.apiScopes` ausdrücklich zustimmt UND der Token eines der
     * genannten Rechte trägt.
     *
     * Läuft als eigener Hook nach der Anmeldung, weil erst ab `onRequest`
     * feststeht, welche Route getroffen wurde (`req.routeOptions`).
     */
    app.addHook('onRequest', async (req, reply) => {
      if (!req.apiToken) return;
      const allowed = req.routeOptions.config?.apiScopes;
      if (!allowed || allowed.length === 0) {
        await reply.code(403).send({
          error: {
            code: 'TOKEN_NOT_ALLOWED',
            message: 'Dieser Endpunkt ist für API-Token gesperrt — bitte anmelden.',
          },
        });
        return;
      }
      if (!allowed.some((scope) => req.apiToken!.scopes.includes(scope))) {
        await reply.code(403).send({
          error: {
            code: 'MISSING_SCOPE',
            message: `Dem Token fehlt das Recht: ${allowed.join(' oder ')}.`,
          },
        });
      }
    });

    app.decorate('requireAuth', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.user) {
        await reply
          .code(401)
          .send({ error: { code: 'UNAUTHORIZED', message: 'Anmeldung erforderlich.' } });
      }
    });

    app.decorate('requireAdmin', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.user) {
        await reply
          .code(401)
          .send({ error: { code: 'UNAUTHORIZED', message: 'Anmeldung erforderlich.' } });
        return;
      }
      if (req.user.role !== 'admin') {
        await reply
          .code(403)
          .send({ error: { code: 'FORBIDDEN', message: 'Admin-Rechte erforderlich.' } });
      }
    });

    app.decorate('requireModerator', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.user) {
        await reply
          .code(401)
          .send({ error: { code: 'UNAUTHORIZED', message: 'Anmeldung erforderlich.' } });
        return;
      }
      if (req.user.role !== 'admin' && req.user.role !== 'moderator') {
        await reply
          .code(403)
          .send({ error: { code: 'FORBIDDEN', message: 'Moderations-Rechte erforderlich.' } });
      }
    });
  },
  { name: 'auth' },
);

function bearerToken(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7) : undefined;
}

export async function destroySessionCookie(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[SESSION_COOKIE] ?? bearerToken(req);
  if (token) await deleteSession(token);
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}
