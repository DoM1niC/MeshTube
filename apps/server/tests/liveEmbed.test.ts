import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Livestreams auf fremden Seiten einbetten: `embeddable` im Stream-Objekt
// (steuert /embed/live/@handle) und der oEmbed-Zweig für /live/@handle.
// Service-Module erst NACH createTestApp importieren (setzt env auf die
// Wegwerf-DB).
let app: FastifyInstance;
let live: typeof import('../src/services/liveStreams.js');
let settingsSvc: typeof import('../src/services/settings.js');
let channelsSvc: typeof import('../src/services/channels.js');

let streamerCookie: string;
let channelId: string;
let handle: string;

beforeAll(async () => {
  app = await createTestApp();
  live = await import('../src/services/liveStreams.js');
  settingsSvc = await import('../src/services/settings.js');
  channelsSvc = await import('../src/services/channels.js');

  const register = async (email: string, displayName: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email, password: 'passwort123', displayName },
    });
    return extractSessionCookie(res.headers['set-cookie']);
  };
  await register('admin@embed.test', 'Admin'); // erster = Admin
  streamerCookie = await register('streamer@embed.test', 'Einbett Streamer');

  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: streamerCookie },
  });
  channelId = mine.json()[0].id;
  handle = mine.json()[0].handle;

  await settingsSvc.updateSettings({ livestreamingEnabled: true, livestreamPermission: 'all' });
  await live.ensureStream(channelId);
});

afterAll(async () => {
  await app.close();
});

function oembed(path: string) {
  return app.inject({
    method: 'GET',
    url: `/api/v1/oembed?url=${encodeURIComponent(`http://localhost:5173${path}`)}`,
  });
}

async function setAccess(payload: Record<string, unknown>) {
  const res = await app.inject({
    method: 'PATCH',
    url: `/api/v1/live/studio/${channelId}`,
    headers: { cookie: streamerCookie },
    payload,
  });
  expect(res.statusCode).toBe(200);
}

async function setAudience(audience: string) {
  const res = await app.inject({
    method: 'PATCH',
    url: `/api/v1/channels/${channelId}`,
    headers: { cookie: streamerCookie },
    payload: { audience },
  });
  expect(res.statusCode).toBe(200);
}

describe('Livestream einbetten', () => {
  it('offener Stream: embeddable + oEmbed-Karte mit iframe auf /embed/live/@handle', async () => {
    await setAccess({ access: 'inherit' });
    const stream = await app.inject({ method: 'GET', url: `/api/v1/live/${handle}` });
    expect(stream.json().embeddable).toBe(true);

    const res = await oembed(`/live/@${handle}`);
    expect(res.statusCode).toBe(200);
    const card = res.json();
    expect(card.type).toBe('video');
    expect(card.html).toContain(`http://localhost:5173/embed/live/@${handle}`);
    expect(card.html).toContain('allowfullscreen');
    expect(card.author_url).toBe(`http://localhost:5173/channel/@${handle}`);
    expect(card.width / card.height).toBeCloseTo(16 / 9, 1);
    // Status wechselt ständig — nicht zehn Minuten lang veraltet cachen
    expect(res.headers['cache-control']).toContain('max-age=60');
  });

  it('Handle ohne @ funktioniert ebenso, maxheight wird eingehalten', async () => {
    const res = await oembed(`/live/${handle}`);
    expect(res.statusCode).toBe(200);
    const sized = await app.inject({
      method: 'GET',
      url: `/api/v1/oembed?maxheight=180&url=${encodeURIComponent(
        `http://localhost:5173/live/@${handle}`,
      )}`,
    });
    expect(sized.json().height).toBeLessThanOrEqual(180);
  });

  it('live: Vorschaubild ist das Stream-Standbild', async () => {
    const channel = (await channelsSvc.findChannelById(channelId))!;
    await live.setStreamLive(channel, true);
    const card = (await oembed(`/live/@${handle}`)).json();
    expect(card.thumbnail_url).toContain('/media/');
    await live.setStreamLive(channel, false);
  });

  it.each([
    [{ access: 'password', password: 'geheim123' }],
    [{ access: 'registered' }],
    [{ access: 'circle' }],
  ])('geschützter Stream %j: nicht einbettbar, oEmbed 404', async (payload) => {
    await setAccess(payload);
    // Auch der Inhaber selbst bekommt kein Embed — sonst landete ein
    // geschützter Stream sichtbar auf fremden Seiten.
    const owner = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}`,
      headers: { cookie: streamerCookie },
    });
    expect(owner.json().embeddable).toBe(false);
    expect((await oembed(`/live/@${handle}`)).statusCode).toBe(404);
    await setAccess({ access: 'inherit' });
  });

  it('nicht-öffentlicher Kanal: nicht einbettbar, auch wenn der Stream offen ist', async () => {
    await setAudience('registered');
    const owner = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}`,
      headers: { cookie: streamerCookie },
    });
    expect(owner.json().embeddable).toBe(false);
    expect((await oembed(`/live/@${handle}`)).statusCode).toBe(404);
    await setAudience('public');
    expect((await oembed(`/live/@${handle}`)).statusCode).toBe(200);
  });

  it('gesperrter Kanal: auch für den Inhaber nicht einbettbar, oEmbed 404', async () => {
    const { db } = await import('../src/db/index.js');
    const { channels } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(channels).set({ bannedAt: Date.now() }).where(eq(channels.id, channelId));
    // Inhaber sieht die Seite trotz Sperre — der Teilen-Dialog darf ihm aber
    // keinen Code anbieten, den oEmbed und das Embed ablehnen.
    const owner = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}`,
      headers: { cookie: streamerCookie },
    });
    expect(owner.statusCode).toBe(200);
    expect(owner.json().embeddable).toBe(false);
    expect((await oembed(`/live/@${handle}`)).statusCode).toBe(404);
    await db.update(channels).set({ bannedAt: null }).where(eq(channels.id, channelId));
    expect((await oembed(`/live/@${handle}`)).statusCode).toBe(200);
  });

  it('Livestreaming aus bzw. unbekannter Kanal: 404', async () => {
    expect((await oembed('/live/@gibtesnicht')).statusCode).toBe(404);
    await settingsSvc.updateSettings({ livestreamingEnabled: false });
    expect((await oembed(`/live/@${handle}`)).statusCode).toBe(404);
    await settingsSvc.updateSettings({ livestreamingEnabled: true });
  });

  it('Unterseiten wie der ausgelagerte Chat sind kein Embed-Ziel', async () => {
    expect((await oembed(`/live/@${handle}/chat`)).statusCode).toBe(404);
  });
});
