import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// API-Token: Scopes, Default-Deny und Kanal-Bindung. Das sind die Riegel, an
// denen ein entwendeter Token hängt — sie brauchen einen Test, der bei jeder
// neuen Route mitläuft.
let app: FastifyInstance;

let userCookie: string;
let otherCookie: string;
let channelId: string;
let otherChannelId: string;

async function register(email: string, displayName: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName },
  });
  return { id: res.json().id as string, cookie: extractSessionCookie(res.headers['set-cookie']) };
}

async function firstChannel(cookie: string): Promise<string> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  return res.json()[0].id as string;
}

async function createToken(
  cookie: string,
  payload: Record<string, unknown>,
): Promise<{ secret: string; status: number; body: Record<string, unknown> }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/api-tokens',
    headers: { cookie },
    payload,
  });
  const body = res.json() as Record<string, unknown>;
  return { secret: (body.secret as string) ?? '', status: res.statusCode, body };
}

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

beforeAll(async () => {
  app = await createTestApp();
  await register('admin@tokens.test', 'Admin'); // erster = Admin
  const user = await register('user@tokens.test', 'Nutzer');
  userCookie = user.cookie;
  channelId = await firstChannel(userCookie);
  const other = await register('other@tokens.test', 'Fremd');
  otherCookie = other.cookie;
  otherChannelId = await firstChannel(otherCookie);
});

afterAll(async () => {
  await app.close();
});

describe('API-Token', () => {
  it('gibt den Klartext nur beim Erzeugen zurück, danach nur den Hinweis', async () => {
    const created = await createToken(userCookie, {
      name: 'Test',
      scopes: ['live:read', 'live:write'],
    });
    expect(created.status).toBe(201);
    expect(created.secret.startsWith('mta_')).toBe(true);

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/api-tokens',
      headers: { cookie: userCookie },
    });
    const rows = list.json() as { hint: string; secret?: string }[];
    expect(rows[0]!.secret).toBeUndefined();
    expect(created.secret.startsWith(rows[0]!.hint.replace('…', ''))).toBe(true);
  });

  it('erlaubt genau die freigeschalteten Scopes', async () => {
    const { secret } = await createToken(userCookie, { name: 'NurLesen', scopes: ['live:read'] });

    const read = await app.inject({
      method: 'GET',
      url: `/api/v1/live/studio/${channelId}`,
      headers: bearer(secret),
    });
    expect(read.statusCode).toBe(200);

    const write = await app.inject({
      method: 'PATCH',
      url: `/api/v1/live/studio/${channelId}`,
      headers: bearer(secret),
      payload: { title: 'Neuer Titel' },
    });
    expect(write.statusCode).toBe(403);
    expect(write.json().error.code).toBe('MISSING_SCOPE');
  });

  it('DEFAULT-DENY: Routen ohne apiScopes bleiben für Token gesperrt', async () => {
    // Ein Token mit ALLEN Scopes darf trotzdem nicht an Endpunkte, die nicht
    // ausdrücklich zugestimmt haben — sonst ginge jede künftige Route auf.
    const { secret } = await createToken(userCookie, {
      name: 'Alles',
      scopes: [
        'live:read',
        'live:write',
        'videos:read',
        'videos:write',
        'channels:read',
        'channels:write',
        'upload:write',
      ],
    });

    for (const url of ['/api/v1/auth/me', '/api/v1/api-tokens', '/api/v1/admin/settings']) {
      const res = await app.inject({ method: 'GET', url, headers: bearer(secret) });
      expect(res.statusCode, url).toBe(403);
      expect(res.json().error.code, url).toBe('TOKEN_NOT_ALLOWED');
    }

    // Löschen ist ebenfalls gesperrt (kein apiScopes an der Route)
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/channels/${channelId}`,
      headers: bearer(secret),
    });
    expect(del.statusCode).toBe(403);
    expect(del.json().error.code).toBe('TOKEN_NOT_ALLOWED');
  });

  it('Kanal-Bindung greift auch bei passendem Scope', async () => {
    // Zweiten eigenen Kanal anlegen, Token nur auf den ERSTEN binden
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/channels',
      headers: { cookie: userCookie },
      payload: { name: 'Zweitkanal' },
    });
    const secondId = second.json().id as string;

    const { secret } = await createToken(userCookie, {
      name: 'NurKanal1',
      scopes: ['live:write'],
      channelIds: [channelId],
    });

    const allowed = await app.inject({
      method: 'PATCH',
      url: `/api/v1/live/studio/${channelId}`,
      headers: bearer(secret),
      payload: { title: 'Erlaubt' },
    });
    expect(allowed.statusCode).toBe(200);

    const blocked = await app.inject({
      method: 'PATCH',
      url: `/api/v1/live/studio/${secondId}`,
      headers: bearer(secret),
      payload: { title: 'Gesperrt' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('CHANNEL_NOT_IN_TOKEN');
  });

  it('lässt sich nicht auf fremde Kanäle ausstellen', async () => {
    const res = await createToken(userCookie, {
      name: 'Fremd',
      scopes: ['live:write'],
      channelIds: [otherChannelId],
    });
    expect(res.status).toBe(403);
  });

  it('ein gelöschter Token ist sofort wertlos', async () => {
    const { secret } = await createToken(userCookie, { name: 'Kurz', scopes: ['live:read'] });
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/api-tokens',
      headers: { cookie: userCookie },
    });
    const id = (list.json() as { id: string; name: string }[]).find((tk) => tk.name === 'Kurz')!.id;

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/api-tokens/${id}`,
      headers: { cookie: userCookie },
    });

    // Der Auflösungs-Cache muss beim Löschen verworfen worden sein — sonst
    // liefe der Token noch bis zu 30 s weiter.
    const after = await app.inject({
      method: 'GET',
      url: `/api/v1/live/studio/${channelId}`,
      headers: bearer(secret),
    });
    expect(after.statusCode).toBe(401);
  });

  it('fremde Token sehen die eigenen nicht', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/api-tokens',
      headers: { cookie: otherCookie },
    });
    expect(mine.json()).toHaveLength(0);
  });
});
