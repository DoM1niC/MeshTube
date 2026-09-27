// Nachrichten-Drehscheibe für „Gemeinsam ansehen" (Watch Party).
//
// Jedes Mitglied hält EINE WebSocket-Verbindung je Tab (routes/watchParties.ts).
// Der Hub verteilt Wiedergabestand, Mitgliederliste und Chat an alle Sockets
// einer Party.
//
// Mehrere Server-Instanzen: Wie Livechat und Cast hält jede Instanz nur ihre
// eigenen Sockets; Ereignisse laufen zusätzlich über Valkey Pub/Sub
// (`party:<id>`). Wer verbunden ist, steht im ZSET `party:presence:<id>` —
// Mitglied `<userId>:<instanz>`, Wert = letztes Lebenszeichen. Je Instanz, damit
// das Trennen eines Tabs auf Instanz A den zweiten Tab desselben Nutzers auf
// Instanz B nicht offline meldet. Der Chat-Verlauf (für Nachzügler) liegt in der
// Liste `party:chat:<id>`. In Tests läuft alles lokal.
import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import type {
  PartyChatMessage,
  PartyPlayback,
  PartyServerEvent,
  PartyMember,
} from '@meshtube/shared';
import { env, isTest } from '../env.js';
import { randomToken } from '../lib/crypto.js';
import { rkey } from '../lib/redisKeys.js';
import type { DbUser } from '../services/users.js';
import { findPartyById, partyMembersInfo, touchParties } from '../services/watchParties.js';

/** Minimaler WebSocket-Typ (ws-Bibliothek von @fastify/websocket). */
export interface PartySocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
}

export interface PartyHub {
  /** Verbindung einhängen (nach dem welcome) — meldet allen die neue Mitgliederliste. */
  attach(partyId: string, socket: PartySocket, user: DbUser): void;
  detach(partyId: string, socket: PartySocket): void;
  /** Gerade verbundene Nutzer (über alle Instanzen). */
  onlineUserIds(partyId: string): Promise<string[]>;
  broadcastPlayback(partyId: string, playback: PartyPlayback, by: PartyMember | null): void;
  /** Mitgliederliste neu aufbauen und an alle senden (Gastgeber-/Moduswechsel). */
  refreshMembers(partyId: string): void;
  /** Chat-Nachricht merken (für Nachzügler) und verteilen. */
  postChat(partyId: string, message: PartyChatMessage): Promise<void>;
  chatHistory(partyId: string): Promise<PartyChatMessage[]>;
  /** Party beendet: allen melden und die Verbindungen schließen. */
  end(partyId: string, reason: 'host' | 'expired'): void;
  /** Verbindungen eines Nutzers trennen (hat die Party verlassen). */
  kickUser(partyId: string, userId: string): void;
  markAlive(socket: PartySocket): void;
}

declare module 'fastify' {
  interface FastifyInstance {
    partyHub: PartyHub;
  }
}

const OPEN = 1;
/** Takt für Ping/Pong und das Auffrischen der Anwesenheit. */
const BEAT_MS = 30_000;
/** Ohne Auffrischung gilt eine Verbindung danach als weg (Instanz abgestürzt). */
const PRESENCE_TTL_MS = 95_000;
/** Chat-Verlauf für Nachzügler. */
const CHAT_HISTORY = 50;
const CHAT_TTL_MS = 24 * 3600 * 1000;
/** „Zuletzt aktiv" der Party höchstens so oft schreiben (verwaiste Parties enden). */
const TOUCH_EVERY_MS = 5 * 60 * 1000;

type BusMessage =
  | { kind: 'event'; event: PartyServerEvent }
  | { kind: 'members' }
  | { kind: 'end'; reason: 'host' | 'expired' }
  | { kind: 'kick'; userId: string };

interface Entry {
  user: DbUser;
}

function sendJson(socket: PartySocket, event: PartyServerEvent): void {
  if (socket.readyState !== OPEN) return;
  try {
    socket.send(JSON.stringify(event));
  } catch {
    /* Socket bereits tot — das close-Event räumt auf */
  }
}

