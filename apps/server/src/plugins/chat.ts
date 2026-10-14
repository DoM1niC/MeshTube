import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import { env, isTest } from '../env.js';
import { rkey } from '../lib/redisKeys.js';
import { setChatPublisher } from '../lib/chatBroadcast.js';
import { randomToken } from '../lib/crypto.js';

// Minimaler WebSocket-Typ (ws-Bibliothek von @fastify/websocket)
export interface ChatSocket {
  send: (data: string) => void;
  readyState: number;
}

export interface ChatPresence {
  /** angemeldete Anwesende (für die Memberliste) */
  userIds: string[];
  /** alle Verbindungen inkl. nicht angemeldeter Zuschauer */
  total: number;
}

export interface ChatHub {
  join(streamId: string, socket: ChatSocket, userId: string | null): void;
  leave(streamId: string, socket: ChatSocket): void;
  /** An alle Clients eines Streams senden (lokal + über Valkey an andere Instanzen). */
  publish(streamId: string, event: unknown): void;
  /** Nur an die Verbindungen EINES Nutzers senden (Flüstern) — instanzübergreifend. */
  sendToUser(userId: string, event: unknown): void;
  /** Wer ist gerade im Chat dieses Streams? */
  presence(streamId: string): Promise<ChatPresence>;
}

declare module 'fastify' {
  interface FastifyInstance {
    chatHub: ChatHub;
  }
}

const OPEN = 1;

// Präsenz-Fenster: Ein Eintrag gilt als lebendig, solange er jünger als
// PRESENCE_TTL_MS ist. Der Heartbeat frischt alle lokalen Verbindungen im
// PRESENCE_BEAT_MS-Takt auf — großzügig gestaffelt, damit ein kurzer
// Valkey-Aussetzer niemanden aus der Liste wirft.
const PRESENCE_BEAT_MS = 30_000;
const PRESENCE_TTL_MS = 95_000;

