import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Admin-Verwaltung fremder Fediverse-Quellen: auflisten und entfernen — in
// beiden Richtungen (wir folgen fremd / fremd folgt uns) plus Domain-Sperre.

let app: FastifyInstance;
let adminCookie: string;
let userCookie: string;
let channelId: string;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

/** Remote-Actor direkt anlegen (kein echter Netzverkehr im Test). */
async function makeRemoteActor(handle: string, domain: string): Promise<string> {
  const { db } = await import('../src/db/index.js');
  const { remoteActors } = await import('../src/db/schema.js');
  const { uuidv7 } = await import('uuidv7');
  const id = uuidv7();
  await db.insert(remoteActors).values({
    id,
    uri: `https://${domain}/accounts/${handle}`,
    type: 'Group',
    handle: `${handle}@${domain}`,
    domain,
    name: handle,
    inboxUrl: `https://${domain}/inbox`,
    createdAt: Date.now(),
  });
  return id;
}

async function makeRemoteVideo(actorId: string, title: string): Promise<string> {
  const { db } = await import('../src/db/index.js');
  const { remoteVideos } = await import('../src/db/schema.js');
  const { uuidv7 } = await import('uuidv7');
  const id = uuidv7();
  await db.insert(remoteVideos).values({
    id,
    remoteActorId: actorId,
    uri: `https://example.test/videos/${id}`,
    title,
    createdAt: Date.now(),
  });
  return id;
}

async function subscribe(userCookieValue: string, actorId: string): Promise<void> {
  const { db } = await import('../src/db/index.js');
  const { follows, users } = await import('../src/db/schema.js');
  const { uuidv7 } = await import('uuidv7');
  const me = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { cookie: userCookieValue },
  });
  const userId = me.json().id as string;
  void users;
  await db.insert(follows).values({
    id: uuidv7(),
    userId,
    remoteActorId: actorId,
    accepted: true,
    createdAt: Date.now(),
  });
}

async function addFollower(actorId: string, channel: string): Promise<void> {
  const { db } = await import('../src/db/index.js');
  const { channelFollowers } = await import('../src/db/schema.js');
  await db
    .insert(channelFollowers)
    .values({ channelId: channel, remoteActorId: actorId, createdAt: Date.now() });
}

type FederationBody = {
  overview: {
    sources: number;
    domains: number;
    remoteVideos: number;
    followers: number;
    blockedDomains: string[];
  };
  sources: {
    id: string;
    handle: string;
    domain: string;
    videos: number;
    subscribers: number;
    domainBlocked: boolean;
  }[];
  followers: { remoteActorId: string; handle: string; channels: { id: string }[] }[];
};

async function fetchFederation(cookie = adminCookie): Promise<FederationBody> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/admin/federation',
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as FederationBody;
}

beforeAll(async () => {
  app = await createTestApp();
  adminCookie = await register('admin@fed.de', 'Admin');
  userCookie = await register('user@fed.de', 'User');
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: adminCookie },
  });
  channelId = mine.json()[0].id as string;
});

afterAll(async () => {
  await app.close();
});

