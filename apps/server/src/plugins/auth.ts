import cookie from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { env, isDev } from '../env.js';
import { openViewerContext, setViewer } from '../lib/requestContext.js';
import { deleteSession, SESSION_TTL_MS, validateSession } from '../services/sessions.js';
import type { DbUser } from '../services/users.js';

export const SESSION_COOKIE = 'mt_session';

declare module 'fastify' {
  interface FastifyRequest {
    user: DbUser | null;
    /** /media: darf die Datei auch ohne Anmeldung gelesen werden? Steuert die Cache-Klasse. */
    mediaPublic?: boolean;
  }
  interface FastifyInstance {
    requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    // Admin ODER Moderator (Moderationsbereich)
    requireModerator: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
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
      // Cookie (Web) oder Authorization: Bearer (App/WebView) — gleiche Sessions
      const token = req.cookies[SESSION_COOKIE] ?? bearerToken(req);
      if (token) req.user = await validateSession(token);
      setViewer(req.user);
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
