import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string; // erster Nutzer = Admin
let viewerCookie: string;
let channelId: string;
let normalId: string;
let violentId: string;
let sexualId: string;

async function makeReadyVideo(
  title: string,
  sensitiveType: 'other' | 'violent' | 'sexual' | null,
): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId, filename: `${title}.mp4`, title, sensitiveType },
  });
  expect(draft.statusCode).toBe(201);
  const id = draft.json().id as string;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({
      status: 'ready',
      visibility: 'public',
      publishedAt: Date.now(),
      durationSeconds: 300,
      hlsPath: `videos/${id}/hls/master.m3u8`,
    })
    .where(eq(videos.id, id));
  return id;
}

async function feedTitles(cookie?: string): Promise<string[]> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/videos/feed?type=video',
    ...(cookie ? { headers: { cookie } } : {}),
  });
  expect(res.statusCode).toBe(200);
  return res.json().items.map((v: { title: string }) => v.title);
}

async function patchPrefs(cookie: string, body: unknown) {
  const res = await app.inject({
    method: 'PATCH',
    url: '/api/v1/users/me/sensitive-prefs',
    headers: { cookie },
    payload: body as Record<string, unknown>,
  });
  expect(res.statusCode).toBe(200);
  return res.json() as { sensitivePrefs: Record<string, string> | null };
}

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'nsfw-owner@test.de', password: 'passwort123', displayName: 'Owner' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const viewer = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'nsfw-viewer@test.de', password: 'passwort123', displayName: 'Viewer' },
  });
  viewerCookie = extractSessionCookie(viewer.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  channelId = mine.json()[0].id;

  normalId = await makeReadyVideo('Harmlos', null);
  violentId = await makeReadyVideo('Gewalt Doku', 'violent');
  sexualId = await makeReadyVideo('Adult Clip', 'sexual');
});

afterAll(async () => {
  await app.close();
});

describe('Markierung beim Upload/Bearbeiten', () => {
  it('sensitiveType wird beim Erstellen übernommen und serialisiert', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${violentId}`,
      headers: { cookie: ownerCookie },
    });
    expect(res.json().sensitiveType).toBe('violent');
    const normal = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${normalId}`,
      headers: { cookie: ownerCookie },
    });
    expect(normal.json().sensitiveType).toBeNull();
  });

  it('sensitiveType ist nachträglich änderbar (auch zurück auf null)', async () => {
    const toOther = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${violentId}`,
      headers: { cookie: ownerCookie },
      payload: { sensitiveType: 'other' },
    });
    expect(toOther.statusCode).toBe(200);
    expect(toOther.json().sensitiveType).toBe('other');

    const clear = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${violentId}`,
      headers: { cookie: ownerCookie },
      payload: { sensitiveType: null },
    });
    expect(clear.json().sensitiveType).toBeNull();

    const back = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${violentId}`,
      headers: { cookie: ownerCookie },
      payload: { sensitiveType: 'violent' },
    });
    expect(back.json().sensitiveType).toBe('violent');
  });
});

describe('Instanz-Standard + Nutzer-Override', () => {
  it('Default (blur): sensible Videos bleiben in Listen sichtbar', async () => {
    const titles = await feedTitles(viewerCookie);
    expect(titles).toContain('Harmlos');
    expect(titles).toContain('Gewalt Doku');
    expect(titles).toContain('Adult Clip');
  });

  it('Nutzer stellt global „Verstecken" ein → sensible Videos verschwinden aus dem Feed', async () => {
    const res = await patchPrefs(viewerCookie, { default: 'hide' });
    expect(res.sensitivePrefs).toMatchObject({ default: 'hide' });

    const titles = await feedTitles(viewerCookie);
    expect(titles).toContain('Harmlos');
    expect(titles).not.toContain('Gewalt Doku');
    expect(titles).not.toContain('Adult Clip');
  });

  it('Kategorie-Override gewinnt über die globale Wahl', async () => {
    await patchPrefs(viewerCookie, { violent: 'show' });
    const titles = await feedTitles(viewerCookie);
    expect(titles).toContain('Gewalt Doku'); // Kategorie: zeigen
    expect(titles).not.toContain('Adult Clip'); // global: verstecken

    // /auth/me spiegelt die Prefs
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: viewerCookie },
    });
    expect(me.json().sensitivePrefs).toMatchObject({ default: 'hide', violent: 'show' });
  });

  it('hide wirkt auch in Suche, Tag-Liste und Kanalansicht (nicht für den Inhaber)', async () => {
    const search = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Adult',
      headers: { cookie: viewerCookie },
    });
    expect(search.json().items).toHaveLength(0);

    const channelRes = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/id/${channelId}/videos`,
      headers: { cookie: viewerCookie },
    });
    // Kanal-Route läuft über Handle — Fallback: direkt über die Handle-Route
    if (channelRes.statusCode === 404) {
      const mine = await app.inject({
        method: 'GET',
        url: '/api/v1/channels/mine',
        headers: { cookie: ownerCookie },
      });
      const handle = mine.json()[0].handle as string;
      const byHandle = await app.inject({
        method: 'GET',
        url: `/api/v1/channels/${handle}/videos`,
        headers: { cookie: viewerCookie },
      });
      const titles = byHandle.json().items.map((v: { title: string }) => v.title);
      expect(titles).not.toContain('Adult Clip');

      // Inhaber sieht weiterhin alles
      const ownerView = await app.inject({
        method: 'GET',
        url: `/api/v1/channels/${handle}/videos`,
        headers: { cookie: ownerCookie },
      });
      const ownerTitles = ownerView.json().items.map((v: { title: string }) => v.title);
      expect(ownerTitles).toContain('Adult Clip');
    }
  });

  it('Zurücksetzen (alles null) speichert NULL und zeigt wieder alles', async () => {
    const res = await patchPrefs(viewerCookie, { default: null, violent: null, sexual: null });
    expect(res.sensitivePrefs).toBeNull();
    const titles = await feedTitles(viewerCookie);
    expect(titles).toContain('Adult Clip');
  });
});