describe('Fediverse-Quellen auflisten', () => {
  it('listet abonnierte Quellen mit Video- und Abonnentenzahl', async () => {
    const actor = await makeRemoteActor('peertube', 'peertube.heise.de');
    await makeRemoteVideo(actor, 'Remote A');
    await makeRemoteVideo(actor, 'Remote B');
    await subscribe(userCookie, actor);

    const body = await fetchFederation();
    const source = body.sources.find((s) => s.id === actor);
    expect(source).toBeDefined();
    expect(source!.handle).toBe('peertube@peertube.heise.de');
    expect(source!.videos).toBe(2);
    expect(source!.subscribers).toBe(1);
    expect(body.overview.sources).toBeGreaterThanOrEqual(1);
    expect(body.overview.remoteVideos).toBeGreaterThanOrEqual(2);
  });

  it('listet fremde Instanzen, die unseren Kanälen folgen', async () => {
    const actor = await makeRemoteActor('peertube', 'makertube.net');
    await addFollower(actor, channelId);
    const body = await fetchFederation();
    const follower = body.followers.find((f) => f.remoteActorId === actor);
    expect(follower).toBeDefined();
    expect(follower!.handle).toBe('peertube@makertube.net');
    expect(follower!.channels.map((c) => c.id)).toContain(channelId);
    expect(body.overview.followers).toBeGreaterThanOrEqual(1);
  });

  it('nur Admins dürfen die Liste sehen', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/federation',
      headers: { cookie: userCookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('Quelle entfernen', () => {
  it('räumt Videos, Abos und den Actor selbst ab', async () => {
    const actor = await makeRemoteActor('weg', 'entfernen.test');
    const videoId = await makeRemoteVideo(actor, 'Wird gelöscht');
    await subscribe(userCookie, actor);

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/federation/sources/${actor}`,
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);

    const { db } = await import('../src/db/index.js');
    const { follows, remoteActors, remoteVideos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    expect(
      await db.select().from(remoteActors).where(eq(remoteActors.id, actor)).get(),
    ).toBeUndefined();
    expect(
      await db.select().from(remoteVideos).where(eq(remoteVideos.id, videoId)).get(),
    ).toBeUndefined();
    expect(
      await db.select().from(follows).where(eq(follows.remoteActorId, actor)).get(),
    ).toBeUndefined();

    const body = await fetchFederation();
    expect(body.sources.some((s) => s.id === actor)).toBe(false);
  });

  it('unbekannte Quelle → 404', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/federation/sources/gibt-es-nicht',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it('landet im Audit-Log', async () => {
    const actor = await makeRemoteActor('audit', 'audit.test');
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/federation/sources/${actor}`,
      headers: { cookie: adminCookie },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit',
      headers: { cookie: adminCookie },
    });
    const entries = res.json().entries as { action: string; detail: string | null }[];
    const entry = entries.find((e) => e.action === 'federation.source.remove');
    expect(entry).toBeDefined();
    expect(entry!.detail).toBe('audit@audit.test');
  });

  it('nur Admins dürfen entfernen', async () => {
    const actor = await makeRemoteActor('schutz', 'schutz.test');
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/federation/sources/${actor}`,
      headers: { cookie: userCookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('Abonnenten entfernen', () => {
  it('kappt nur die eingehende Verbindung, lässt die Quelle stehen', async () => {
    const actor = await makeRemoteActor('bleibt', 'bleibt.test');
    await makeRemoteVideo(actor, 'Bleibt erhalten');
    await addFollower(actor, channelId);

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/federation/followers/${actor}`,
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);

    const body = await fetchFederation();
    expect(body.followers.some((f) => f.remoteActorId === actor)).toBe(false);
    // Der Actor und seine Videos sind NICHT mitgelöscht worden
    expect(body.sources.some((s) => s.id === actor)).toBe(true);
  });
});

describe('Domain sperren', () => {
  it('sperrt die Domain und entfernt alles von dort', async () => {
    const a = await makeRemoteActor('eins', 'boese.test');
    const b = await makeRemoteActor('zwei', 'sub.boese.test');
    const c = await makeRemoteActor('drei', 'harmlos.test');
    await makeRemoteVideo(a, 'Weg damit');
    await addFollower(b, channelId);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/federation/blocked-domains',
      headers: { cookie: adminCookie },
      payload: { domain: 'boese.test' },
    });
    expect(res.statusCode).toBe(200);
    // Sub-Domain zählt mit
    expect(res.json().removed).toBe(2);

    const body = await fetchFederation();
    expect(body.overview.blockedDomains).toContain('boese.test');
    expect(body.sources.some((s) => s.id === a)).toBe(false);
    expect(body.sources.some((s) => s.id === b)).toBe(false);
    // andere Domains bleiben unberührt
    expect(body.sources.some((s) => s.id === c)).toBe(true);
  });

  it('markiert Quellen einer gesperrten Domain als gesperrt', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/admin/federation/blocked-domains',
      headers: { cookie: adminCookie },
      payload: { domain: 'markiert.test' },
    });
    // Nach der Sperre neu hinzugekommener Actor (z. B. Altbestand aus der DB)
    const actor = await makeRemoteActor('spaet', 'markiert.test');
    const body = await fetchFederation();
    expect(body.sources.find((s) => s.id === actor)?.domainBlocked).toBe(true);
  });

  it('Entsperren nimmt die Domain aus der Liste', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/admin/federation/blocked-domains',
      headers: { cookie: adminCookie },
      payload: { domain: 'temporaer.test' },
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/federation/blocked-domains/temporaer.test',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = await fetchFederation();
    expect(body.overview.blockedDomains).not.toContain('temporaer.test');
  });

  it('URL statt Domain wird normalisiert', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/admin/federation/blocked-domains',
      headers: { cookie: adminCookie },
      payload: { domain: 'https://mit-schema.test/pfad' },
    });
    const body = await fetchFederation();
    expect(body.overview.blockedDomains).toContain('mit-schema.test');
  });
});
