// Nachrichten-Drehscheibe für „Auf dem Fernseher abspielen" (Cast).
//
// Jeder Fernseher hält EINE WebSocket-Verbindung (routes/cast.ts), jedes
// steuernde Handy eine je Fernseher. Der Hub stellt Befehle an den Fernseher
// zu und verteilt dessen Zustandsmeldungen an die Handys — je Handy mit dessen
// Rechten aufbereitet (services/cast.ts → renderCastState).
//
// Mehrere Server-Instanzen: Wie beim Livechat hält jede Instanz nur ihre
// eigenen Sockets; Befehle und Meldungen laufen zusätzlich über Valkey
// Pub/Sub (`cast:screen:<id>` bzw. `cast:ctrl:<id>`), wer gerade online ist,
// steht unter `cast:online:<id>` (Wert = Instanz, läuft ohne Lebenszeichen ab).
// Nachrichten der eigenen Instanz sind schon lokal zugestellt und werden beim
// Empfang übersprungen. In Tests läuft alles rein lokal.
import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import type {
  CastControllerEvent,
  CastReport,
  CastScreenEvent,
  CastUserInfo,
} from '@meshtube/shared';
import { env, isTest } from '../env.js';
import { randomToken } from '../lib/crypto.js';
import { rkey } from '../lib/redisKeys.js';
import { castUserInfo, markScreenSeen, renderCastState } from '../services/cast.js';
import type { DbUser } from '../services/users.js';

import { tr, type Locale } from '../lib/i18n.js';
/** Minimaler WebSocket-Typ (ws-Bibliothek von @fastify/websocket). */
export interface CastSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
}

export interface StoredReport {
  report: CastReport;
  /** Serverzeit beim Eingang — daraus wird die Position hochgerechnet. */
  receivedAt: number;
}

export interface CastHub {
  /** Fernseher verbunden. Eine ältere Verbindung desselben Geräts fliegt raus. */
  attachScreen(screenId: string, socket: CastSocket): void;
  /** Fernseher getrennt — wirkt nur, wenn `socket` noch die aktuelle Verbindung ist. */
  detachScreen(screenId: string, socket: CastSocket): void;
  /** An den Fernseher senden (lokal oder über Valkey an die Instanz, die ihn hält). */
  sendToScreen(screenId: string, event: CastScreenEvent): void;
  /** Welche dieser Fernseher sind gerade verbunden? */
  onlineScreens(screenIds: string[]): Promise<Set<string>>;
  attachController(screenId: string, socket: CastSocket, user: DbUser, locale?: Locale): void;
  detachController(screenId: string, socket: CastSocket): void;
  /** Zustandsmeldung des Fernsehers an alle steuernden Handys. */
  publishReport(screenId: string, report: CastReport): void;
  /** Letzte Meldung eines Fernsehers (für Handys, die neu dazukommen). */
  lastReport(screenId: string): Promise<StoredReport | null>;
  /** Handys dieser Konten trennen (Kopplung gelöst) — null = alle Handys. */
  kickControllers(screenId: string, userIds: string[] | null): void;
  /** Lebenszeichen (pong) einer Verbindung. */
  markAlive(socket: CastSocket): void;
  /**
   * Rechteprüfung, mit der der Hub die steuernden Handys erneut prüft, sobald
   * sich der Fernseher (neu) verbindet — etwa nach einem Kontowechsel dort.
   */
  setAuthorizer(fn: (screenId: string, userId: string) => Promise<boolean>): void;
}

declare module 'fastify' {
  interface FastifyInstance {
    castHub: CastHub;
  }
}

const OPEN = 1;
/** Takt für Ping/Pong und das Auffrischen der Online-Markierung. */
const BEAT_MS = 30_000;
/** Ohne Auffrischung gilt ein Fernseher danach als offline (Instanz abgestürzt). */
const ONLINE_TTL_MS = 75_000;
/** Letzter Zustand bleibt so lange abrufbar (Handy verbindet sich später neu). */
const STATE_TTL_MS = 6 * 3600 * 1000;
/** „Zuletzt gesehen" während einer langen Verbindung höchstens so oft schreiben. */
const SEEN_REFRESH_MS = 3600 * 1000;

// Online-Markierung nur löschen, wenn sie noch UNS gehört — hat sich der
// Fernseher inzwischen bei einer anderen Instanz verbunden, bleibt er online.
const RELEASE_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

type CtrlMessage =
  | { kind: 'report'; stored: StoredReport }
  | { kind: 'presence'; online: boolean }
  | { kind: 'kick'; userIds: string[] | null };

