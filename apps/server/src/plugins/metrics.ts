// Laufende Zählung für /metrics (services/metrics.ts): HTTP-Anfragen nach
// Routen-VORLAGE (`/api/v1/videos/:id`, nie die echte URL — sonst wüchse die
// Zahl der Zeitreihen mit jeder Video-ID) und offene WebSockets je Art.
// Nach @fastify/websocket registrieren: dessen Server hängt hier am Ereignis.
import fp from 'fastify-plugin';
import {
  httpDuration,
  httpRequests,
  socketClosed,
  socketKindOf,
  socketOpened,
} from '../services/metrics.js';

export default fp(
  async (app) => {
    app.addHook('onResponse', async (req, reply) => {
      const route = req.routeOptions.url ?? 'unmatched';
      httpRequests.inc({ method: req.method, route, status: String(reply.statusCode) });
      httpDuration.observe({ method: req.method, route }, reply.elapsedTime / 1000);
    });

    app.websocketServer.on('connection', (socket, request) => {
      const kind = socketKindOf(request.url);
      socketOpened(kind);
      socket.once('close', () => socketClosed(kind));
    });
  },
  { name: 'metrics', dependencies: ['@fastify/websocket'] },
);
