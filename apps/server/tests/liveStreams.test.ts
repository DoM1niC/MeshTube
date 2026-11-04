import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Service-Level-Test der Live-Kernlogik (Berechtigung + Publish-Key-Prüfung +
// Live/Offline-Übergänge) — ohne echtes MediaMTX. Service-Module werden erst
// NACH createTestApp importiert (das setzt env auf die Wegwerf-DB).
let app: FastifyInstance;
let live: typeof import('../src/services/liveStreams.js');
let settingsSvc: typeof import('../src/services/settings.js');
let channelsSvc: typeof import('../src/services/channels.js');
let usersSvc: typeof import('../src/services/users.js');

let adminId: string;
let userId: string;
let userChannelId: string;
let userHandle: string;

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
  live = await import('../src/services/liveStreams.js');
  settingsSvc = await import('../src/services/settings.js');
  channelsSvc = await import('../src/services/channels.js');
  usersSvc = await import('../src/services/users.js');

  const admin = await register('admin@test.de', 'Admin'); // erster = Admin
  adminId = admin.id;
  const user = await register('streamer@test.de', 'Streamer');
  userId = user.id;
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: user.cookie },
  });
  userChannelId = mine.json()[0].id;
  userHandle = mine.json()[0].handle;

  await settingsSvc.updateSettings({ livestreamingEnabled: true, livestreamPermission: 'all' });
});

afterAll(async () => {
  await app.close();
});

describe('Livestreaming — Berechtigung', () => {
  it('canUserLivestream: permission=all für alle, gesperrt nie', async () => {
    const settings = await settingsSvc.getSettings();
    const admin = (await usersSvc.findUserById(adminId))!;
    const user = (await usersSvc.findUserById(userId))!;
    expect(live.canUserLivestream(admin, settings)).toBe(true);
    expect(live.canUserLivestream(user, settings)).toBe(true);
    expect(live.canUserLivestream({ ...user, bannedAt: Date.now() }, settings)).toBe(false);
  });

  it('canUserLivestream: permission=selected → nur mit Freigabe (Admin trotzdem)', async () => {
    const selected = await settingsSvc.updateSettings({ livestreamPermission: 'selected' });
    const user = (await usersSvc.findUserById(userId))!;
    const admin = (await usersSvc.findUserById(adminId))!;
    expect(live.canUserLivestream({ ...user, canLivestream: false }, selected)).toBe(false);
    expect(live.canUserLivestream({ ...user, canLivestream: true }, selected)).toBe(true);
    expect(live.canUserLivestream(admin, selected)).toBe(true);
    await settingsSvc.updateSettings({ livestreamPermission: 'all' });
  });
});

describe('Livestreaming — Publish-Auth', () => {
  it('authorizePublish akzeptiert nur den korrekten Stream-Key', async () => {
    const user = (await usersSvc.findUserById(userId))!;
    const key = await live.rotateStreamKey(user, userChannelId);
    expect(key).toMatch(/^mts_/);
    const ok = await live.authorizePublish(userHandle, { password: key });
    expect(ok.allowed).toBe(true);
    expect(ok.channel?.id).toBe(userChannelId);
    const bad = await live.authorizePublish(userHandle, { password: 'falscher-key' });
    expect(bad.allowed).toBe(false);
  });

  it('verweigert Publish + Read, wenn Livestreaming deaktiviert ist', async () => {
    await settingsSvc.updateSettings({ livestreamingEnabled: false });
    const user = (await usersSvc.findUserById(userId))!;
    const key = await live.rotateStreamKey(user, userChannelId);
    expect((await live.authorizePublish(userHandle, { password: key })).allowed).toBe(false);
    expect((await live.authorizeRead(userHandle)).allowed).toBe(false);
    await settingsSvc.updateSettings({ livestreamingEnabled: true });
    expect((await live.authorizeRead(userHandle)).allowed).toBe(true);
  });
});

describe('Livestreaming — Live/Offline', () => {
  it('setStreamLive schaltet live; offline erst nach der Gnadenfrist', async () => {
    const channel = (await channelsSvc.findChannelById(userChannelId))!;
    await live.setStreamLive(channel, true);
    expect((await live.findStreamByChannelId(userChannelId))!.status).toBe('live');
    await live.setStreamLive(channel, false);
    const waiting = (await live.findStreamByChannelId(userChannelId))!;
    expect(waiting.status).toBe('live');
    expect(waiting.offlineSince).not.toBeNull();
    // MediaMTX ist im Test nicht erreichbar → nach Ablauf der Frist endet er
    await live.finishStreamIfGone(
      userChannelId,
      undefined,
      waiting.offlineSince! + live.LIVE_RECONNECT_GRACE_MS,
    );
    const ended = (await live.findStreamByChannelId(userChannelId))!;
    expect(ended.status).toBe('offline');
    expect(ended.endedAt).toBe(waiting.offlineSince);
  });
});