interface ControllerEntry {
  user: DbUser;
  info: CastUserInfo;
  /** Sprache dieses Handys (Meldungen aus dem Hub) */
  locale: Locale;
}

function sendJson(socket: CastSocket, event: unknown): void {
  if (socket.readyState !== OPEN) return;
  try {
    socket.send(JSON.stringify(event));
  } catch {
    /* Socket bereits tot — das close-Event räumt auf */
  }
}

/** Position einer älteren Meldung auf JETZT hochrechnen (nur während der Wiedergabe). */
export function extrapolateReport(stored: StoredReport, now = Date.now()): CastReport {
  const { report, receivedAt } = stored;
  if (report.status !== 'playing') return report;
  let currentTime = report.currentTime + Math.max(0, now - receivedAt) / 1000;
  if (report.duration > 0) currentTime = Math.min(currentTime, report.duration);
  return { ...report, currentTime };
}

export default fp(
  async (app) => {
    const instanceId = randomToken();
    const useValkey = !isTest;

    const screens = new Map<string, CastSocket>();
    const controllers = new Map<string, Map<CastSocket, ControllerEntry>>();
    const reports = new Map<string, StoredReport>();
    const alive = new WeakMap<CastSocket, boolean>();
    const seenAt = new Map<string, number>();

    const onlineKey = (id: string) => rkey(`cast:online:${id}`);
    const stateKey = (id: string) => rkey(`cast:state:${id}`);
    const screenChannelPrefix = rkey('cast:screen:');
    const ctrlChannelPrefix = rkey('cast:ctrl:');

    function publish(channel: string, payload: unknown): void {
      if (!useValkey) return;
      void app.redis
        .publish(channel, JSON.stringify({ i: instanceId, p: payload }))
        .catch(() => {});
    }

    // ── lokale Zustellung ──────────────────────────────────────────────

    function deliverToScreenLocal(screenId: string, event: CastScreenEvent): boolean {
      const socket = screens.get(screenId);
      if (!socket) return false;
      sendJson(socket, event);
      return true;
    }

    function sendToControllersLocal(screenId: string, event: CastControllerEvent): void {
      const map = controllers.get(screenId);
      if (!map) return;
      for (const socket of map.keys()) sendJson(socket, event);
    }

    /** Dem Fernseher melden, welche Handys (dieser Instanz) ihn gerade steuern. */
    function announceControllersLocal(screenId: string): void {
      const map = controllers.get(screenId);
      if (!map) return;
      for (const entry of map.values()) {
        hub.sendToScreen(screenId, { type: 'controller', event: 'joined', user: entry.info });
      }
    }

    // Beim (Neu-)Verbinden des Fernsehers: Dürfen die Handys noch? Meldet sich
    // am Fernseher ein anderes Konto an, verlieren die Handys des alten Kontos
    // ihr Recht ('account') — und sollen dann nicht weiter mitlesen.
    let authorizer: ((screenId: string, userId: string) => Promise<boolean>) | null = null;
    function revalidateLocal(screenId: string): void {
      const map = controllers.get(screenId);
      const check = authorizer;
      if (!map || !check) return;
      const userIds = [...new Set([...map.values()].map((entry) => entry.user.id))];
      void (async () => {
        const denied: string[] = [];
        for (const userId of userIds) {
          if (!(await check(screenId, userId).catch(() => false))) denied.push(userId);
        }
        if (denied.length > 0) kickLocal(screenId, denied);
      })();
    }

    function kickLocal(screenId: string, userIds: string[] | null): void {
      const map = controllers.get(screenId);
      if (!map) return;
      for (const [socket, entry] of map) {
        if (userIds && !userIds.includes(entry.user.id)) continue;
        sendJson(socket, {
          type: 'error',
          code: 'REVOKED',
          message: tr('Die Verbindung zu diesem Fernseher wurde getrennt.', entry.locale),
        } satisfies CastControllerEvent);
        try {
          socket.close(4403, 'revoked');
        } catch {
          /* schon zu */
        }
      }
    }

    // Zustandsmeldungen je Fernseher bündeln: Die Aufbereitung ist asynchron
    // (DB-Abfragen je Handy). Kommt währenddessen eine neuere Meldung, zählt
    // nur noch die — so überholt keine alte Meldung eine neue.
    const fanOutSlots = new Map<string, { next: StoredReport | null; busy: boolean }>();

    function fanOutLocal(screenId: string, stored: StoredReport): void {
      if (!controllers.has(screenId)) return;
      let slot = fanOutSlots.get(screenId);
      if (!slot) {
        slot = { next: null, busy: false };
        fanOutSlots.set(screenId, slot);
      }
      slot.next = stored;
      if (slot.busy) return;
      slot.busy = true;
      const current = slot;
      void (async () => {
        while (current.next) {
          const pending = current.next;
          current.next = null;
          await renderForControllers(screenId, pending).catch((err) =>
            app.log.warn({ err }, 'Cast-Zustand konnte nicht verteilt werden'),
          );
        }
        current.busy = false;
        fanOutSlots.delete(screenId);
      })();
    }

    async function renderForControllers(screenId: string, stored: StoredReport): Promise<void> {
      const map = controllers.get(screenId);
      if (!map) return;
      // Einmal je KONTO aufbereiten, nicht je Verbindung (zwei Tabs, ein Konto)
      const byUser = new Map<string, { user: DbUser; sockets: CastSocket[] }>();
      for (const [socket, entry] of map) {
        const group = byUser.get(entry.user.id) ?? { user: entry.user, sockets: [] };
        group.sockets.push(socket);
        byUser.set(entry.user.id, group);
      }
      const report = extrapolateReport(stored);
      for (const { user, sockets } of byUser.values()) {
        const state = await renderCastState(report, user);
        for (const socket of sockets) sendJson(socket, { type: 'state', state });
      }
    }

    // ── Valkey Pub/Sub (nur mit mehreren Instanzen nötig, schadet einzeln nicht) ──

    let subscriber: Redis | null = null;
    if (useValkey) {
      subscriber = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: null });
      subscriber.on('error', (err) => app.log.warn({ err: err.message }, 'Cast-Subscriber-Fehler'));
      await subscriber.connect().catch(() => {
        app.log.warn('Cast-Pub/Sub: Valkey nicht erreichbar — nur lokale Zustellung');
      });
      await subscriber
        .psubscribe(`${screenChannelPrefix}*`, `${ctrlChannelPrefix}*`)
        .catch(() => {});
      subscriber.on('pmessage', (_pattern, channel, message) => {
        let parsed: { i: string; p: unknown };
        try {
          parsed = JSON.parse(message) as { i: string; p: unknown };
        } catch {
          return;
        }
        if (parsed.i === instanceId) return; // schon lokal zugestellt
        if (channel.startsWith(screenChannelPrefix)) {
          deliverToScreenLocal(
            channel.slice(screenChannelPrefix.length),
            parsed.p as CastScreenEvent,
          );
          return;
        }
        if (!channel.startsWith(ctrlChannelPrefix)) return;
        const screenId = channel.slice(ctrlChannelPrefix.length);
        const msg = parsed.p as CtrlMessage;
        if (msg.kind === 'report') {
          reports.set(screenId, msg.stored);
          fanOutLocal(screenId, msg.stored);
        } else if (msg.kind === 'presence') {
          sendToControllersLocal(screenId, { type: 'presence', online: msg.online });
          // Der Fernseher hat sich (neu) verbunden und kennt seine Handys nicht
          if (msg.online) {
            announceControllersLocal(screenId);
            revalidateLocal(screenId);
          }
        } else if (msg.kind === 'kick') {
          kickLocal(screenId, msg.userIds);
        }
      });
    }

    // ── Hub ────────────────────────────────────────────────────────────

    const hub: CastHub = {
      attachScreen(screenId, socket) {
        const previous = screens.get(screenId);
        screens.set(screenId, socket);
        alive.set(socket, true);
        seenAt.set(screenId, Date.now());
        if (previous && previous !== socket) {
          try {
            previous.close(4000, 'replaced');
          } catch {
            /* schon zu */
          }
        }
        if (useValkey) {
          void app.redis.set(onlineKey(screenId), instanceId, 'PX', ONLINE_TTL_MS).catch(() => {});
        }
        sendToControllersLocal(screenId, { type: 'presence', online: true });
        announceControllersLocal(screenId);
        revalidateLocal(screenId);
        publish(ctrlChannelPrefix + screenId, {
          kind: 'presence',
          online: true,
        } satisfies CtrlMessage);
      },

      detachScreen(screenId, socket) {
        if (screens.get(screenId) !== socket) return; // längst ersetzt
        screens.delete(screenId);
        seenAt.delete(screenId);
        void markScreenSeen(screenId).catch(() => {});
        const announceOffline = () => {
          sendToControllersLocal(screenId, { type: 'presence', online: false });
          publish(ctrlChannelPrefix + screenId, {
            kind: 'presence',
            online: false,
          } satisfies CtrlMessage);
        };
        if (!useValkey) {
          announceOffline();
          return;
        }
        // Nur „offline" melden, wenn die Markierung noch uns gehörte — sonst
        // ist der Fernseher längst bei einer anderen Instanz wieder da.
        void app.redis
          .eval(RELEASE_SCRIPT, 1, onlineKey(screenId), instanceId)
          .then((released) => {
            if (Number(released) === 1) announceOffline();
          })
          .catch(() => announceOffline());
      },

      sendToScreen(screenId, event) {
        if (deliverToScreenLocal(screenId, event)) return;
        publish(screenChannelPrefix + screenId, event);
      },

      async onlineScreens(screenIds) {
        const online = new Set(screenIds.filter((id) => screens.has(id)));
        const rest = screenIds.filter((id) => !online.has(id));
        if (!useValkey || rest.length === 0) return online;
        try {
          const pipeline = app.redis.pipeline();
          for (const id of rest) pipeline.exists(onlineKey(id));
          const result = await pipeline.exec();
          result?.forEach(([err, value], index) => {
            if (!err && Number(value) > 0) online.add(rest[index]!);
          });
        } catch {
          /* Valkey weg → lokale Sicht genügt */
        }
        return online;
      },

      attachController(screenId, socket, user, locale = 'de') {
        let map = controllers.get(screenId);
        if (!map) {
          map = new Map();
          controllers.set(screenId, map);
        }
        const info = castUserInfo(user);
        map.set(socket, { user, info, locale });
        alive.set(socket, true);
        hub.sendToScreen(screenId, { type: 'controller', event: 'joined', user: info });
      },

      detachController(screenId, socket) {
        const map = controllers.get(screenId);
        const entry = map?.get(socket);
        if (!map || !entry) return;
        map.delete(socket);
        if (map.size === 0) controllers.delete(screenId);
        hub.sendToScreen(screenId, { type: 'controller', event: 'left', user: entry.info });
      },

      publishReport(screenId, report) {
        const stored: StoredReport = { report, receivedAt: Date.now() };
        reports.set(screenId, stored);
        fanOutLocal(screenId, stored);
        if (useValkey) {
          void app.redis
            .set(stateKey(screenId), JSON.stringify(stored), 'PX', STATE_TTL_MS)
            .catch(() => {});
        }
        publish(ctrlChannelPrefix + screenId, { kind: 'report', stored } satisfies CtrlMessage);
      },

      async lastReport(screenId) {
        const local = reports.get(screenId);
        if (local) return local;
        if (!useValkey) return null;
        try {
          const raw = await app.redis.get(stateKey(screenId));
          return raw ? (JSON.parse(raw) as StoredReport) : null;
        } catch {
          return null;
        }
      },

      kickControllers(screenId, userIds) {
        kickLocal(screenId, userIds);
        publish(ctrlChannelPrefix + screenId, { kind: 'kick', userIds } satisfies CtrlMessage);
      },

      markAlive(socket) {
        alive.set(socket, true);
      },

      setAuthorizer(fn) {
        authorizer = fn;
      },
    };

    // EIN Takt für alle Verbindungen: tote Sockets erkennen (Ping ohne Pong —
    // etwa ein Fernseher, dem der Router die Leitung gekappt hat; ohne das
    // bliebe er bis zum TCP-Timeout „online"), die Online-Markierung in Valkey
    // auffrischen und „zuletzt gesehen" gelegentlich nachziehen. Die Pings
    // halten nebenbei die Verbindung durch Reverse-Proxys mit Leerlauf-Timeout.
    function checkAlive(socket: CastSocket): void {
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
      const now = Date.now();
      for (const [screenId, socket] of screens) {
        checkAlive(socket);
        if (useValkey) {
          void app.redis.set(onlineKey(screenId), instanceId, 'PX', ONLINE_TTL_MS).catch(() => {});
        }
        if (now - (seenAt.get(screenId) ?? 0) > SEEN_REFRESH_MS) {
          seenAt.set(screenId, now);
          void markScreenSeen(screenId, now).catch(() => {});
        }
      }
      for (const map of controllers.values()) {
        for (const socket of map.keys()) checkAlive(socket);
      }
    }, BEAT_MS);
    beat.unref?.();

    app.decorate('castHub', hub);

    app.addHook('onClose', async () => {
      clearInterval(beat);
      if (subscriber) await subscriber.quit().catch(() => subscriber?.disconnect());
    });
  },
  { name: 'cast', dependencies: ['redis'] },
);
