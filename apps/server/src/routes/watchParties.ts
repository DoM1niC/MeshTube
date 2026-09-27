// Gemeinsam ansehen (Watch Party) — Endpunkte. Regeln: services/watchParties.ts,
// Verteilung: plugins/watchParty.ts, Doku: docs/watch-party.md.
//
// Alle Routen verlangen eine Anmeldung (Session; API-Token sind per Default-Deny
// ausgeschlossen):
//   POST   /parties                 starten { videoId, position, playing }
//   GET    /parties/code/:code      Einladung ansehen (Gastgeber, Video, wer da ist)
//   POST   /parties/join/:code      beitreten
//   GET    /parties/:id             Stand (nur Mitglieder)
//   PATCH  /parties/:id             Gastgeber: { controlMode }
//   POST   /parties/:id/leave       verlassen (Gastgeber: Rolle geht weiter)
//   DELETE /parties/:id             Gastgeber: für alle beenden
//   WS     /parties/:id/ws          Wiedergabestand, Mitglieder, Chat
import type { FastifyPluginAsync } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import {
  createPartySchema,
  partyClientMessageSchema,
  partyControlModes,
  type PartyInfo,
  type PartyServerEvent,
} from '@meshtube/shared';
import { isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { localeOf, tr, type MsgParams } from '../lib/i18n.js';
import type { PartySocket } from '../plugins/watchParty.js';
import { validateSession } from '../services/sessions.js';
import type { DbUser } from '../services/users.js';
import {
  addPartyMember,
  applyPartyControl,
  canControlParty,
  changePartyVideo,
  createParty,
  endParty,
  findPartyByCode,
  findPartyById,
  isPartyActive,
  isPartyMember,
  partyMemberInfo,
  partyMembersInfo,
  pickNextHost,
  removePartyMember,
  renderPartyPreview,
  requireActiveParty,
  setPartyControlMode,
  setPartyHost,
  toPartyPlayback,
  type DbWatchParty,
} from '../services/watchParties.js';

const OPEN = 1;
/** Steuerbefehle je Verbindung: höchstens so viele je 10 Sekunden. */
const MAX_CONTROLS_PER_WINDOW = 30;
/** Chat je Verbindung: höchstens so viele Nachrichten je 10 Sekunden. */
const MAX_CHATS_PER_WINDOW = 8;

const idParams = z.object({ id: z.string().min(1).max(64) });
const codeParams = z.object({ code: z.string().min(1).max(32) });

function sendJson(socket: PartySocket, event: PartyServerEvent): void {
  if (socket.readyState !== OPEN) return;
  try {
    socket.send(JSON.stringify(event));
  } catch {
    /* Socket bereits tot */
  }
}

/** Einfaches Zeitfenster-Limit je Verbindung. */
function windowLimiter(max: number, windowMs: number) {
  let start = Date.now();
  let count = 0;
  return () => {
    const now = Date.now();
    if (now - start >= windowMs) {
      start = now;
      count = 0;
    }
    return ++count <= max;
  };
}

const watchPartyRoutes: FastifyPluginAsync = async (app) => {
  const hub = app.partyHub;
  const rateLimit = (max: number) =>
    isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

  async function partyInfo(party: DbWatchParty): Promise<PartyInfo> {
    const members = await partyMembersInfo(await hub.onlineUserIds(party.id));
    return {
      id: party.id,
      code: party.code,
      hostId: party.hostId,
      controlMode: party.controlMode,
      playback: toPartyPlayback(party),
      members,
      createdAt: party.createdAt,
    };
  }

  async function hostOnline(party: DbWatchParty): Promise<boolean> {
    return (await hub.onlineUserIds(party.id)).includes(party.hostId);
  }

  function requireHost(party: DbWatchParty, user: DbUser): void {
    if (party.hostId !== user.id) {
      throw new ApiError(403, 'NOT_HOST', 'Das darf nur der Gastgeber.');
    }
  }

  // ── REST ─────────────────────────────────────────────────────────────

  app.post('/parties', { preHandler: app.requireAuth, ...rateLimit(10) }, async (req, reply) => {
    const input = createPartySchema.parse(req.body ?? {});
    const party = await createParty(req.user!, input);
    return reply.code(201).send({ party: await partyInfo(party) });
  });

  app.get('/parties/code/:code', { preHandler: app.requireAuth, ...rateLimit(30) }, async (req) => {
    const { code } = codeParams.parse(req.params);
    const party = await findPartyByCode(code);
    if (!party) {
      throw new ApiError(404, 'PARTY_NOT_FOUND', 'Diese Einladung ist ungültig.');
    }
    if (!isPartyActive(party))
      throw new ApiError(410, 'PARTY_ENDED', 'Diese Watch Party ist beendet.');
    const online = await hub.onlineUserIds(party.id);
    return { party: await renderPartyPreview(party, req.user!, online.length) };
  });

  app.post(
    '/parties/join/:code',
    { preHandler: app.requireAuth, ...rateLimit(30) },
    async (req) => {
      const { code } = codeParams.parse(req.params);
      const party = await findPartyByCode(code);
      if (!party) throw new ApiError(404, 'PARTY_NOT_FOUND', 'Diese Einladung ist ungültig.');
      if (!isPartyActive(party)) {
        throw new ApiError(410, 'PARTY_ENDED', 'Diese Watch Party ist beendet.');
      }
      await addPartyMember(party.id, req.user!.id);
      return { party: await partyInfo(party) };
    },
  );

  app.get('/parties/:id', { preHandler: app.requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    const party = await requireActiveParty(id, req.user!.id);
    return { party: await partyInfo(party) };
  });

  app.patch('/parties/:id', { preHandler: app.requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { controlMode } = z
      .object({ controlMode: z.enum(partyControlModes) })
      .parse(req.body ?? {});
    const party = await requireActiveParty(id, req.user!.id);
    requireHost(party, req.user!);
    await setPartyControlMode(party.id, controlMode);
    hub.refreshMembers(party.id);
    return { ok: true };
  });

  app.post('/parties/:id/leave', { preHandler: app.requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    const user = req.user!;
    const party = await findPartyById(id);
    if (!party || !(await isPartyMember(party.id, user.id))) return { ok: true };
    if (party.hostId === user.id && isPartyActive(party)) {
      // Die Rolle geht an den, der am längsten dabei ist. Ist niemand mehr da,
      // endet die Party — ohne Gastgeber und ohne Publikum hätte sie keinen Sinn.
      const next = await pickNextHost(party.id, user.id, await hub.onlineUserIds(party.id));
      if (next) {
        await setPartyHost(party.id, next);
      } else {
        await endParty(party.id);
        hub.end(party.id, 'host');
      }
    }
    await removePartyMember(party.id, user.id);
    hub.kickUser(party.id, user.id);
    hub.refreshMembers(party.id);
    return { ok: true };
  });

  app.delete('/parties/:id', { preHandler: app.requireAuth }, async (req) => {
    const { id } = idParams.parse(req.params);
    const party = await requireActiveParty(id, req.user!.id);
    requireHost(party, req.user!);
    await endParty(party.id);
    hub.end(party.id, 'host');
    return { ok: true };
  });

  // ── WebSocket ────────────────────────────────────────────────────────

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>(
    '/parties/:id/ws',
    { websocket: true },
    (socket, req) => {
      // Listener SOFORT anhängen — eine Nachricht vor dem ersten await ginge
      // sonst verloren (wie beim Cast).
      const partyId = String(req.params.id).slice(0, 64);
      let closed = false;
      let chain: Promise<void> = Promise.resolve();
      const controlAllowed = windowLimiter(MAX_CONTROLS_PER_WINDOW, 10_000);
      const chatAllowed = windowLimiter(MAX_CHATS_PER_WINDOW, 10_000);

      // Meldungen in der Sprache dieses Zuschauers (?lang= / Cookie / Accept-Language)
      const locale = localeOf(req);
      const error = (code: string, message: string, params?: MsgParams) =>
        sendJson(socket, { type: 'error', code, message: tr(message, locale, params) });

      const setup = (async (): Promise<DbUser | null> => {
        let user: DbUser | null = req.user;
        if (!user && req.query.token)
          user = await validateSession(req.query.token).catch(() => null);
        if (!user) {
          error('UNAUTHORIZED', 'Anmeldung erforderlich.');
          socket.close(4401, 'unauthorized');
          return null;
        }
        const party = await findPartyById(partyId);
        if (!party || !(await isPartyMember(party.id, user.id))) {
          error('PARTY_NOT_FOUND', 'Diese Watch Party gibt es nicht (mehr).');
          socket.close(4404, 'not found');
          return null;
        }
        if (!isPartyActive(party)) {
          sendJson(socket, { type: 'ended', reason: party.endedAt ? 'host' : 'expired' });
          socket.close(4410, 'ended');
          return null;
        }
        const [info, messages] = await Promise.all([partyInfo(party), hub.chatHistory(party.id)]);
        if (closed) return null;
        // Der Neue steht im welcome schon selbst in der Liste; die übrigen
        // erfahren es über die Mitgliederliste, die attach() verschickt.
        if (!info.members.some((m) => m.id === user.id)) info.members.push(partyMemberInfo(user));
        sendJson(socket, { type: 'welcome', party: info, messages, serverTime: Date.now() });
        hub.attach(party.id, socket, user);
        return user;
      })().catch((err: unknown) => {
        req.log.warn({ err }, 'Watch-Party-Verbindung fehlgeschlagen');
        socket.close(1011, 'setup failed');
        return null;
      });

      /** Aktueller Stand an diesen Socket (nach verworfenem Befehl: wieder angleichen). */
      function resync(party: DbWatchParty): void {
        sendJson(socket, {
          type: 'playback',
          playback: toPartyPlayback(party),
          by: null,
          serverTime: Date.now(),
        });
      }

      async function handle(raw: unknown): Promise<void> {
        const user = await setup;
        if (!user || closed) return;
        let data: unknown;
        try {
          data = JSON.parse(String(raw));
        } catch {
          return;
        }
        const parsed = partyClientMessageSchema.safeParse(data);
        if (!parsed.success) return;
        const msg = parsed.data;

        if (msg.type === 'ping') {
          sendJson(socket, { type: 'pong', t: msg.t, serverTime: Date.now() });
          return;
        }

        if (msg.type === 'chat') {
          if (!chatAllowed()) {
            error('RATE_LIMITED', 'Zu viele Nachrichten — bitte kurz warten.');
            return;
          }
          await hub.postChat(partyId, {
            id: uuidv7(),
            user: partyMemberInfo(user),
            text: msg.text,
            at: Date.now(),
          });
          return;
        }

        // control / video: frischer Stand aus der DB (andere Instanzen schreiben mit)
        if (!controlAllowed()) {
          error('RATE_LIMITED', 'Zu viele Befehle — bitte kurz warten.');
          return;
        }
        const party = await findPartyById(partyId);
        if (!party || !isPartyActive(party)) {
          sendJson(socket, { type: 'ended', reason: 'expired' });
          socket.close(4410, 'ended');
          return;
        }
        if (!canControlParty(party, user.id, await hostOnline(party))) {
          error('NOT_ALLOWED', 'Nur der Gastgeber steuert die Wiedergabe.');
          resync(party);
          return;
        }

        if (msg.type === 'video') {
          if (msg.videoId === party.videoId && msg.kind === party.videoKind) return;
          try {
            const updated = await changePartyVideo(party, msg.kind, msg.videoId, user);
            hub.broadcastPlayback(partyId, toPartyPlayback(updated), partyMemberInfo(user));
          } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            error(err.code, err.template, err.params);
            resync(party);
          }
          return;
        }

        // Befehl für ein Video, das die Party schon verlassen hat → verwerfen
        // und den Absender auf den aktuellen Stand bringen
        if (msg.videoId !== party.videoId) {
          resync(party);
          return;
        }
        const updated = await applyPartyControl(party, msg);
        hub.broadcastPlayback(partyId, toPartyPlayback(updated), partyMemberInfo(user));
      }

      socket.on('message', (raw: unknown) => {
        chain = chain
          .then(() => handle(raw))
          .catch((err: unknown) => {
            req.log.warn({ err }, 'Watch-Party-Nachricht fehlgeschlagen');
            error('FAILED', 'Das hat nicht geklappt.');
          });
      });
      socket.on('pong', () => hub.markAlive(socket));
      const onClose = () => {
        closed = true;
        void setup.then(() => hub.detach(partyId, socket));
      };
      socket.on('close', onClose);
      socket.on('error', onClose);
    },
  );
};

export default watchPartyRoutes;
