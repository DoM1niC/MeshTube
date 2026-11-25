import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import {
  CHAT_GUEST_PREFIX,
  CHAT_MEMBER_LIST_LIMIT,
  chatGuestJoinSchema,
  chatReactionSchema,
  chatSendSchema,
  chatTimeoutDurations,
  chatWhisperSchema,
  type ChatRole,
} from '@meshtube/shared';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { localeOf, msg, tr, type Msg, type MsgParams } from '../lib/i18n.js';
import { networkHash } from '../lib/networkHash.js';
import {
  assertChannelEditor,
  findChannelByHandle,
  findChannelById,
  type DbChannel,
} from '../services/channels.js';
import {
  addModerator,
  canModerateRole,
  checkGuestNetwork,
  checkSendAllowed,
  claimChatGuest,
  clearMessages,
  describeChatMembers,
  findChatGuest,
  findChatMessage,
  getActiveGuestRestriction,
  getActiveRestriction,
  getPinnedMessage,
  getStreamContext,
  getStreamSlowMode,
  guestIdOf,
  isReservedGuestName,
  listModerators,
  listRestrictions,
  loadHistory,
  loadWhispers,
  persistMessage,
  persistWhisper,
  purgeUserMessages,
  removeModerator,
  removeRestriction,
  resolveChatRole,
  setMessageReaction,
  setPinnedMessage,
  setRestriction,
  setSlowMode,
  softDeleteMessage,
  toChatMessage,
  type DbChatGuest,
  type DbChatRestriction,
} from '../services/chat.js';
import { guestMayChat } from '../services/liveAccess.js';
import { findStreamByChannelId } from '../services/liveStreams.js';
import { validateSession } from '../services/sessions.js';
import { findUserById, type DbUser } from '../services/users.js';

// Wer darf auf wen? Streamer/Admins sind unantastbar; Mods dürfen nur normale
// Nutzer und Gäste.
function canActOn(actorRole: ChatRole, targetRole: ChatRole): boolean {
  if (targetRole === 'streamer' || targetRole === 'admin') return false;
  if (targetRole === 'moderator') return actorRole === 'streamer' || actorRole === 'admin';
  return true;
}

/**
 * Adresse des Zuschauers (über den vertrauten Proxy). `req.ip` liest den Socket
 * der Anfrage — den hat nur eine echte Verbindung; `injectWS` (Tests) kommt
 * ohne aus und hätte sonst gar keine Adresse.
 */
