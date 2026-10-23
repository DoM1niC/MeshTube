// „Auf dem Fernseher abspielen" (Cast) — Endpunkte. Ablauf und Sicherheit:
// services/cast.ts, Nachrichtenverteilung: plugins/cast.ts, Doku: docs/cast.md.
//
// Fernseher-Seite (ohne Anmeldung, ausgewiesen über ID + Geräte-Geheimnis im
// Body bzw. in der ersten WebSocket-Nachricht):
//   POST /cast/screens              registrieren → { screenId, secret }
//   POST /cast/screen/info          Name, angemeldetes Konto, gekoppelte Konten
//   POST /cast/screen/rename        Namen ändern
//   POST /cast/screen/link-code     Kopplungscode (8 Ziffern, 10 min)
//   POST /cast/screen/unlink        gekoppelte Konten entfernen (eins oder alle)
//   WS   /cast/screen               Befehle empfangen, Zustand melden
// Handy-Seite (angemeldet; Session, KEIN API-Token — Default-Deny):
//   GET    /cast/screens            steuerbare Fernseher
//   GET    /cast/link-codes/:code   Code prüfen („Mit ‚Wohnzimmer' koppeln?")
//   POST   /cast/link-codes/:code/confirm
//   DELETE /cast/screens/:id/link   Kopplung lösen
//   WS     /cast/remote/:screenId   Befehle senden, Zustand empfangen
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  castCommandSchema,
  castReportSchema,
  castScreenNameSchema,
  type CastControllerEvent,
  type CastScreenCommand,
  type CastScreenEvent,
  type CastScreenInfo,
} from '@meshtube/shared';
import { env, isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { localeOf, tr } from '../lib/i18n.js';
import { extrapolateReport, type CastSocket } from '../plugins/cast.js';
import {
  authenticateScreen,
  CAST_LINK_CODE_TTL_MS,
  castRelation,
  castUserInfo,
  clearCastItemCache,
  createLinkCode,
  findScreenById,
  findScreenByLinkCode,
  listScreenLinks,
  listScreensForUser,
  markLinkUsed,
  redeemLinkCode,
  registerScreen,
  removeScreenLinks,
  renameScreen,
  renderCastState,
  resolveCastItem,
  touchScreen,
  unlinkScreen,
  type DbCastScreen,
} from '../services/cast.js';
import { formatUserCode, normalizeUserCode } from '../services/deviceLogins.js';
import { validateSession } from '../services/sessions.js';
import { findUserById, type DbUser } from '../services/users.js';

const OPEN = 1;
/** Ohne `hello` innerhalb dieser Zeit wird die Fernseher-Verbindung geschlossen. */
const HELLO_TIMEOUT_MS = 10_000;
/** Fernseher: höchstens so viele Zustandsmeldungen je Sekunde. */
const MAX_REPORTS_PER_SECOND = 8;
/** Handy: höchstens so viele Befehle je 10 Sekunden. */
const MAX_COMMANDS_PER_WINDOW = 40;
/** Wie lange eine Rechteprüfung des Handys gilt, bevor sie erneut aus der DB kommt. */
const PERMISSION_TTL_MS = 10_000;

const screenAuthSchema = z.object({
  screenId: z.string().min(1).max(64),
  secret: z.string().min(1).max(200),
});
const codeParams = z.object({ code: z.string().max(32) });

function sendJson(socket: CastSocket, event: CastScreenEvent | CastControllerEvent): void {
  if (socket.readyState !== OPEN) return;
  try {
    socket.send(JSON.stringify(event));
  } catch {
    /* Socket bereits tot */
  }
}

function parseMessage(raw: unknown): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseCode(raw: string): string {
  const code = normalizeUserCode(raw);
  if (!code)
    throw new ApiError(404, 'CAST_CODE_NOT_FOUND', 'Dieser Code ist ungültig oder abgelaufen.');
  return code;
}

const castRoutes: FastifyPluginAsync = async (app) => {
  const hub = app.castHub;
  const rateLimit = (max: number) =>
    isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

  // Handys neu prüfen, sobald sich der Fernseher (neu) verbindet
  hub.setAuthorizer(async (screenId, userId) => {
    const screen = await findScreenById(screenId);
    return screen !== null && (await castRelation(screen, userId)) !== null;
  });

  async function requireScreen(body: unknown): Promise<DbCastScreen> {
    const { screenId, secret } = screenAuthSchema.parse(body ?? {});
    const screen = await authenticateScreen(screenId, secret);
    if (!screen) {
      throw new ApiError(401, 'UNKNOWN_SCREEN', 'Dieser Fernseher ist nicht (mehr) registriert.');
    }
    return screen;
  }

  async function screenInfoFor(
    screen: DbCastScreen,
    relation: 'account' | 'linked',
  ): Promise<CastScreenInfo> {
    const online = await hub.onlineScreens([screen.id]);
    return {
      id: screen.id,
      name: screen.name,
      online: online.has(screen.id),
      relation,
      lastSeenAt: screen.lastSeenAt,
    };
  }

  // ── Fernseher ────────────────────────────────────────────────────────

  app.post('/cast/screens', rateLimit(10), async (req, reply) => {
    const { name } = z.object({ name: castScreenNameSchema }).parse(req.body ?? {});
    const { screen, secret } = await registerScreen(name);
    return reply.code(201).send({ screenId: screen.id, secret, name: screen.name });
  });

  app.post('/cast/screen/info', rateLimit(60), async (req) => {
    const screen = await requireScreen(req.body);
    const owner = screen.userId ? await findUserById(screen.userId) : undefined;
    return {
      screen: { id: screen.id, name: screen.name },
      account: owner ? castUserInfo(owner) : null,
      links: await listScreenLinks(screen.id),
    };
  });

  app.post('/cast/screen/rename', rateLimit(20), async (req) => {
    const screen = await requireScreen(req.body);
    const { name } = z.object({ name: castScreenNameSchema }).parse(req.body);
    await renameScreen(screen.id, name);
    return { screen: { id: screen.id, name } };
  });

  app.post('/cast/screen/link-code', rateLimit(10), async (req, reply) => {
    const screen = await requireScreen(req.body);
    const { code } = await createLinkCode(screen.id);
    const userCode = formatUserCode(code);
    // Dieselbe Eingabeseite wie der Anmeldecode — das Handy muss nicht wissen,
    // welche Art Code der Fernseher gerade zeigt.
    const verificationUrl = `${env.PUBLIC_BASE_URL}/tv`;
    return reply.code(201).send({
      code: userCode,
      verificationUrl,
      verificationUrlComplete: `${verificationUrl}?code=${userCode}`,
      expiresIn: Math.round(CAST_LINK_CODE_TTL_MS / 1000),
    });
  });

  app.post('/cast/screen/unlink', rateLimit(30), async (req) => {
    const screen = await requireScreen(req.body);
    const { userId } = z.object({ userId: z.string().min(1).max(64).optional() }).parse(req.body);
    const removed = await removeScreenLinks(screen.id, userId);
    clearCastItemCache();
    // Die Handys dieser Konten dürfen ab sofort nichts mehr — außer das Konto
    // ist am Fernseher selbst angemeldet (dann bleibt es beim 'account'-Recht).
    const kicked = removed.filter((id) => id !== screen.userId);
    if (kicked.length > 0) hub.kickControllers(screen.id, kicked);
    return { removed: removed.length };
  });

  // ── Handy ────────────────────────────────────────────────────────────

  app.get('/cast/screens', { preHandler: app.requireAuth }, async (req) => {
    const rows = await listScreensForUser(req.user!.id);
    const online = await hub.onlineScreens(rows.map((row) => row.screen.id));
    const items: CastScreenInfo[] = rows.map(({ screen, relation }) => ({
      id: screen.id,
      name: screen.name,
      online: online.has(screen.id),
      relation,
      lastSeenAt: screen.lastSeenAt,
    }));
    // Erreichbare zuerst — die will man in der Auswahl oben sehen
    items.sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt);
    return { items };
  });

  app.get(
    '/cast/link-codes/:code',
    { preHandler: app.requireAuth, ...rateLimit(20) },
    async (req) => {
      const code = parseCode(codeParams.parse(req.params).code);
      const screen = await findScreenByLinkCode(code);
      if (!screen) {
        throw new ApiError(404, 'CAST_CODE_NOT_FOUND', 'Dieser Code ist ungültig oder abgelaufen.');
      }
      return { code: formatUserCode(code), screen: { id: screen.id, name: screen.name } };
    },
  );

  app.post(
    '/cast/link-codes/:code/confirm',
    { preHandler: app.requireAuth, ...rateLimit(20) },
    async (req) => {
      const code = parseCode(codeParams.parse(req.params).code);
      const user = req.user!;
      const screen = await redeemLinkCode(code, user.id);
      if (!screen) {
        throw new ApiError(404, 'CAST_CODE_NOT_FOUND', 'Dieser Code ist ungültig oder abgelaufen.');
      }
      // Fernseher zeigt „verbunden" und gleich einen frischen Code
      hub.sendToScreen(screen.id, { type: 'linked', user: castUserInfo(user) });
      const relation = (await castRelation(screen, user.id)) ?? 'linked';
      return { screen: await screenInfoFor(screen, relation) };
    },
  );

  app.delete('/cast/screens/:id/link', { preHandler: app.requireAuth }, async (req) => {
    const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
    const user = req.user!;
    const removed = await unlinkScreen(id, user.id);
    if (!removed) throw new ApiError(404, 'NOT_LINKED', 'Dieser Fernseher ist nicht gekoppelt.');
    clearCastItemCache();
    const screen = await findScreenById(id);
    // Ist das Konto dort angemeldet, bleibt das Recht — sonst Verbindung kappen
    if (!screen || screen.userId !== user.id) hub.kickControllers(id, [user.id]);
    return { ok: true };
  });

  // ── WebSocket: Fernseher ─────────────────────────────────────────────

  app.get<{ Querystring: { token?: string } }>(
    '/cast/screen',
    { websocket: true },
    (socket, req) => {
      // Listener SOFORT anhängen: Der Fernseher schickt sein `hello` direkt nach
      // dem Öffnen — eine Nachricht vor dem ersten await ginge sonst verloren.
      let screenId: string | null = null;
      let closed = false;
      let chain: Promise<void> = Promise.resolve();
      let windowStart = Date.now();
      let windowCount = 0;

      const helloTimer = setTimeout(() => {
        if (!screenId) socket.close(4401, 'hello timeout');
      }, HELLO_TIMEOUT_MS);

      // Konto des Fernsehers: Cookie/Bearer (Hook) oder ?token= (Clients ohne Header am Handshake)
      const userReady: Promise<DbUser | null> = req.user
        ? Promise.resolve(req.user)
        : req.query.token
          ? validateSession(req.query.token).catch(() => null)
          : Promise.resolve(null);

      async function handle(raw: unknown): Promise<void> {
        const msg = parseMessage(raw);
        if (!msg || closed) return;
        if (!screenId) {
          if (msg.type !== 'hello') return;
          const screen = await authenticateScreen(msg.screenId, msg.secret);
          if (!screen) {
            sendJson(socket, {
              type: 'error',
              code: 'UNKNOWN_SCREEN',
              message: tr('Dieser Fernseher ist nicht (mehr) registriert.', localeOf(req)),
            });
            socket.close(4401, 'unknown screen');
            return;
          }
          const user = await userReady;
          if (closed) return;
          clearTimeout(helloTimer);
          screenId = screen.id;
          await touchScreen(screen.id, user?.id ?? null);
          clearCastItemCache();
          // ERST willkommen heißen, dann einhängen: Der Fernseher leert beim
          // welcome seine Liste der Handys, die der Hub danach neu meldet.
          sendJson(socket, { type: 'welcome', screen: { id: screen.id, name: screen.name } });
          hub.attachScreen(screen.id, socket);
          return;
        }
        if (msg.type === 'state') {
          const now = Date.now();
          if (now - windowStart >= 1000) {
            windowStart = now;
            windowCount = 0;
          }
          if (++windowCount > MAX_REPORTS_PER_SECOND) return;
          const parsed = castReportSchema.safeParse(msg.state);
          if (!parsed.success) return;
          hub.publishReport(screenId, parsed.data);
        }
      }

      socket.on('message', (raw: unknown) => {
        chain = chain
          .then(() => handle(raw))
          .catch((err: unknown) =>
            req.log.warn({ err }, 'Cast-Nachricht (Fernseher) fehlgeschlagen'),
          );
      });
      socket.on('pong', () => hub.markAlive(socket));
      const onClose = () => {
        closed = true;
        clearTimeout(helloTimer);
        // Über die Kette, damit ein gerade laufendes `hello` erst fertig wird
        chain = chain.then(() => {
          if (screenId) hub.detachScreen(screenId, socket);
        });
      };
      socket.on('close', onClose);
      socket.on('error', onClose);
    },
  );

  // ── WebSocket: Handy (Fernbedienung) ─────────────────────────────────

  app.get<{ Params: { screenId: string }; Querystring: { token?: string } }>(
    '/cast/remote/:screenId',
    { websocket: true },
    (socket, req) => {
      const screenId = String(req.params.screenId).slice(0, 64);
      let closed = false;
      let chain: Promise<void> = Promise.resolve();
      let windowStart = Date.now();
      let windowCount = 0;
      let permission = { ok: true, at: Date.now() };

      // Meldungen in der Sprache dieses Handys (?lang= / Cookie / Accept-Language)
      const locale = localeOf(req);
      const error = (code: string, message: string) =>
        sendJson(socket, { type: 'error', code, message: tr(message, locale) });

      const setup = (async (): Promise<{ user: DbUser; screen: DbCastScreen } | null> => {
        let user: DbUser | null = req.user;
        if (!user && req.query.token)
          user = await validateSession(req.query.token).catch(() => null);
        if (!user) {
          error('UNAUTHORIZED', 'Anmeldung erforderlich.');
          socket.close(4401, 'unauthorized');
          return null;
        }
        const screen = await findScreenById(screenId);
        if (!screen || !(await castRelation(screen, user.id))) {
          error('NOT_FOUND', 'Diesen Fernseher kannst du nicht steuern.');
          socket.close(4404, 'not found');
          return null;
        }
        if (closed) return null;
        const [online, stored] = await Promise.all([
          hub.onlineScreens([screen.id]).then((set) => set.has(screen.id)),
          hub.lastReport(screen.id),
        ]);
        const state = stored ? await renderCastState(extrapolateReport(stored), user) : null;
        if (closed) return null;
        sendJson(socket, {
          type: 'welcome',
          screen: { id: screen.id, name: screen.name },
          online,
          state,
        });
        hub.attachController(screen.id, socket, user, locale);
        void markLinkUsed(screen.id, user.id).catch(() => {});
        return { user, screen };
      })().catch((err: unknown) => {
        req.log.warn({ err }, 'Cast-Verbindung (Handy) fehlgeschlagen');
        socket.close(1011, 'setup failed');
        return null;
      });

      /** Recht frisch prüfen (höchstens alle 10 s aus der DB): Kopplung gelöst, Konto gesperrt … */
      async function stillAllowed(userId: string): Promise<boolean> {
        if (permission.ok && Date.now() - permission.at < PERMISSION_TTL_MS) return true;
        const [screen, user] = await Promise.all([findScreenById(screenId), findUserById(userId)]);
        const ok =
          !!screen &&
          !!user &&
          user.bannedAt === null &&
          (await castRelation(screen, userId)) !== null;
        permission = { ok, at: Date.now() };
        return ok;
      }

      async function handle(raw: unknown): Promise<void> {
        const ctx = await setup;
        const msg = parseMessage(raw);
        if (!ctx || !msg || closed || msg.type !== 'command') return;

        const now = Date.now();
        if (now - windowStart >= 10_000) {
          windowStart = now;
          windowCount = 0;
        }
        if (++windowCount > MAX_COMMANDS_PER_WINDOW) {
          error('RATE_LIMITED', 'Zu viele Befehle — bitte kurz warten.');
          return;
        }
        const parsed = castCommandSchema.safeParse(msg.command);
        if (!parsed.success) {
          error('INVALID_COMMAND', 'Unbekannter Befehl.');
          return;
        }
        if (!(await stillAllowed(ctx.user.id))) {
          error('REVOKED', 'Die Verbindung zu diesem Fernseher wurde getrennt.');
          socket.close(4403, 'revoked');
          return;
        }
        const online = await hub.onlineScreens([screenId]);
        if (!online.has(screenId)) {
          error('SCREEN_OFFLINE', 'Der Fernseher ist gerade nicht erreichbar.');
          return;
        }

        const input = parsed.data;
        let command: CastScreenCommand;
        if (input.action === 'load' || input.action === 'enqueue') {
          // Starten darf man nur, was man selbst sehen darf
          const item = await resolveCastItem(input.item, ctx.user);
          if (!item) {
            error('NOT_AVAILABLE', 'Dieses Video ist nicht verfügbar.');
            return;
          }
          if (input.action === 'enqueue') {
            // Die Warteschlange des Fernsehers ist die der Watch-Seite: nur
            // lokale, normale Videos (Shorts laufen im Swipe-Feed, Live endet nie)
            if (item.kind !== 'video' || item.isShort) {
              error('QUEUE_UNSUPPORTED', 'Nur Videos lassen sich in die Warteschlange legen.');
              return;
            }
            command = { action: 'enqueue', item };
          } else {
            // Die Liste lädt der Fernseher selbst — mit SEINEN Rechten
            command = { action: 'load', item, startAt: input.startAt, list: input.list };
          }
        } else {
          command = input;
        }
        hub.sendToScreen(screenId, { type: 'command', command, from: castUserInfo(ctx.user) });
      }

      socket.on('message', (raw: unknown) => {
        chain = chain
          .then(() => handle(raw))
          .catch((err: unknown) => {
            req.log.warn({ err }, 'Cast-Befehl fehlgeschlagen');
            error('FAILED', 'Befehl fehlgeschlagen.');
          });
      });
      socket.on('pong', () => hub.markAlive(socket));
      const onClose = () => {
        closed = true;
        void setup.then(() => hub.detachController(screenId, socket));
      };
      socket.on('close', onClose);
      socket.on('error', onClose);
    },
  );
};

export default castRoutes;