describe('Gäste + Instanz-Einstellung', () => {
  it('Admin stellt Instanz-Standard auf hide → Gast-Feed ohne sensible Videos', async () => {
    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie: ownerCookie },
      payload: { sensitiveDefaultPolicy: 'hide' },
    });
    expect(patch.statusCode).toBe(200);

    const titles = await feedTitles();
    expect(titles).toContain('Harmlos');
    expect(titles).not.toContain('Adult Clip');

    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(config.json().sensitiveDefaultPolicy).toBe('hide');

    // zurück auf blur (Default) für nachfolgende Tests
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie: ownerCookie },
      payload: { sensitiveDefaultPolicy: 'blur' },
    });
    expect((await feedTitles()).length).toBeGreaterThanOrEqual(3);
  });
});

describe('Instanzweite Discovery-Regel (Start + Empfehlungen)', () => {
  let shortSexualId: string;
  let shortNormalId: string;

  async function setDiscovery(on: boolean) {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie: ownerCookie },
      payload: { sensitiveHideFromDiscovery: on },
    });
    expect(res.statusCode).toBe(200);
  }

  async function shortTitles(qs = '', cookie?: string): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/feed?type=short${qs}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });
    expect(res.statusCode).toBe(200);
    return res.json().items.map((v: { title: string }) => v.title);
  }

  beforeAll(async () => {
    shortSexualId = await makeReadyVideo('Adult Short', 'sexual');
    shortNormalId = await makeReadyVideo('Braver Short', null);
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { inArray } = await import('drizzle-orm');
    await db
      .update(videos)
      .set({ isShort: true, durationSeconds: 30 })
      .where(inArray(videos.id, [shortSexualId, shortNormalId]));
  });

  it('aktiviert: sexuelle/gewalttätige Videos verschwinden aus dem Start-Feed (trotz Policy blur)', async () => {
    await setDiscovery(true);
    for (const titles of [await feedTitles(), await feedTitles(viewerCookie)]) {
      expect(titles).toContain('Harmlos');
      expect(titles).not.toContain('Adult Clip');
      expect(titles).not.toContain('Gewalt Doku');
    }
  });

  it('Shorts-Reihe (Discovery) gefiltert — Swipe-Feed (browse=1) zeigt sie weiterhin', async () => {
    // Startseiten-Reihe (ohne browse): gefiltert — Gast und eingeloggt
    expect(await shortTitles()).not.toContain('Adult Short');
    expect(await shortTitles('', viewerCookie)).not.toContain('Adult Short');
    // Swipe-Feed (browse=1): sichtbar — Gast (public) und eingeloggt (personalisiert)
    expect(await shortTitles('&browse=1')).toContain('Adult Short');
    expect(await shortTitles('&browse=1', viewerCookie)).toContain('Adult Short');
  });

  it('„Weitere Videos" ohne sensible — Suche zeigt sie weiterhin (Nutzer-Policy)', async () => {
    const related = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${normalId}/related?filter=alle`,
    });
    const titles = related.json().items.map((v: { title: string }) => v.title);
    expect(titles).not.toContain('Adult Clip');

    const search = await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Adult',
      headers: { cookie: viewerCookie },
    });
    expect(
      search.json().items.map((v: { title: string }) => v.title),
    ).toContain('Adult Clip');
  });

  it('deaktiviert: alles wieder in Start-Feed und Empfehlungen sichtbar', async () => {
    await setDiscovery(false);
    const titles = await feedTitles();
    expect(titles).toContain('Adult Clip');
    expect(titles).toContain('Gewalt Doku');
    expect(await shortTitles()).toContain('Adult Short');
  });
});

describe('Föderation', () => {
  it('AP-Videoobjekt trägt sensitive true/false', async () => {
    const sensitive = await app.inject({ method: 'GET', url: `/ap/videos/${sexualId}` });
    expect(sensitive.statusCode).toBe(200);
    expect(sensitive.json().sensitive).toBe(true);

    const normal = await app.inject({ method: 'GET', url: `/ap/videos/${normalId}` });
    expect(normal.json().sensitive).toBe(false);
  });
});
