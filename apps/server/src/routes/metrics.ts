// GET /metrics — Prometheus-Textformat (services/metrics.ts).
//
// Nur mit `METRICS_TOKEN` (Env, mind. 16 Zeichen) als Bearer; ohne gesetzten
// Token gibt es den Endpunkt nicht (404). Der Pfad liegt am API-Server, nicht
// hinter dem Web-Proxy — Prometheus fragt den App-Port im internen Netz ab.
// Bewusst kein Admin-Login: Ein Scraper soll keine Sitzung brauchen, und eine
// Sitzung dürfte umgekehrt nicht an einen Dienst ohne Konto gehen.
import { timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { env } from '../env.js';
import { errorBody } from '../lib/errors.js';
import { renderMetrics } from '../services/metrics.js';

function tokenMatches(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

const metricsRoutes: FastifyPluginAsync = async (app) => {
  app.get('/metrics', async (req, reply) => {
    const expected = env.METRICS_TOKEN;
    if (!expected) {
      return reply.code(404).send(errorBody(req, 'NOT_FOUND', 'Nicht gefunden.'));
    }
    if (!tokenMatches(req.headers.authorization, expected)) {
      return reply
        .code(401)
        .header('www-authenticate', 'Bearer')
        .send(errorBody(req, 'UNAUTHORIZED', 'Anmeldung erforderlich.'));
    }
    return reply
      .type('text/plain; version=0.0.4; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(await renderMetrics());
  });
};

export default metricsRoutes;
