import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string;
let otherCookie: string;

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'owner@test.de', password: 'passwort123', displayName: 'Kanal Ägyptör' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const other = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'other@test.de', password: 'passwort123', displayName: 'Anderer' },
  });
  otherCookie = extractSessionCookie(other.headers['set-cookie']);
});

afterAll(async () => {
  await app.close();
});

describe('Kanäle', () => {
  it('legt bei der Registrierung automatisch einen Default-Kanal an (Handle sluggifiziert)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const list = res.json();
    expect(list).toHaveLength(1);
    expect(list[0].isDefault).toBe(true);
    expect(list[0].handle).toBe('kanal-aegyptoer');
  });

  it('erlaubt weitere Kanäle bis zum Limit (Default 5)', async () => {
    for (let i = 2; i <= 5; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/channels',
        headers: { cookie: ownerCookie },
        payload: { name: `Zweitkanal ${i}` },
      });
      expect(res.statusCode).toBe(201);
    }
    const sixth = await app.inject({
      method: 'POST',
      url: '/api/v1/channels',
      headers: { cookie: ownerCookie },
      payload: { name: 'Einer zu viel' },
    });
    expect(sixth.statusCode).toBe(403);
    expect(sixth.json().error.code).toBe('CHANNEL_LIMIT');
  });

  it('lehnt vergebene Handles ab (409)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/channels',
      headers: { cookie: otherCookie },
      payload: { name: 'Klau-Versuch', handle: 'kanal-aegyptoer' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('HANDLE_TAKEN');
  });

  it('ist öffentlich über das Handle abrufbar (auch mit @)', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/channels/@kanal-aegyptoer' });
    expect(res.statusCode).toBe(200);
    expect(res.json().name).toBe('Kanal Ägyptör');
  });

  it('lässt Fremde nicht bearbeiten oder löschen', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    });
    const channelId = mine.json()[0].id;

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: otherCookie },
      payload: { name: 'Gekapert' },
    });
    expect(patch.statusCode).toBe(403);
  });

  it('verweigert das Löschen des Default-Kanals', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    });
    const defaultChannel = mine.json().find((c: { isDefault: boolean }) => c.isDefault);
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/channels/${defaultChannel.id}`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('CANNOT_DELETE_DEFAULT');
  });
});

describe('Abonnenten-Zähler', () => {
  it('liefert subscriberCount und zählt neue Abos mit', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    });
    const channel = mine.json().find((c: { isDefault: boolean }) => c.isDefault);

    const before = await app.inject({ method: 'GET', url: `/api/v1/channels/${channel.handle}` });
    expect(before.statusCode).toBe(200);
    expect(before.json().subscriberCount).toBe(0);

    const sub = await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/channel/${channel.id}`,
      headers: { cookie: otherCookie },
    });
    expect(sub.statusCode).toBe(200);

    const after = await app.inject({ method: 'GET', url: `/api/v1/channels/${channel.handle}` });
    expect(after.json().subscriberCount).toBe(1);
  });
});

describe('Kanal-RSS-Feed', () => {
  it('liefert gültiges RSS mit den öffentlichen Videos des Kanals', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    });
    const handle = mine.json()[0].handle as string;
    const channelId = mine.json()[0].id as string;

    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: ownerCookie },
      payload: { channelId, filename: 'rss.mp4', title: 'RSS <Test> & Video' },
    });
    const videoId = draft.json().id as string;
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db
      .update(videos)
      .set({ status: 'ready', visibility: 'public', publishedAt: Date.now() })
      .where(eq(videos.id, videoId));

    const res = await app.inject({ method: 'GET', url: `/api/v1/channels/${handle}/rss` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/rss+xml');
    expect(res.body).toContain('<rss version="2.0"');
    expect(res.body).toContain('RSS &lt;Test&gt; &amp; Video'); // escaped
    expect(res.body).toContain(`/watch/${videoId}`);
  });

  it('404 für unbekannte Handles', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/channels/gibtsnicht/rss' });
    expect(res.statusCode).toBe(404);
  });
});

// Wer folgt meinen Kanälen? Lokale Abos und föderierte Follower in EINER Liste
// (Studio → Abonnenten). Nach außen gibt die AP-Follower-Collection weiterhin
// nichts preis — die Liste ist nur für Kanalverwalter.
describe('Abonnenten-Liste (Studio)', () => {
  let channelId: string;
  let channelName: string;

  beforeAll(async () => {
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    });
    channelId = mine.json()[0].id;
    channelName = mine.json()[0].name;

    // Lokaler Abonnent
    await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: otherCookie },
    });

    // Föderierter Follower (kommt sonst über die Inbox)
    const { db } = await import('../src/db/index.js');
    const { channelFollowers, remoteActors } = await import('../src/db/schema.js');
    const { uuidv7 } = await import('uuidv7');
    const actorId = uuidv7();
    await db.insert(remoteActors).values({
      id: actorId,
      uri: 'https://tube.example.org/ap/accounts/fedi',
      type: 'Person',
      handle: 'fedi@tube.example.org',
      domain: 'tube.example.org',
      name: 'Fedi Nutzer',
      inboxUrl: 'https://tube.example.org/ap/inbox',
      avatarUrl: 'https://tube.example.org/avatar.webp',
      createdAt: Date.now(),
    });
    await db
      .insert(channelFollowers)
      .values({ channelId, remoteActorId: actorId, createdAt: Date.now() });
  });

  it('listet lokale und föderierte Abonnenten mit Kanal-Bezug', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/subscribers',
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // Andere Tests in dieser Datei legen weitere Abos an — nicht auf die
    // Gesamtzahl festnageln, sondern auf die beiden erwarteten Einträge.
    expect(body.total).toBeGreaterThanOrEqual(2);

    const local = body.items.find(
      (s: { kind: string; name: string }) => s.kind === 'local' && s.name === 'Anderer',
    );
    expect(local).toBeDefined();
    expect(local.domain).toBeNull();
    expect(local.channel.name).toBe(channelName);

    const remote = body.items.find((s: { kind: string }) => s.kind === 'remote');
    expect(remote).toBeDefined();
    expect(remote.name).toBe('Fedi Nutzer');
    expect(remote.handle).toBe('fedi@tube.example.org');
    expect(remote.domain).toBe('tube.example.org');
    // Profil-Link zeigt auf die fremde Instanz
    expect(remote.profileUrl).toBe('https://tube.example.org/ap/accounts/fedi');
  });

  it('filtert nach Name/Handle', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/subscribers?q=fedi',
      headers: { cookie: ownerCookie },
    });
    expect(res.json().total).toBe(1);
    expect(res.json().items[0].kind).toBe('remote');
  });

  it('zeigt fremden Konten nichts (nur eigene Kanäle)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/subscribers',
      headers: { cookie: otherCookie },
    });
    expect(res.statusCode).toBe(200);
    // Der andere Nutzer verwaltet nur seinen eigenen Kanal — dort folgt niemand
    expect(res.json().items).toHaveLength(0);
  });

  it('verlangt eine Anmeldung', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/channels/subscribers' });
    expect(res.statusCode).toBe(401);
  });
});
