import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import { env, isTest } from '../env.js';
import { randomToken } from '../lib/crypto.js';

// Minimaler WebSocket-Typ (ws-Bibliothek von @fastify/websocket)
export interface ChatSocket {
  send: (data: string) => void;
  readyState: number;
}

export interface ChatHub {
  join(streamId: string, socket: ChatSocket): void;
  leave(streamId: string, socket: ChatSocket): void;
  /** An alle Clients eines Streams senden (lokal + über Valkey an andere Instanzen). */
  publish(streamId: string, event: unknown): void;
}

declare module 'fastify' {
  interface FastifyInstance {
    chatHub: ChatHub;
  }
}

const OPEN = 1;

// Fan-out des Livechats über Valkey Pub/Sub: jede Instanz hält ihre lokalen
// Sockets, publiziert Ereignisse an einen Valkey-Kanal und verteilt eingehende
// (von anderen Instanzen) an ihre Sockets. Nachrichten der eigenen Instanz werden
// bereits lokal zugestellt und beim Empfang übersprungen (kein Doppelversand).
export default fp(
  async (app) => {
    const instanceId = randomToken();
    const localSockets = new Map<string, Set<ChatSocket>>();

    function broadcastLocal(streamId: string, event: unknown): void {
      const set = localSockets.get(streamId);
      if (!set) return;
      const data = JSON.stringify(event);
      for (const socket of set) {
        if (socket.readyState === OPEN) {
          try {
            socket.send(data);
          } catch {
            /* Socket bereits tot — leave() räumt beim close-Event auf */
          }
        }
      }
    }

    let subscriber: Redis | null = null;
    if (!isTest) {
      subscriber = new Redis(env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: null,
      });
      subscriber.on('error', (err) =>
        app.log.warn({ err: err.message }, 'Chat-Subscriber-Fehler'),
      );
      await subscriber.connect().catch(() => {
        app.log.warn('Chat-Pub/Sub: Valkey nicht erreichbar — nur lokaler Fan-out');
      });
      await subscriber.psubscribe('chat:*').catch(() => {});
      subscriber.on('pmessage', (_pattern, _channel, message) => {
        try {
          const parsed = JSON.parse(message) as { i: string; s: string; e: unknown };
          if (parsed.i === instanceId) return; // schon lokal zugestellt
          broadcastLocal(parsed.s, parsed.e);
        } catch {
          /* defektes Payload ignorieren */
        }
      });
    }

    const hub: ChatHub = {
      join(streamId, socket) {
        let set = localSockets.get(streamId);
        if (!set) {
          set = new Set();
          localSockets.set(streamId, set);
        }
        set.add(socket);
      },
      leave(streamId, socket) {
        const set = localSockets.get(streamId);
        if (!set) return;
        set.delete(socket);
        if (set.size === 0) localSockets.delete(streamId);
      },
      publish(streamId, event) {
        broadcastLocal(streamId, event);
        void app.redis
          .publish(`chat:${streamId}`, JSON.stringify({ i: instanceId, s: streamId, e: event }))
          .catch(() => {});
      },
    };

    app.decorate('chatHub', hub);
    app.addHook('onClose', async () => {
      if (subscriber) await subscriber.quit().catch(() => subscriber?.disconnect());
    });
  },
  { name: 'chat', dependencies: ['redis'] },
);
