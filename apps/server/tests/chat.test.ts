import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Service-Level-Test der Livechat-Moderation (Rollen, Moderatoren, Timeout/Ban,
// Slow-Mode) — ohne WebSocket/Valkey. Service-Module erst NACH createTestApp.
let app: FastifyInstance;
let chat: typeof import('../src/services/chat.js');
let channelsSvc: typeof import('../src/services/channels.js');
let usersSvc: typeof import('../src/services/users.js');

let adminId: string;
let streamerId: string;
let modId: string;
let normalId: string;
let channelId: string;

async function register(email: string, displayName: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName },
  });
  return { id: res.json().id, cookie: extractSessionCookie(res.headers['set-cookie']) };
}

beforeAll(async () => {
  app = await createTestApp();
  chat = await import('../src/services/chat.js');
  channelsSvc = await import('../src/services/channels.js');
  usersSvc = await import('../src/services/users.js');

  const admin = await register('admin@test.de', 'Admin'); // erster = Admin
  adminId = admin.id;
  const streamer = await register('streamer@test.de', 'Streamer');
  streamerId = streamer.id;
  modId = (await register('mod@test.de', 'Mod')).id;
  normalId = (await register('normal@test.de', 'Normal')).id;

  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: streamer.cookie },
  });
  channelId = mine.json()[0].id;
});

afterAll(async () => {
  await app.close();
});

describe('Livechat — Rollen', () => {
  it('resolveChatRole unterscheidet streamer/admin/user', async () => {
    const channel = (await channelsSvc.findChannelById(channelId))!;
    const streamer = (await usersSvc.findUserById(streamerId))!;
    const admin = (await usersSvc.findUserById(adminId))!;
    const normal = (await usersSvc.findUserById(normalId))!;
    expect(await chat.resolveChatRole(channel, streamer)).toBe('streamer');
    expect(await chat.resolveChatRole(channel, admin)).toBe('admin');
    expect(await chat.resolveChatRole(channel, normal)).toBe('user');
    expect(chat.canModerateRole('user')).toBe(false);
    expect(chat.canModerateRole('moderator')).toBe(true);
  });
});

describe('Livechat — Moderatoren', () => {
  it('addModerator macht zum Moderator; Inhaber ist unzulässig', async () => {
    const channel = (await channelsSvc.findChannelById(channelId))!;
    await chat.addModerator(channel, modId);
    expect(await chat.isModerator(channelId, modId)).toBe(true);
    const mod = (await usersSvc.findUserById(modId))!;
    expect(await chat.resolveChatRole(channel, mod)).toBe('moderator');
    expect((await chat.listModerators(channelId)).map((m) => m.userId)).toContain(modId);
    await expect(chat.addModerator(channel, channel.userId)).rejects.toThrow();
  });

  it('removeModerator entfernt die Rolle', async () => {
    await chat.removeModerator(channelId, modId);
    expect(await chat.isModerator(channelId, modId)).toBe(false);
  });
});

describe('Livechat — Sperren (Timeout/Ban)', () => {
  it('setRestriction(ban) sperrt, removeRestriction hebt auf', async () => {
    await chat.setRestriction(channelId, normalId, 'ban', null, streamerId, 'Spam');
    expect((await chat.getActiveRestriction(channelId, normalId))?.type).toBe('ban');
    expect((await chat.listRestrictions(channelId)).some((r) => r.userId === normalId)).toBe(true);
    await chat.removeRestriction(channelId, normalId);
    expect(await chat.getActiveRestriction(channelId, normalId)).toBeNull();
  });

  it('lehnt ungültige Timeout-Dauern ab', async () => {
    await expect(
      chat.setRestriction(channelId, normalId, 'timeout', 7, streamerId, null),
    ).rejects.toThrow();
  });
});

describe('Livechat — Slow-Mode', () => {
  it('setSlowMode klemmt auf 0–120 s', async () => {
    expect(await chat.setSlowMode(channelId, 10)).toBe(10);
    expect(await chat.setSlowMode(channelId, 999)).toBe(120);
    expect(await chat.setSlowMode(channelId, -5)).toBe(0);
  });
});

describe('Chat-Replay (Live-VOD)', () => {
  it('liefert Session-Nachrichten mit Sekunden-Offsets über den Video-Endpoint', async () => {
    const { db } = await import('../src/db/index.js');
    const { chatMessages, liveStreams, videos } = await import('../src/db/schema.js');
    const { uuidv7 } = await import('uuidv7');

    const startedAt = Date.now() - 60 * 60 * 1000; // Session begann vor 1 h
    const streamId = uuidv7();
    await db.insert(liveStreams).values({
      id: streamId,
      channelId,
      streamKeyHash: 'test-hash',
      title: 'Replay-Test-Stream',
      description: '',
      status: 'offline',
      startedAt,
      createdAt: startedAt,
    });
    // Nachrichten bei +5 s, +65 s und eine gelöschte bei +10 s
    for (const [offset, text, deleted] of [
      [5, 'Hallo Stream!', false],
      [10, 'Getilgt', true],
      [65, 'Noch da?', false],
    ] as const) {
      await db.insert(chatMessages).values({
        id: uuidv7(),
        streamId,
        userId: normalId,
        text,
        deletedAt: deleted ? startedAt + 20_000 : null,
        createdAt: startedAt + offset * 1000,
      });
    }
    // VOD: fertiges Video mit Session-Verknüpfung
    const videoId = uuidv7();
    await db.insert(videos).values({
      id: videoId,
      channelId,
      title: 'Stream-Aufnahme',
      status: 'ready',
      visibility: 'public',
      publishedAt: Date.now(),
      durationSeconds: 120,
      liveStreamId: streamId,
      liveStartedAt: startedAt,
      createdAt: Date.now(),
    });

    const res = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}/chat-replay` });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as { text: string; offsetSeconds: number }[];
    expect(items.map((m) => m.text)).toEqual(['Hallo Stream!', 'Noch da?']); // gelöschte fehlt
    expect(items[0]!.offsetSeconds).toBe(5);
    expect(items[1]!.offsetSeconds).toBe(65);
  });

  it('Videos ohne Session-Verknüpfung liefern ein leeres Replay', async () => {
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { uuidv7 } = await import('uuidv7');
    const videoId = uuidv7();
    await db.insert(videos).values({
      id: videoId,
      channelId,
      title: 'Normales Video',
      status: 'ready',
      visibility: 'public',
      publishedAt: Date.now(),
      createdAt: Date.now(),
    });
    const res = await app.inject({ method: 'GET', url: `/api/v1/videos/${videoId}/chat-replay` });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([]);
  });
});

