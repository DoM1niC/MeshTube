import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import {
  CHAT_MEMBER_LIST_LIMIT,
  chatReactionSchema,
  chatSendSchema,
  chatTimeoutDurations,
  chatWhisperSchema,
  type ChatRole,
} from '@meshtube/shared';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { localeOf, tr, type Msg, type MsgParams } from '../lib/i18n.js';
import {
  assertChannelEditor,
  findChannelByHandle,
  findChannelById,
  type DbChannel,
} from '../services/channels.js';
import {
  addModerator,
  canModerateRole,
  checkSendAllowed,
  clearMessages,
  describeChatMembers,
  findChatMessage,
  getActiveRestriction,
  getPinnedMessage,
  getStreamContext,
  getStreamSlowMode,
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
} from '../services/chat.js';
import { findStreamByChannelId } from '../services/liveStreams.js';
import { validateSession } from '../services/sessions.js';
import { findUserById, type DbUser } from '../services/users.js';

// Wer darf auf wen? Streamer/Admins sind unantastbar; Mods dürfen nur normale Nutzer.
function canActOn(actorRole: ChatRole, targetRole: ChatRole): boolean {
  if (targetRole === 'streamer' || targetRole === 'admin') return false;
  if (targetRole === 'moderator') return actorRole === 'streamer' || actorRole === 'admin';
  return true;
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
      const author = await findUserById(msg.userId);
      const authorRole = author ? await resolveChatRole(channel, author) : 'user';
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
    const target = await findUserById(targetUserId);
    if (!target) return { ok: false, error: 'Nutzer nicht gefunden.' };
    const targetRole = await resolveChatRole(channel, target);
    if (!canActOn(actorRole, targetRole)) {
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
      target: target.displayName,
      actor: actor.displayName,
      minutes: type === 'ban' ? null : minutes,
      text: `${target.displayName} ${label} — von ${actor.displayName}.`,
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
    const target = await findUserById(targetUserId);
    if (target) {
      hub.publish(streamId, {
        type: 'system',
        kind: 'unbanned',
        target: target.displayName,
        actor: actor.displayName,
        text: `${target.displayName} wurde entsperrt — von ${actor.displayName}.`,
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
    const author = await findUserById(msg.userId);
    if (!author) return;
    const authorRole = await resolveChatRole(channel, author);
    const message = toChatMessage(msg, author.displayName, authorRole);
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

      hub.join(streamId, socket, user?.id ?? null);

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
      });
      send({ type: 'pinned', message: getPinnedMessage(streamId) });
      // Bisherige Flüster-Unterhaltungen wiederherstellen — ein Neuladen der
      // Seite soll eine laufende private Unterhaltung nicht verschlucken.
      if (user) send({ type: 'whispers', messages: await loadWhispers(streamId, user.id, 50) });
      // Die Memberliste kommt einmal beim Join und danach auf Anfrage
      // (`members`), nicht als Dauer-Push: bei tausenden Zuschauern wäre ein
      // Broadcast pro Beitritt/Abgang der teuerste Teil des Chats.
      void sendMembers();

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

      socket.on('message', async (raw: Buffer) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = msg.type;

        try {
          if (type === 'send') {
            if (!user) return sendError('Melde dich an, um mitzuchatten.');
            const parsed = chatSendSchema.safeParse({ text: msg.text });
            if (!parsed.success) return sendError('Nachricht ist leer oder zu lang (max. 500).');
            const text = parsed.data.text;

            const restriction = await getActiveRestriction(channel.id, user.id);
            if (restriction) {
              if (restriction.type === 'ban') return sendError('Du bist in diesem Chat gebannt.');
              const remaining = Math.max(
                0,
                Math.ceil(((restriction.expiresAt ?? 0) - Date.now()) / 1000),
              );
              return sendError('Timeout aktiv — noch {remaining} s.', { remaining });
            }

            if (Date.now() - slowModeCache.at > 5000) {
              slowModeCache = { value: await getStreamSlowMode(streamId), at: Date.now() };
            }
            // Rate-Limit + Slow-Mode + Dublettenschutz PRO NUTZER (Mods ausgenommen vom Slow-Mode)
            const throttle = checkSendAllowed(streamId, user.id, text, slowModeCache.value, canMod);
            if (!throttle.ok) return sendError(throttle.error ?? 'Bitte kurz warten.');

            const dbMsg = await persistMessage(streamId, user.id, text);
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
      });

      socket.on('close', () => hub.leave(streamId, socket));
      socket.on('error', () => hub.leave(streamId, socket));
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
