import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string; // Inhaber (nicht Admin)
let editorCookie: string; // Bearbeiter
let outsiderCookie: string; // ohne Zugriff
let editorHandle: string;
let outsiderHandle: string;
let ownerChannelId: string; // Nicht-Standard-Kanal des Inhabers
let ownerDefaultId: string;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

async function myChannels(cookie: string) {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  return res.json() as { id: string; handle: string; isDefault: boolean; isOwner?: boolean }[];
}

async function userIdOfHandle(handle: string): Promise<string> {
  const { db } = await import('../src/db/index.js');
  const { channels } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  return (await db.select().from(channels).where(eq(channels.handle, handle)).get())!.userId;
}

beforeAll(async () => {
  app = await createTestApp();
  await register('admin@share.de', 'Admin'); // erster Nutzer = Admin, verbraucht den Slot
  ownerCookie = await register('owner@share.de', 'Owner');
  editorCookie = await register('editor@share.de', 'Editor');
  outsiderCookie = await register('outsider@share.de', 'Outsider');

  editorHandle = (await myChannels(editorCookie))[0]!.handle;
  outsiderHandle = (await myChannels(outsiderCookie))[0]!.handle;
  ownerDefaultId = (await myChannels(ownerCookie)).find((c) => c.isDefault)!.id;

  // Inhaber legt einen zweiten (Nicht-Standard-)Kanal an
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/channels',
    headers: { cookie: ownerCookie },
    payload: { name: 'Team Kanal', handle: 'teamkanal' },
  });
  ownerChannelId = created.json().id as string;

  // Bearbeiter hinzufügen (per Handle)
  await app.inject({
    method: 'POST',
    url: `/api/v1/channels/${ownerChannelId}/editors`,
    headers: { cookie: ownerCookie },
    payload: { handle: editorHandle },
  });
});

afterAll(async () => {
  await app.close();
});

describe('Bearbeiter dürfen Inhalte verwalten', () => {
  it('Bearbeiter kann den Kanal bearbeiten', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${ownerChannelId}`,
      headers: { cookie: editorCookie },
      payload: { description: 'Von Bearbeiter geändert' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().description).toBe('Von Bearbeiter geändert');
  });

  it('Bearbeiter kann Videos hochladen (Entwurf anlegen)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: editorCookie },
      payload: { channelId: ownerChannelId, filename: 'clip.mp4', title: 'Editor-Video' },
    });
    expect(res.statusCode).toBe(201);
  });

  it('„meine Kanäle" listet den geteilten Kanal beim Bearbeiter (isOwner=false)', async () => {
    const shared = (await myChannels(editorCookie)).find((c) => c.id === ownerChannelId);
    expect(shared).toBeDefined();
    expect(shared!.isOwner).toBe(false);
  });

  it('Fremder (kein Bearbeiter) darf nicht bearbeiten', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${ownerChannelId}`,
      headers: { cookie: outsiderCookie },
      payload: { description: 'hack' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('Bearbeiter ist automatisch Chat-Moderator', async () => {
    const { isModerator } = await import('../src/services/chat.js');
    const editorUserId = await userIdOfHandle(editorHandle);
    expect(await isModerator(ownerChannelId, editorUserId)).toBe(true);
  });
});

describe('Nur der Inhaber darf löschen / übertragen / Bearbeiter verwalten', () => {
  it('Bearbeiter darf NICHT löschen', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/channels/${ownerChannelId}`,
      headers: { cookie: editorCookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it('Bearbeiter darf KEINE Bearbeiter hinzufügen', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${ownerChannelId}/editors`,
      headers: { cookie: editorCookie },
      payload: { handle: outsiderHandle },
    });
    expect(res.statusCode).toBe(403);
  });

  it('Bearbeiter darf NICHT übertragen', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${ownerChannelId}/transfer`,
      headers: { cookie: editorCookie },
      payload: { handle: outsiderHandle },
    });
    expect(res.statusCode).toBe(403);
  });

  it('Inhaber sieht die Bearbeiterliste', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${ownerChannelId}/editors`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { userId: string }[]).length).toBe(1);
  });

  it('Standard-Kanal ist nicht übertragbar', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${ownerDefaultId}/transfer`,
      headers: { cookie: ownerCookie },
      payload: { handle: outsiderHandle },
    });
    expect(res.statusCode).toBe(400);
  });

  it('Inhaber überträgt den Kanal — alter Inhaber verliert Zugriff, neuer wird Inhaber', async () => {
    const transfer = await app.inject({
      method: 'POST',
      url: `/api/v1/channels/${ownerChannelId}/transfer`,
      headers: { cookie: ownerCookie },
      payload: { handle: outsiderHandle },
    });
    expect(transfer.statusCode).toBe(200);

    // alter Inhaber kann nicht mehr löschen/übertragen (kein Inhaber mehr)
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/channels/${ownerChannelId}`,
      headers: { cookie: ownerCookie },
    });
    expect(del.statusCode).toBe(403);

    // neuer Inhaber kann den Kanal bearbeiten
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${ownerChannelId}`,
      headers: { cookie: outsiderCookie },
      payload: { description: 'Jetzt meiner' },
    });
    expect(patch.statusCode).toBe(200);

    const mine = (await myChannels(outsiderCookie)).find((c) => c.id === ownerChannelId);
    expect(mine?.isOwner).toBe(true);
  });
});
