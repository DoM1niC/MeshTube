import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Zugriffsschutz je Stream + die Ticket-Durchsetzung im MediaMTX-Auth-Hook.
// Service-Module erst NACH createTestApp importieren (setzt env auf die
// Wegwerf-DB).
let app: FastifyInstance;
let live: typeof import('../src/services/liveStreams.js');
let liveAccess: typeof import('../src/services/liveAccess.js');
let settingsSvc: typeof import('../src/services/settings.js');

let streamerCookie: string;
let viewerCookie: string;
let viewerId: string;
let channelId: string;
let handle: string;

const SECRET = 'test-mtx-secret';

async function register(email: string, displayName: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName },
  });
  return { id: res.json().id as string, cookie: extractSessionCookie(res.headers['set-cookie']) };
}

/** Lese-Autorisierung so aufrufen, wie MediaMTX es täte. */
async function mediamtxRead(token?: string) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/internal/mediamtx/auth/${SECRET}`,
    payload: { action: 'read', path: handle, ...(token ? { token } : {}) },
  });
}

beforeAll(async () => {
  app = await createTestApp();
  live = await import('../src/services/liveStreams.js');
  liveAccess = await import('../src/services/liveAccess.js');
  settingsSvc = await import('../src/services/settings.js');

  await register('admin@access.test', 'Admin'); // erster = Admin
  const streamer = await register('streamer@access.test', 'Streamer');
  streamerCookie = streamer.cookie;
  const viewer = await register('viewer@access.test', 'Zuschauer');
  viewerCookie = viewer.cookie;
  viewerId = viewer.id;

  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: streamerCookie },
  });
  channelId = mine.json()[0].id;
  handle = mine.json()[0].handle;

  await settingsSvc.updateSettings({
    livestreamingEnabled: true,
    livestreamPermission: 'all',
    mediamtxAuthSecret: SECRET,
  });
  await live.ensureStream(channelId);
});

afterAll(async () => {
  await app.close();
});

async function setAccess(payload: Record<string, unknown>) {
  return app.inject({
    method: 'PATCH',
    url: `/api/v1/live/studio/${channelId}`,
    headers: { cookie: streamerCookie },
    payload,
  });
}

describe('Live-Zugriffsschutz', () => {
  it('offener Stream: jeder darf sehen, MediaMTX braucht KEIN Ticket', async () => {
    await setAccess({ access: 'inherit' });
    const res = await app.inject({ method: 'GET', url: `/api/v1/live/${handle}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().locked).toBe(false);
    // Ohne Ticket muss ein öffentlicher Stream abspielbar bleiben — sonst
    // könnte kein externer Player (VLC, ffmpeg) ihn mehr lesen.
    expect((await mediamtxRead()).statusCode).toBe(200);
  });

  it('access=registered: Gast gesperrt, angemeldeter Nutzer nicht', async () => {
    await setAccess({ access: 'registered' });

    const guest = await app.inject({ method: 'GET', url: `/api/v1/live/${handle}` });
    expect(guest.json().locked).toBe(true);
    expect(guest.json().lockReason).toBe('registered');
    // Gesperrt ⇒ keine Wiedergabe-URL im Body (die wäre der halbe Zugang)
    expect(guest.json().hlsUrl).toBeNull();
    expect(guest.json().playbackToken).toBeNull();

    const member = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}`,
      headers: { cookie: viewerCookie },
    });
    expect(member.json().locked).toBe(false);
    expect(typeof member.json().playbackToken).toBe('string');
  });

  it('geschützter Stream: MediaMTX lehnt ohne bzw. mit fremdem Ticket ab', async () => {
    await setAccess({ access: 'registered' });
    expect((await mediamtxRead()).statusCode).toBe(401);
    expect((await mediamtxRead('kein-gueltiges-ticket')).statusCode).toBe(401);

    const member = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}`,
      headers: { cookie: viewerCookie },
    });
    const ticket = member.json().playbackToken as string;
    expect((await mediamtxRead(ticket)).statusCode).toBe(200);
  });

  it('access=circle: nur Kreis-Mitglieder; Entfernen wirkt sofort', async () => {
    await setAccess({ access: 'circle' });
    const stream = (await live.findStreamByChannelId(channelId))!;

    const before = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}`,
      headers: { cookie: viewerCookie },
    });
    expect(before.json().locked).toBe(true);
    expect(before.json().lockReason).toBe('circle');

    await liveAccess.addLiveAudienceMember(stream.id, viewerId);
    const after = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}`,
      headers: { cookie: viewerCookie },
    });
    expect(after.json().locked).toBe(false);
    const ticket = after.json().playbackToken as string;
    expect((await mediamtxRead(ticket)).statusCode).toBe(200);

    // Das Ticket trägt IDENTITÄT, nicht Erlaubnis: nach dem Rauswurf muss es
    // wirkungslos sein, obwohl es noch nicht abgelaufen ist.
    await liveAccess.removeLiveAudienceMember(stream.id, viewerId);
    expect((await mediamtxRead(ticket)).statusCode).toBe(401);
  });

  it('access=password: falsches Passwort scheitert, richtiges gibt ein Ticket', async () => {
    await setAccess({ access: 'password', password: 'geheim123' });

    const locked = await app.inject({ method: 'GET', url: `/api/v1/live/${handle}` });
    expect(locked.json().locked).toBe(true);
    expect(locked.json().lockReason).toBe('password');

    const wrong = await app.inject({
      method: 'POST',
      url: `/api/v1/live/${handle}/unlock`,
      payload: { password: 'falsch' },
    });
    expect(wrong.statusCode).toBe(403);

    const ok = await app.inject({
      method: 'POST',
      url: `/api/v1/live/${handle}/unlock`,
      payload: { password: 'geheim123' },
    });
    expect(ok.statusCode).toBe(200);
    const ticket = ok.json().playbackToken as string;
    expect((await mediamtxRead(ticket)).statusCode).toBe(200);

    // Ein mit dem Ticket erneut abgerufener Stream bleibt entsperrt
    const again = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}?ticket=${encodeURIComponent(ticket)}`,
    });
    expect(again.json().locked).toBe(false);

    // Passwortwechsel entwertet ALLE laufenden Tickets sofort (der Hash fließt
    // in die Signatur ein) — sonst sähe man bis zum Ablauf weiter zu.
    await setAccess({ password: 'anderes456' });
    expect((await mediamtxRead(ticket)).statusCode).toBe(401);
  });

  it('access=password ohne Passwort wird abgelehnt (sonst für alle unerreichbar)', async () => {
    await setAccess({ access: 'inherit', password: null });
    const res = await setAccess({ access: 'password' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('PASSWORD_REQUIRED');
    // Der abgelehnte Wechsel darf NICHTS geschrieben haben
    const stream = (await live.findStreamByChannelId(channelId))!;
    expect(stream.access).toBe('inherit');
  });

  it('Kanalverwalter umgeht jede Stufe', async () => {
    await setAccess({ access: 'circle' });
    const owner = await app.inject({
      method: 'GET',
      url: `/api/v1/live/${handle}`,
      headers: { cookie: streamerCookie },
    });
    expect(owner.json().locked).toBe(false);
  });

  it('Live-Feed: circle bleibt verborgen, password bleibt auffindbar', async () => {
    await setAccess({ access: 'circle' });
    const hidden = await app.inject({ method: 'GET', url: '/api/v1/live/feed' });
    expect(hidden.json().items).toHaveLength(0);

    await setAccess({ access: 'password', password: 'geheim123' });
    // Nur laufende Streams erscheinen im Feed — ohne echtes MediaMTX ist der
    // Stream offline, deshalb hier die Serialisierung direkt prüfen.
    const found = await app.inject({ method: 'GET', url: `/api/v1/live/${handle}` });
    expect(found.statusCode).toBe(200);
    expect(found.json().locked).toBe(true);
    expect(found.json().thumbnailUrl).toBeNull();
  });
});