// Fan-out des Livechats über Valkey Pub/Sub: jede Instanz hält ihre lokalen
// Sockets, publiziert Ereignisse an einen Valkey-Kanal und verteilt eingehende
// (von anderen Instanzen) an ihre Sockets. Nachrichten der eigenen Instanz werden
// bereits lokal zugestellt und beim Empfang übersprungen (kein Doppelversand).
export default fp(
  async (app) => {
    const instanceId = randomToken();
    // streamId → Socket → { userId, key }. Der Key identifiziert die VERBINDUNG
    // instanzübergreifend (mehrere Tabs desselben Nutzers zählen einzeln).
    const localSockets = new Map<string, Map<ChatSocket, { userId: string | null; key: string }>>();
    // userId → Sockets (für Flüstern; ein Nutzer kann in mehreren Streams offen haben)
    const userSockets = new Map<string, Set<ChatSocket>>();
    let connectionSeq = 0;

    function broadcastLocal(streamId: string, event: unknown): void {
      const map = localSockets.get(streamId);
      if (!map) return;
      const data = JSON.stringify(event);
      for (const socket of map.keys()) {
        if (socket.readyState === OPEN) {
          try {
            socket.send(data);
          } catch {
            /* Socket bereits tot — leave() räumt beim close-Event auf */
          }
        }
      }
    }

    function deliverToUserLocal(userId: string, event: unknown): void {
      const set = userSockets.get(userId);
      if (!set) return;
      const data = JSON.stringify(event);
      for (const socket of set) {
        if (socket.readyState === OPEN) {
          try {
            socket.send(data);
          } catch {
            /* siehe oben */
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
      subscriber.on('error', (err) => app.log.warn({ err: err.message }, 'Chat-Subscriber-Fehler'));
      await subscriber.connect().catch(() => {
        app.log.warn('Chat-Pub/Sub: Valkey nicht erreichbar — nur lokaler Fan-out');
      });
      await subscriber.psubscribe(rkey('chat:*'), rkey('chatuser:*')).catch(() => {});
      subscriber.on('pmessage', (pattern, _channel, message) => {
        try {
          const parsed = JSON.parse(message) as { i: string; s: string; e: unknown };
          if (parsed.i === instanceId) return; // schon lokal zugestellt
          if (pattern === rkey('chatuser:*')) deliverToUserLocal(parsed.s, parsed.e);
          else broadcastLocal(parsed.s, parsed.e);
        } catch {
          /* defektes Payload ignorieren */
        }
      });
    }

    const presenceKey = (streamId: string) => rkey(`chat:presence:${streamId}`);
    const viewersKey = (streamId: string) => rkey(`chat:viewers:${streamId}`);

    /** Eine Verbindung in Valkey als „lebendig" markieren. */
    function touch(streamId: string, entry: { userId: string | null; key: string }): void {
      const now = Date.now();
      const pipeline = app.redis.pipeline();
      pipeline.zadd(viewersKey(streamId), now, entry.key);
      pipeline.pexpire(viewersKey(streamId), PRESENCE_TTL_MS * 2);
      if (entry.userId) {
        // Score ist der jüngste Beat IRGENDEINER Verbindung dieses Nutzers —
        // deshalb zadd ohne GT/LT: der letzte Schreiber gewinnt, und das ist
        // immer der aktuellste Beat.
        pipeline.zadd(presenceKey(streamId), now, entry.userId);
        pipeline.pexpire(presenceKey(streamId), PRESENCE_TTL_MS * 2);
      }
      void pipeline.exec().catch(() => {});
    }

    // Ein Timer für ALLE Verbindungen statt einer pro Socket — bei tausenden
    // Zuschauern wären Einzel-Timer der teuerste Teil des Chats.
    const beat = setInterval(() => {
      for (const [streamId, map] of localSockets) {
        for (const entry of map.values()) touch(streamId, entry);
      }
    }, PRESENCE_BEAT_MS);
    beat.unref?.();

    const hub: ChatHub = {
      join(streamId, socket, userId) {
        let map = localSockets.get(streamId);
        if (!map) {
          map = new Map();
          localSockets.set(streamId, map);
        }
        const entry = { userId, key: `${instanceId}:${++connectionSeq}` };
        map.set(socket, entry);
        if (userId) {
          let set = userSockets.get(userId);
          if (!set) {
            set = new Set();
            userSockets.set(userId, set);
          }
          set.add(socket);
        }
        touch(streamId, entry);
      },
      leave(streamId, socket) {
        const map = localSockets.get(streamId);
        if (!map) return;
        const entry = map.get(socket);
        map.delete(socket);
        if (map.size === 0) localSockets.delete(streamId);
        if (!entry) return;

        void app.redis.zrem(viewersKey(streamId), entry.key).catch(() => {});
        if (entry.userId) {
          const set = userSockets.get(entry.userId);
          set?.delete(socket);
          if (set && set.size === 0) userSockets.delete(entry.userId);
          // Aus der Memberliste erst raus, wenn dieser Nutzer auf DIESER Instanz
          // keine Verbindung mehr in diesem Stream hat — ein zweiter Tab (oder
          // ein Reconnect) darf ihn nicht verschwinden lassen. Verbindungen auf
          // ANDEREN Instanzen halten ihn über ihren Heartbeat ohnehin am Leben.
          const stillHere = [...(localSockets.get(streamId)?.values() ?? [])].some(
            (e) => e.userId === entry.userId,
          );
          if (!stillHere) {
            void app.redis.zrem(presenceKey(streamId), entry.userId).catch(() => {});
          }
        }
      },
      publish(streamId, event) {
        broadcastLocal(streamId, event);
        void app.redis
          .publish(
            rkey(`chat:${streamId}`),
            JSON.stringify({ i: instanceId, s: streamId, e: event }),
          )
          .catch(() => {});
      },
      sendToUser(userId, event) {
        deliverToUserLocal(userId, event);
        void app.redis
          .publish(
            rkey(`chatuser:${userId}`),
            JSON.stringify({ i: instanceId, s: userId, e: event }),
          )
          .catch(() => {});
      },
      async presence(streamId) {
        const cutoff = Date.now() - PRESENCE_TTL_MS;
        // Ohne Verbindung gar nicht erst fragen: ioredis hielte die Befehle bis
        // zum nächsten Verbindungsversuch fest (bis ~10 s) — so lange hingen
        // Memberliste und Teilnehmerzahl jedes Zuschauers
        if (app.redis.status === 'ready') {
          try {
            // Abgelaufene Einträge zuerst wegräumen: ein hart abgestürzter Client
            // hinterlässt keinen leave()-Aufruf, nur einen alten Score.
            const pipeline = app.redis.pipeline();
            pipeline.zremrangebyscore(presenceKey(streamId), '-inf', cutoff);
            pipeline.zremrangebyscore(viewersKey(streamId), '-inf', cutoff);
            // stop als STRING: ioredis 6 nimmt für das Ende einer ZSET-Range
            // kein number mehr an (start weiterhin schon).
            pipeline.zrange(presenceKey(streamId), 0, '-1');
            pipeline.zcard(viewersKey(streamId));
            const result = await pipeline.exec();
            // exec() lehnt bei Verbindungsfehlern nicht ab, sondern liefert je
            // Befehl [Fehler, null] — ohne diese Prüfung hieß „Valkey weg" eine
            // leere Memberliste statt der lokalen Sicht
            if (result && !result.some(([err]) => err)) {
              const userIds = (result[2]?.[1] ?? []) as string[];
              const total = (result[3]?.[1] ?? 0) as number;
              return { userIds, total: Math.max(total, userIds.length) };
            }
          } catch {
            /* Valkey nicht erreichbar → lokale Sicht (siehe unten) */
          }
        }
        const map = localSockets.get(streamId);
        const entries = [...(map?.values() ?? [])];
        return {
          userIds: [...new Set(entries.map((e) => e.userId).filter((id): id is string => !!id))],
          total: entries.length,
        };
      },
    };

    app.decorate('chatHub', hub);
    // Services ohne Fastify-Zugriff (z. B. das Streamende in liveStreams.ts)
    // brauchen den Fan-out ebenfalls.
    setChatPublisher(hub.publish);

    app.addHook('onClose', async () => {
      clearInterval(beat);
      if (subscriber) await subscriber.quit().catch(() => subscriber?.disconnect());
    });
  },
  { name: 'chat', dependencies: ['redis'] },
);