function clientIp(req: FastifyRequest): string {
  try {
    return req.ip;
  } catch {
    const forwarded = req.headers['x-forwarded-for'];
    return (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim() ?? '';
  }
}

/** Name und Rolle hinter einer Autor-Kennung (Nutzer-ID oder `guest:<id>`). */
async function describeAuthor(
  channel: DbChannel,
  authorId: string,
): Promise<{ name: string; role: ChatRole } | null> {
  const guestId = guestIdOf(authorId);
  if (guestId) {
    const guest = await findChatGuest(guestId);
    return guest ? { name: guest.name, role: 'guest' } : null;
  }
  const user = await findUserById(authorId);
  return user ? { name: user.displayName, role: await resolveChatRole(channel, user) } : null;
}

const chatRoutes: FastifyPluginAsync = async (app) => {
  const hub = app.chatHub;

  // ── Moderations-Kernaktionen (von WS UND REST genutzt) ───────────────

  // Löschen prüft die Rollenhierarchie: Nachrichten von Streamer/Admin/anderen Mods
  // sind für Moderatoren unantastbar (Owner/Admin dürfen Mod-Nachrichten löschen).
  async function actionDelete(
    channel: DbChannel,
    streamId: string,
    actorRole: ChatRole,
    messageId: string,
    actorId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const msg = await findChatMessage(messageId);
    if (!msg || msg.streamId !== streamId || msg.deletedAt !== null) return { ok: true };
    if (msg.userId !== actorId) {
      const author = msg.userId ? await findUserById(msg.userId) : undefined;
      const authorRole: ChatRole = !msg.userId
        ? 'guest'
        : author
          ? await resolveChatRole(channel, author)
          : 'user';
      if (!canActOn(actorRole, authorRole)) {
        return { ok: false, error: 'Diese Nachricht kannst du nicht löschen.' };
      }
    }
    const deleted = await softDeleteMessage(messageId, actorId);
    if (deleted) hub.publish(streamId, { type: 'message_deleted', id: messageId });
    return { ok: true };
  }

  async function actionRestrict(
    channel: DbChannel,
    streamId: string,
    actor: DbUser,
    actorRole: ChatRole,
    targetUserId: string,
    type: 'timeout' | 'ban',
    duration: number | null,
    reason: string | null,
  ): Promise<{ ok: boolean; error?: string }> {
    // Nie gegen sich selbst — unabhängig von der Rolle (auch per /timeout, /ban, REST).
    if (targetUserId === actor.id) {
      return { ok: false, error: 'Dich selbst kannst du nicht sperren.' };
    }
    const target = await describeAuthor(channel, targetUserId);
    if (!target) return { ok: false, error: 'Nutzer nicht gefunden.' };
    if (!canActOn(actorRole, target.role)) {
      return { ok: false, error: 'Diesen Nutzer kannst du nicht moderieren.' };
    }
    await setRestriction(channel.id, targetUserId, type, duration, actor.id, reason);
    await purgeUserMessages(streamId, targetUserId, actor.id);
    hub.publish(streamId, { type: 'purge', userId: targetUserId });
    const minutes = Math.round((duration ?? 0) / 60);
    const label = type === 'ban' ? 'wurde dauerhaft gebannt' : `hat einen Timeout (${minutes} min)`;
    hub.publish(streamId, {
      type: 'system',
      // Strukturiert: Die Zuschauer eines Chats sprechen verschiedene Sprachen,
      // jeder Client formatiert selbst. `text` bleibt für ältere App-Versionen.
      kind: type === 'ban' ? 'banned' : 'timeout',
      target: target.name,
      actor: actor.displayName,
      minutes: type === 'ban' ? null : minutes,
      text: `${target.name} ${label} — von ${actor.displayName}.`,
    });
    return { ok: true };
  }

  async function actionUnban(
    channel: DbChannel,
    streamId: string,
    actor: DbUser,
    targetUserId: string,
  ): Promise<void> {
    await removeRestriction(channel.id, targetUserId);
    const target = await describeAuthor(channel, targetUserId);
    if (target) {
      hub.publish(streamId, {
        type: 'system',
        kind: 'unbanned',
        target: target.name,
        actor: actor.displayName,
        text: `${target.name} wurde entsperrt — von ${actor.displayName}.`,
      });
    }
  }

  async function actionClear(streamId: string, actorId: string): Promise<void> {
    await clearMessages(streamId, actorId);
    hub.publish(streamId, { type: 'cleared' });
  }

  async function actionPin(channel: DbChannel, streamId: string, messageId: string): Promise<void> {
    const msg = await findChatMessage(messageId);
    if (!msg || msg.streamId !== streamId || msg.deletedAt !== null) return;
    let message;
    if (msg.userId) {
      const author = await findUserById(msg.userId);
      if (!author) return;
      message = toChatMessage(msg, author.displayName, await resolveChatRole(channel, author));
    } else {
      message = toChatMessage(msg, msg.guestName ?? '', 'guest');
    }
    setPinnedMessage(streamId, message);
    hub.publish(streamId, { type: 'pinned', message });
  }

  function actionUnpin(streamId: string): void {
    setPinnedMessage(streamId, null);
    hub.publish(streamId, { type: 'pinned', message: null });
  }

  async function actionSlowMode(
    channel: DbChannel,
    streamId: string,
    seconds: number,
  ): Promise<number> {
    const value = await setSlowMode(channel.id, seconds);
    hub.publish(streamId, { type: 'slowmode', seconds: value });
    return value;
  }

  /**
   * Rollenwechsel sofort an den Betroffenen melden.
   *
   * `canModerate` kommt sonst NUR aus dem `welcome` beim Verbinden — wer gerade
   * ernannt oder abgesetzt wird, sähe seine Werkzeuge erst nach einem Neuladen.
   * Die Nachricht geht gezielt an diesen Nutzer (alle seine Tabs), nicht an den
   * ganzen Chat.
   */
  async function announceRole(channelId: string, targetUserId: string): Promise<void> {
    const stream = await findStreamByChannelId(channelId);
    if (!stream) return;
    const target = await findUserById(targetUserId);
    if (!target) return;
    const channel = await findChannelById(channelId);
    if (!channel) return;
    const role = await resolveChatRole(channel, target);
    hub.sendToUser(targetUserId, {
      type: 'role',
      streamId: stream.id,
      role,
      canModerate: canModerateRole(role),
    });
  }

  // ── WebSocket: /chat/:streamId ───────────────────────────────────────

  app.get<{ Params: { streamId: string }; Querystring: { token?: string } }>(
    '/chat/:streamId',
    { websocket: true },
    async (socket, req) => {
      const { streamId } = req.params;
      // Listener SOFORT anhängen, vor dem ersten await (wie beim Cast-Hub):
      // Ein `close` während der Vorbereitung kam sonst nie an — der Socket
      // blieb für immer im Hub, und der Heartbeat hielt ihn als Geist in der
      // Memberliste. Nachrichten aus diesem Fenster gingen still verloren;
      // sie warten jetzt, bis der Handler steht.
      let closed = false;
      let joined = false;
      let handleMessage: ((raw: Buffer) => Promise<void>) | null = null;
      const early: Buffer[] = [];
      socket.on('message', (raw: Buffer) => {
        if (handleMessage) void handleMessage(raw);
        else early.push(raw);
      });
      const gone = () => {
        closed = true;
        if (joined) hub.leave(streamId, socket);
      };
      socket.on('close', gone);
      socket.on('error', gone);

      const ctx = await getStreamContext(streamId);
      if (!ctx) {
        socket.close(1008, 'stream not found');
        return;
      }
      const { channel } = ctx;

      // Auth: Cookie/Bearer (Hook setzt req.user) oder ?token= (App-WebSocket)
      let user: DbUser | null = req.user;
      if (!user && req.query.token) {
        user = await validateSession(req.query.token);
      }
      const role: ChatRole | 'anon' = user ? await resolveChatRole(channel, user) : 'anon';
      const canMod = user ? canModerateRole(role as ChatRole) : false;
      // Gäste-Chat: Identität erst nach `{type:'guest'}`. Das Ticket bleibt für
      // die Prüfung bei jeder Nachricht (Passwort-Streams).
      let guest: DbChatGuest | null = null;
      let guestTicket: string | null = null;
      // Netz einmal je Verbindung (Sperren und Drosseln für Gäste)
      const ipHash = user ? null : networkHash(clientIp(req));

      if (closed) return;
      hub.join(streamId, socket, user?.id ?? null);
      joined = true;

      const send = (event: unknown) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(event));
      };
      // Fehler in der Sprache dieses Zuschauers (?lang= / Cookie / Accept-Language)
      const locale = localeOf(req);
      const sendError = (message: string | Msg, params?: MsgParams) =>
        send({ type: 'error', message: tr(message, locale, params) });

      send({
        type: 'history',
        messages: await loadHistory(channel, streamId, 50, user?.id ?? null),
      });
      send({
        type: 'welcome',
        role,
        canModerate: canMod,
        slowMode: ctx.stream.chatSlowModeSeconds,
        userId: user?.id ?? null,
        anonymousChat: ctx.stream.anonymousChat,
      });
      send({ type: 'pinned', message: getPinnedMessage(streamId) });
      // Bisherige Flüster-Unterhaltungen wiederherstellen — ein Neuladen der
      // Seite soll eine laufende private Unterhaltung nicht verschlucken.
      if (user) send({ type: 'whispers', messages: await loadWhispers(streamId, user.id, 50) });
      // Beim Join nur die ZAHL fürs Abzeichen; die Liste selbst (Namen, Avatare,
      // Rollen) erst auf Anfrage (`members`, Panel offen), nie als Dauer-Push:
      // Bei einem Streamstart mit tausend Zuschauern lud sonst jeder Beitritt
      // die Liste von bis zu 200 Anwesenden — und ein Broadcast pro
      // Beitritt/Abgang wäre der teuerste Teil des Chats.
      void hub
        .presence(streamId)
        .then((presence) => send({ type: 'member_count', total: presence.userIds.length }))
        .catch(() => {});

      // Slow-Mode-Wert (Einstellung) je Verbindung kurz cachen — die eigentliche
      // Drosselung läuft PRO NUTZER über checkSendAllowed (mehrere Tabs teilen sie).
      let slowModeCache = { value: ctx.stream.chatSlowModeSeconds, at: Date.now() };

      // Memberliste zusammenstellen und an DIESE Verbindung schicken.
      async function sendMembers(): Promise<void> {
        const presence = await hub.presence(streamId);
        const ids = presence.userIds.slice(0, CHAT_MEMBER_LIST_LIMIT);
        send({
          type: 'members',
          members: await describeChatMembers(channel, ids),
          // Eindeutige KONTEN, nicht Verbindungen: Wer mit Handy und Desktop
          // gleichzeitig zusieht, ist EIN Teilnehmer — sonst zeigt das Abzeichen
          // 2, während in der Liste eine Person steht. Die echte Zuschauerzahl
          // (inkl. Gästen) meldet ohnehin der Player aus MediaMTX.
          total: presence.userIds.length,
          truncated: presence.userIds.length > ids.length,
        });
      }

      function sendRestriction(restriction: DbChatRestriction): void {
        if (restriction.type === 'ban') return sendError('Du bist in diesem Chat gebannt.');
        const remaining = Math.max(
          0,
          Math.ceil(((restriction.expiresAt ?? 0) - Date.now()) / 1000),
        );
        sendError('Timeout aktiv — noch {remaining} s.', { remaining });
      }

      /**
       * Darf ein Gast hier gerade schreiben? Liest den Stream jedes Mal frisch:
       * Das Abschalten im Dashboard und ein neuer Zugriffsschutz wirken sofort,
       * nicht erst beim nächsten Verbinden. Liefert dabei den Slow-Mode mit.
       */
      async function guestState(): Promise<{ refusal: Msg | null; slowMode: number }> {
        const fresh = await getStreamContext(streamId);
        if (!fresh?.stream.anonymousChat) {
          return {
            refusal: msg('Der Gäste-Chat ist für diesen Stream ausgeschaltet.'),
            slowMode: 0,
          };
        }
        const slowMode = fresh.stream.chatSlowModeSeconds;
        if (!(await guestMayChat(fresh.stream, fresh.channel, guestTicket))) {
          return { refusal: msg('In diesem Stream können Gäste nicht mitschreiben.'), slowMode };
        }
        return { refusal: null, slowMode };
      }

      // Mod-Berechtigung bei JEDER Aktion frisch aus der DB prüfen (ein entzogener
      // Moderator verliert seine Rechte sofort, nicht erst beim Reconnect).
      async function requireMod(): Promise<ChatRole | null> {
        if (!user) {
          sendError('Keine Berechtigung.');
          return null;
        }
        const fresh = await resolveChatRole(channel, user);
        if (!canModerateRole(fresh)) {
          sendError('Keine Berechtigung.');
          return null;
        }
        return fresh;
      }

      handleMessage = async (raw: Buffer) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = msg.type;

        try {
          // Als Gast mitschreiben (bzw. umbenennen): Name + gemerkter Token
          if (type === 'guest') {
            if (user) return; // angemeldet schreibt man unter seinem Konto
            const parsed = chatGuestJoinSchema.safeParse({
              name: msg.name,
              token: msg.token,
              ticket: msg.ticket,
            });
            if (!parsed.success) {
              return sendError('Der Name muss 2–30 Zeichen lang sein (ohne Steuerzeichen).');
            }
            guestTicket = parsed.data.ticket ?? null;
            const { refusal } = await guestState();
            if (refusal) return sendError(refusal);
            const owner = await findUserById(channel.userId);
            if (isReservedGuestName(parsed.data.name, channel, owner?.displayName ?? null)) {
              return sendError('Diesen Namen kannst du als Gast nicht verwenden.');
            }
            if (!ipHash) return;
            // Netz-Sperre VOR dem Anlegen: Aus einem gesperrten Netz entsteht
            // gar nicht erst eine neue Identität.
            const netBlock = await getActiveGuestRestriction(channel.id, null, ipHash);
            if (netBlock) return sendRestriction(netBlock);
            const claimed = await claimChatGuest(
              parsed.data.name,
              parsed.data.token ?? null,
              ipHash,
            );
            if ('limited' in claimed) {
              return sendError('Zu viele neue Gast-Namen — bitte später erneut versuchen.');
            }
            const block = await getActiveGuestRestriction(channel.id, claimed.guest.id, ipHash);
            if (block) return sendRestriction(block);
            guest = claimed.guest;
            send({
              type: 'guest',
              userId: `${CHAT_GUEST_PREFIX}${guest.id}`,
              name: guest.name,
              // nur bei Neuausstellung — der Client merkt ihn sich
              token: claimed.token,
            });
            return;
          }

          if (type === 'send') {
            if (!user && !guest) return sendError('Melde dich an, um mitzuchatten.');
            const parsed = chatSendSchema.safeParse({ text: msg.text });
            if (!parsed.success) return sendError('Nachricht ist leer oder zu lang (max. 500).');
            const text = parsed.data.text;

            if (!user) {
              const author = guest!;
              const state = await guestState();
              if (state.refusal) return sendError(state.refusal);
              const block = await getActiveGuestRestriction(channel.id, author.id, author.ipHash);
              if (block) return sendRestriction(block);
              if (!checkGuestNetwork(streamId, author.ipHash)) {
                return sendError('Zu schnell — bitte kurz warten.');
              }
              const throttle = checkSendAllowed(
                streamId,
                `${CHAT_GUEST_PREFIX}${author.id}`,
                text,
                state.slowMode,
                false,
              );
              if (!throttle.ok) return sendError(throttle.error ?? 'Bitte kurz warten.');
              const dbMsg = await persistMessage(streamId, { guest: author }, text);
              hub.publish(streamId, {
                type: 'message',
                message: toChatMessage(dbMsg, author.name, 'guest'),
              });
              return;
            }

            const restriction = await getActiveRestriction(channel.id, user.id);
            if (restriction) return sendRestriction(restriction);

            if (Date.now() - slowModeCache.at > 5000) {
              slowModeCache = { value: await getStreamSlowMode(streamId), at: Date.now() };
            }
            // Rate-Limit + Slow-Mode + Dublettenschutz PRO NUTZER (Mods ausgenommen vom Slow-Mode)
            const throttle = checkSendAllowed(streamId, user.id, text, slowModeCache.value, canMod);
            if (!throttle.ok) return sendError(throttle.error ?? 'Bitte kurz warten.');

            const dbMsg = await persistMessage(streamId, { userId: user.id }, text);
            hub.publish(streamId, {
              type: 'message',
              message: toChatMessage(dbMsg, user.displayName, role as ChatRole),
            });
            return;
          }

          // Memberliste neu anfordern (Panel geöffnet bzw. Auffrischen)
          if (type === 'members') {
            await sendMembers();
            return;
          }

          // Reaktion auf eine Nachricht (setzen/wechseln/zurücknehmen)
          if (type === 'react') {
            if (!user) return sendError('Melde dich an, um zu reagieren.');
            const parsed = chatReactionSchema.safeParse({
              messageId: msg.messageId,
              emoji: msg.emoji ?? null,
            });
            if (!parsed.success) return;
            const target = await findChatMessage(parsed.data.messageId);
            if (!target || target.streamId !== streamId || target.deletedAt !== null) return;
            const reactions = await setMessageReaction(
              parsed.data.messageId,
              user.id,
              parsed.data.emoji,
            );
            // Den neuen Zählstand an ALLE schicken (statt jeden hochrechnen zu
            // lassen) — sonst laufen gleichzeitige Klicks auseinander.
            hub.publish(streamId, {
              type: 'reactions',
              messageId: parsed.data.messageId,
              reactions,
            });
            return;
          }

          // Flüstern: geht NUR an Absender und Empfänger, nie an den Hub.
          if (type === 'whisper') {
            if (!user) return sendError('Melde dich an, um zu flüstern.');
            const parsed = chatWhisperSchema.safeParse({
              toUserId: msg.toUserId,
              text: msg.text,
            });
            if (!parsed.success) return sendError('Nachricht ist leer oder zu lang (max. 500).');
            if (parsed.data.toUserId === user.id) return;

            // Eine kanalweite Chat-Sperre gilt auch fürs Flüstern — sonst wäre
            // sie über die Memberliste trivial zu umgehen.
            const restriction = await getActiveRestriction(channel.id, user.id);
            if (restriction) {
              return sendError(
                restriction.type === 'ban'
                  ? 'Du bist in diesem Chat gebannt.'
                  : 'Timeout aktiv — du kannst gerade nicht schreiben.',
              );
            }
            // Eigener Drossel-Kanal: Flüstern darf das öffentliche Rate-Limit
            // weder verbrauchen noch umgehen. Slow-Mode gilt hier nicht — er
            // regelt die Geschwindigkeit des SICHTBAREN Chats.
            const throttle = checkSendAllowed(
              `whisper:${streamId}`,
              user.id,
              parsed.data.text,
              0,
              true,
            );
            if (!throttle.ok) return sendError(throttle.error ?? 'Bitte kurz warten.');

            const target = await findUserById(parsed.data.toUserId);
            if (!target || target.bannedAt !== null) return sendError('Nutzer nicht erreichbar.');
            const whisper = await persistWhisper(streamId, user, target, parsed.data.text);
            const event = { type: 'whisper', message: whisper };
            hub.sendToUser(target.id, event);
            // Eigene Kopie über denselben Weg statt nur an DIESE Verbindung:
            // so sieht der Absender seine Nachricht auch in seinen anderen Tabs.
            hub.sendToUser(user.id, event);
            return;
          }

          if (type === 'delete') {
            const modRole = await requireMod();
            if (!modRole) return;
            const id = typeof msg.id === 'string' ? msg.id : null;
            if (id) {
              const result = await actionDelete(channel, streamId, modRole, id, user!.id);
              if (!result.ok) sendError(result.error ?? 'Aktion fehlgeschlagen.');
            }
            return;
          }
          if (type === 'timeout' || type === 'ban') {
            const modRole = await requireMod();
            if (!modRole) return;
            const targetId = typeof msg.userId === 'string' ? msg.userId : null;
            if (!targetId) return;
            const duration =
              type === 'timeout' && typeof msg.duration === 'number' ? msg.duration : null;
            if (type === 'timeout' && !chatTimeoutDurations.includes(duration as never)) {
              return sendError('Ungültige Timeout-Dauer.');
            }
            const result = await actionRestrict(
              channel,
              streamId,
              user!,
              modRole,
              targetId,
              type,
              duration,
              typeof msg.reason === 'string' ? msg.reason : null,
            );
            if (!result.ok) sendError(result.error ?? 'Aktion fehlgeschlagen.');
            return;
          }
          if (type === 'unban') {
            if (!(await requireMod())) return;
            const targetId = typeof msg.userId === 'string' ? msg.userId : null;
            if (targetId) await actionUnban(channel, streamId, user!, targetId);
            return;
          }
          if (type === 'clear') {
            if (!(await requireMod())) return;
            await actionClear(streamId, user!.id);
            return;
          }
          if (type === 'slowmode') {
            if (!(await requireMod())) return;
            const seconds = typeof msg.seconds === 'number' ? msg.seconds : 0;
            const value = await actionSlowMode(channel, streamId, seconds);
            slowModeCache = { value, at: Date.now() };
            return;
          }
          if (type === 'pin') {
            if (!(await requireMod())) return;
            const id = typeof msg.id === 'string' ? msg.id : null;
            if (id) await actionPin(channel, streamId, id);
            return;
          }
          if (type === 'unpin') {
            if (!(await requireMod())) return;
            actionUnpin(streamId);
            return;
          }
        } catch (err) {
          req.log.warn({ err }, 'Chat-Aktion fehlgeschlagen');
          sendError('Aktion fehlgeschlagen.');
        }
      };
      for (const raw of early.splice(0)) void handleMessage(raw);
    },
  );

  // ── REST-Moderation (Alternative/Ergänzung zum WebSocket) ────────────

  // Kontext + Berechtigung für stream-basierte Mod-Aktionen laden.
  async function loadModContext(
    req: FastifyRequest,
    streamId: string,
  ): Promise<{ channel: DbChannel; actor: DbUser; actorRole: ChatRole }> {
    const ctx = await getStreamContext(streamId);
    if (!ctx) throw new ApiError(404, 'NOT_FOUND', 'Stream nicht gefunden.');
    const actor = req.user!;
    const actorRole = await resolveChatRole(ctx.channel, actor);
    if (!canModerateRole(actorRole)) throw new ApiError(403, 'FORBIDDEN', 'Keine Berechtigung.');
    return { channel: ctx.channel, actor, actorRole };
  }

  app.post('/chat/:streamId/mod/delete', { preHandler: app.requireAuth }, async (req, reply) => {
    const { streamId } = req.params as { streamId: string };
    const { messageId } = z.object({ messageId: z.string().min(1) }).parse(req.body);
    const { channel, actor, actorRole } = await loadModContext(req, streamId);
    const result = await actionDelete(channel, streamId, actorRole, messageId, actor.id);
    if (!result.ok) throw new ApiError(400, 'MOD_FAILED', result.error ?? 'Aktion fehlgeschlagen.');
    return reply.send({ ok: true });
  });

  app.post('/chat/:streamId/mod/timeout', { preHandler: app.requireAuth }, async (req, reply) => {
    const { streamId } = req.params as { streamId: string };
    const { userId, duration } = z
      .object({ userId: z.string().min(1), duration: z.number().int() })
      .parse(req.body);
    const { channel, actor, actorRole } = await loadModContext(req, streamId);
    const result = await actionRestrict(
      channel,
      streamId,
      actor,
      actorRole,
      userId,
      'timeout',
      duration,
      null,
    );
    if (!result.ok) throw new ApiError(400, 'MOD_FAILED', result.error ?? 'Aktion fehlgeschlagen.');
    return reply.send({ ok: true });
  });

  app.post('/chat/:streamId/mod/ban', { preHandler: app.requireAuth }, async (req, reply) => {
    const { streamId } = req.params as { streamId: string };
    const { userId, reason } = z
      .object({ userId: z.string().min(1), reason: z.string().max(200).optional() })
      .parse(req.body);
    const { channel, actor, actorRole } = await loadModContext(req, streamId);
    const result = await actionRestrict(
      channel,
      streamId,
      actor,
      actorRole,
      userId,
      'ban',
      null,
      reason ?? null,
    );
    if (!result.ok) throw new ApiError(400, 'MOD_FAILED', result.error ?? 'Aktion fehlgeschlagen.');
    return reply.send({ ok: true });
  });

  app.post('/chat/:streamId/mod/unban', { preHandler: app.requireAuth }, async (req, reply) => {
    const { streamId } = req.params as { streamId: string };
    const { userId } = z.object({ userId: z.string().min(1) }).parse(req.body);
    const { channel, actor } = await loadModContext(req, streamId);
    await actionUnban(channel, streamId, actor, userId);
    return reply.send({ ok: true });
  });

  app.post('/chat/:streamId/mod/clear', { preHandler: app.requireAuth }, async (req, reply) => {
    const { streamId } = req.params as { streamId: string };
    const { actor } = await loadModContext(req, streamId);
    await actionClear(streamId, actor.id);
    return reply.send({ ok: true });
  });

  app.post('/chat/:streamId/mod/slowmode', { preHandler: app.requireAuth }, async (req, reply) => {
    const { streamId } = req.params as { streamId: string };
    const { seconds } = z.object({ seconds: z.number().int().min(0).max(120) }).parse(req.body);
    const { channel } = await loadModContext(req, streamId);
    const value = await actionSlowMode(channel, streamId, seconds);
    return reply.send({ slowMode: value });
  });

  // Aktive Sperren eines Streams (Mod-Panel)
  app.get('/chat/:streamId/restrictions', { preHandler: app.requireAuth }, async (req, reply) => {
    const { streamId } = req.params as { streamId: string };
    const { channel } = await loadModContext(req, streamId);
    return reply.send(await listRestrictions(channel.id));
  });

  // ── Moderatoren-Verwaltung (Studio, Kanal-Inhaber/Admin) ─────────────

  app.get(
    '/chat/channel/:channelId/moderators',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      await assertChannelEditor(await findChannelById(channelId), req.user!);
      return reply.send(await listModerators(channelId));
    },
  );

  app.post(
    '/chat/channel/:channelId/moderators',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId } = req.params as { channelId: string };
      const { handle } = z.object({ handle: z.string().trim().min(1).max(64) }).parse(req.body);
      const channel = await assertChannelEditor(await findChannelById(channelId), req.user!);
      const targetChannel = await findChannelByHandle(handle);
      if (!targetChannel) throw new ApiError(404, 'NOT_FOUND', 'Kein Nutzer mit diesem Handle.');
      await addModerator(channel, targetChannel.userId);
      await announceRole(channel.id, targetChannel.userId);
      return reply.send({ ok: true });
    },
  );

  app.delete(
    '/chat/channel/:channelId/moderators/:userId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { channelId, userId } = req.params as { channelId: string; userId: string };
      await assertChannelEditor(await findChannelById(channelId), req.user!);
      await removeModerator(channelId, userId);
      await announceRole(channelId, userId);
      return reply.send({ ok: true });
    },
  );
};

export default chatRoutes;