export default fp(
  async (app) => {
    const instanceId = randomToken();
    const useValkey = !isTest;

    const parties = new Map<string, Map<PartySocket, Entry>>();
    const alive = new WeakMap<PartySocket, boolean>();
    const localChat = new Map<string, PartyChatMessage[]>();
    let lastTouch = 0;

    const presenceKey = (id: string) => rkey(`party:presence:${id}`);
    const chatKey = (id: string) => rkey(`party:chat:${id}`);
    const channelPrefix = rkey('party:');
    // Kanäle `party:<id>` — die Schlüssel presence/chat haben einen Doppelpunkt
    // mehr und landen nie im Muster (Pub/Sub und Schlüssel sind ohnehin getrennt)
    const channel = (id: string) => `${channelPrefix}${id}`;

    function publish(partyId: string, message: BusMessage): void {
      if (!useValkey) return;
      void app.redis
        .publish(channel(partyId), JSON.stringify({ i: instanceId, p: message }))
        .catch(() => {});
    }

    function sendLocal(partyId: string, event: PartyServerEvent): void {
      const map = parties.get(partyId);
      if (!map) return;
      for (const socket of map.keys()) sendJson(socket, event);
    }

    function localUserIds(partyId: string): string[] {
      const map = parties.get(partyId);
      return map ? [...new Set([...map.values()].map((entry) => entry.user.id))] : [];
    }

    async function markPresent(partyId: string, userIds: string[]): Promise<void> {
      if (!useValkey || userIds.length === 0) return;
      const now = Date.now();
      const args: (string | number)[] = [];
      for (const userId of userIds) args.push(now, `${userId}:${instanceId}`);
      await app.redis.zadd(presenceKey(partyId), ...args).catch(() => {});
      await app.redis.pexpire(presenceKey(partyId), PRESENCE_TTL_MS * 2).catch(() => {});
    }

    // Mitgliederliste je Party bündeln: Beitritte/Abgänge kommen oft gehäuft
    // (Seitenwechsel = trennen + neu verbinden), die Liste braucht DB-Abfragen.
    const memberTimers = new Map<string, ReturnType<typeof setTimeout>>();
    function refreshMembersLocal(partyId: string): void {
      if (!parties.has(partyId) || memberTimers.has(partyId)) return;
      memberTimers.set(
        partyId,
        setTimeout(() => {
          memberTimers.delete(partyId);
          void (async () => {
            const party = await findPartyById(partyId);
            if (!party || !parties.has(partyId)) return;
            const ids = await hub.onlineUserIds(partyId);
            const members = await partyMembersInfo(ids);
            // Gastgeber zuerst, dann alphabetisch — stabil, egal wer zuletzt kam
            members.sort((a, b) =>
              a.id === party.hostId ? -1 : b.id === party.hostId ? 1 : a.name.localeCompare(b.name),
            );
            sendLocal(partyId, {
              type: 'members',
              members,
              hostId: party.hostId,
              controlMode: party.controlMode,
            });
          })().catch((err: unknown) =>
            app.log.warn({ err }, 'Watch-Party-Mitgliederliste fehlgeschlagen'),
          );
        }, 40),
      );
    }

    function endLocal(partyId: string, reason: 'host' | 'expired'): void {
      const map = parties.get(partyId);
      if (!map) return;
      for (const socket of map.keys()) {
        sendJson(socket, { type: 'ended', reason });
        try {
          socket.close(4410, 'ended');
        } catch {
          /* schon zu */
        }
      }
      parties.delete(partyId);
      localChat.delete(partyId);
    }

    function kickLocal(partyId: string, userId: string): void {
      const map = parties.get(partyId);
      if (!map) return;
      for (const [socket, entry] of map) {
        if (entry.user.id !== userId) continue;
        try {
          socket.close(4403, 'left');
        } catch {
          /* schon zu */
        }
      }
    }

    // ── Valkey Pub/Sub ─────────────────────────────────────────────────
    let subscriber: Redis | null = null;
    if (useValkey) {
      subscriber = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: null });
      subscriber.on('error', (err) =>
        app.log.warn({ err: err.message }, 'Watch-Party-Subscriber-Fehler'),
      );
      await subscriber.connect().catch(() => {
        app.log.warn('Watch-Party-Pub/Sub: Valkey nicht erreichbar — nur lokale Zustellung');
      });
      await subscriber.psubscribe(`${channelPrefix}*`).catch(() => {});
      subscriber.on('pmessage', (_pattern, ch, message) => {
        let parsed: { i: string; p: BusMessage };
        try {
          parsed = JSON.parse(message) as { i: string; p: BusMessage };
        } catch {
          return;
        }
        if (parsed.i === instanceId) return; // schon lokal zugestellt
        const partyId = ch.slice(channelPrefix.length);
        const msg = parsed.p;
        if (msg.kind === 'event') sendLocal(partyId, msg.event);
        else if (msg.kind === 'members') refreshMembersLocal(partyId);
        else if (msg.kind === 'end') endLocal(partyId, msg.reason);
        else if (msg.kind === 'kick') kickLocal(partyId, msg.userId);
      });
    }

    // ── Hub ────────────────────────────────────────────────────────────
    const hub: PartyHub = {
      attach(partyId, socket, user) {
        let map = parties.get(partyId);
        if (!map) {
          map = new Map();
          parties.set(partyId, map);
        }
        map.set(socket, { user });
        alive.set(socket, true);
        void markPresent(partyId, [user.id]).then(() => hub.refreshMembers(partyId));
      },

      detach(partyId, socket) {
        const map = parties.get(partyId);
        const entry = map?.get(socket);
        if (!map || !entry) return;
        map.delete(socket);
        const stillHere = [...map.values()].some((e) => e.user.id === entry.user.id);
        if (map.size === 0) {
          // Letzte Verbindung hier weg: auch den lokalen Chat-Verlauf freigeben —
          // sonst blieben verwaiste Parties bis zum Neustart im Speicher (gelöscht
          // wurde er nur beim ausdrücklichen Beenden). Den Verlauf für Nachzügler
          // hält Valkey; der lokale ist nur der Notbehelf ohne Valkey.
          parties.delete(partyId);
          localChat.delete(partyId);
        }
        void (async () => {
          if (!stillHere && useValkey) {
            await app.redis
              .zrem(presenceKey(partyId), `${entry.user.id}:${instanceId}`)
              .catch(() => {});
          }
          hub.refreshMembers(partyId);
        })();
      },

      async onlineUserIds(partyId) {
        const ids = new Set(localUserIds(partyId));
        if (useValkey) {
          try {
            const members = await app.redis.zrangebyscore(
              presenceKey(partyId),
              Date.now() - PRESENCE_TTL_MS,
              '+inf',
            );
            for (const member of members) {
              const userId = member.slice(0, member.lastIndexOf(':'));
              if (userId) ids.add(userId);
            }
          } catch {
            /* Valkey weg → lokale Sicht genügt */
          }
        }
        return [...ids];
      },

      broadcastPlayback(partyId, playback, by) {
        const event: PartyServerEvent = { type: 'playback', playback, by, serverTime: Date.now() };
        sendLocal(partyId, event);
        publish(partyId, { kind: 'event', event });
      },

      refreshMembers(partyId) {
        refreshMembersLocal(partyId);
        publish(partyId, { kind: 'members' });
      },

      async postChat(partyId, message) {
        const history = localChat.get(partyId) ?? [];
        history.push(message);
        if (history.length > CHAT_HISTORY) history.splice(0, history.length - CHAT_HISTORY);
        localChat.set(partyId, history);
        if (useValkey) {
          await app.redis
            .multi()
            .lpush(chatKey(partyId), JSON.stringify(message))
            .ltrim(chatKey(partyId), 0, CHAT_HISTORY - 1)
            .pexpire(chatKey(partyId), CHAT_TTL_MS)
            .exec()
            .catch(() => {});
        }
        const event: PartyServerEvent = { type: 'chat', message };
        sendLocal(partyId, event);
        publish(partyId, { kind: 'event', event });
      },

      async chatHistory(partyId) {
        if (useValkey) {
          try {
            const raw = await app.redis.lrange(chatKey(partyId), 0, CHAT_HISTORY - 1);
            return raw.map((entry) => JSON.parse(entry) as PartyChatMessage).reverse();
          } catch {
            /* Fallback: was diese Instanz selbst gesehen hat */
          }
        }
        return [...(localChat.get(partyId) ?? [])];
      },

      end(partyId, reason) {
        endLocal(partyId, reason);
        publish(partyId, { kind: 'end', reason });
        if (useValkey) {
          void app.redis.del(presenceKey(partyId), chatKey(partyId)).catch(() => {});
        }
      },

      kickUser(partyId, userId) {
        kickLocal(partyId, userId);
        publish(partyId, { kind: 'kick', userId });
      },

      markAlive(socket) {
        alive.set(socket, true);
      },
    };

    // EIN Takt für alle Verbindungen: tote Sockets erkennen (Ping ohne Pong),
    // die Anwesenheit in Valkey auffrischen und die Parties als aktiv markieren.
    function checkAlive(socket: PartySocket): void {
      if (alive.get(socket) === false) {
        try {
          socket.terminate();
        } catch {
          /* schon weg */
        }
        return;
      }
      alive.set(socket, false);
      try {
        socket.ping();
      } catch {
        /* close-Event folgt */
      }
    }

    const beat = setInterval(() => {
      for (const [partyId, map] of parties) {
        for (const socket of map.keys()) checkAlive(socket);
        void markPresent(partyId, localUserIds(partyId));
      }
      const now = Date.now();
      if (now - lastTouch >= TOUCH_EVERY_MS) {
        lastTouch = now;
        void touchParties([...parties.keys()], now).catch(() => {});
      }
    }, BEAT_MS);
    beat.unref?.();

    app.decorate('partyHub', hub);

    app.addHook('onClose', async () => {
      clearInterval(beat);
      for (const timer of memberTimers.values()) clearTimeout(timer);
      if (subscriber) await subscriber.quit().catch(() => subscriber?.disconnect());
    });
  },
  { name: 'watch-party', dependencies: ['redis'] },
);
