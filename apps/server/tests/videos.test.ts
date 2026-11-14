import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let ownerCookie: string;
let otherCookie: string;
let channelId: string;
let channelHandle: string;

async function createReadyVideo(visibility: string, title: string): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: ownerCookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/videos/${id}`,
    headers: { cookie: ownerCookie },
    payload: { visibility },
  });
  // Status "ready" direkt in der DB setzen (Transcoding kommt erst in Phase 3)
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db.update(videos).set({ status: 'ready' }).where(eq(videos.id, id));
  return id;
}

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'owner@test.de', password: 'passwort123', displayName: 'Owner' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const other = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'other@test.de', password: 'passwort123', displayName: 'Other' },
  });
  otherCookie = extractSessionCookie(other.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  channelId = mine.json()[0].id;
  channelHandle = mine.json()[0].handle;
});

afterAll(async () => {
  await app.close();
});

describe('Video-Entwürfe', () => {
  it('legt einen Entwurf mit Titel aus dem Dateinamen an', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: ownerCookie },
      payload: { channelId, filename: 'Mein Urlaubsvideo.mp4' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().title).toBe('Mein Urlaubsvideo');
    expect(res.json().status).toBe('uploading');
  });

  it('verweigert Entwürfe in fremden Kanälen', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: otherCookie },
      payload: { channelId, filename: 'boese.mp4' },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('Upload-Entwurf bleibt privat bis zum ersten Speichern', () => {
  it('frischer Entwurf ist privat — auch nach ready — und wird erst per Speichern öffentlich', async () => {
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: ownerCookie },
      payload: { channelId, filename: 'nie-gespeichert.mp4' },
    });
    const id = draft.json().id as string;
    expect(draft.json().visibility).toBe('private');

    // Transcoding „fertig" simulieren — ohne Speichern bleibt es privat
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db
      .update(videos)
      .set({ status: 'ready', publishedAt: Date.now() })
      .where(eq(videos.id, id));

    const asGuest = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(asGuest.statusCode).toBe(404); // privat → für Fremde unsichtbar

    // Erstes Speichern (Formular-Default: öffentlich) → jetzt öffentlich
    const save = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
      payload: { title: 'Jetzt gespeichert', visibility: 'public' },
    });
    expect(save.statusCode).toBe(200);
    const asGuestAfter = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(asGuestAfter.statusCode).toBe(200);
  });

  it('Importe sind davon unberührt (direkt öffentlich)', async () => {
    const { createImportDraft } = await import('../src/services/videos.js');
    const { db } = await import('../src/db/index.js');
    const { users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const owner = await db.select().from(users).where(eq(users.email, 'owner@test.de')).get();
    const video = await createImportDraft(owner!, channelId, 'https://example.com/watch?v=abc');
    expect(video.visibility).toBe('public');
  });
});

describe('Einstufung Short/Video (shortPreference)', () => {
  it('nachträgliche Wahl wirkt sofort: short ⇒ isShort, video ⇒ kein Short', async () => {
    const id = await createReadyVideo('public', 'Einstufung');
    // 16:9-Import-Fall: 120 s Dauer in der DB
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(videos).set({ durationSeconds: 120 }).where(eq(videos.id, id));

    const asShort = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
      payload: { shortPreference: 'short' },
    });
    expect(asShort.statusCode).toBe(200);
    expect(asShort.json().isShort).toBe(true);
    expect(asShort.json().shortPreference).toBe('short');

    const asVideo = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
      payload: { shortPreference: 'video' },
    });
    expect(asVideo.json().isShort).toBe(false);

    // 'auto' folgt der Dauer-Regel: 120 s ≤ 180 ⇒ Short
    const asAuto = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
      payload: { shortPreference: 'auto' },
    });
    expect(asAuto.json().isShort).toBe(true);
  });

  it('Upload-Wahl „short" gilt schon für den Entwurf', async () => {
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: ownerCookie },
      payload: { channelId, filename: 'kurz.mp4', shortPreference: 'short' },
    });
    expect(draft.statusCode).toBe(201);
    expect(draft.json().isShort).toBe(true);
    expect(draft.json().shortPreference).toBe('short');
  });
});

describe('Tags', () => {
  it('normalisiert Tags und entfernt Duplikate', async () => {
    const id = await createReadyVideo('public', 'Tag-Video');
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
      payload: { tags: ['#Urlaub ', 'URLAUB', '  Strand  Meer ', 'video'] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().tags).toEqual(['strand meer', 'urlaub', 'video']);
  });

  it('lehnt mehr als 10 Tags ab', async () => {
    const id = await createReadyVideo('public', 'Viele-Tags');
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
      payload: { tags: Array.from({ length: 11 }, (_, i) => `tag${i}`) },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('Video verschieben', () => {
  it('verschiebt ein Video auf einen anderen eigenen Kanal', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/channels',
      headers: { cookie: ownerCookie },
      payload: { name: 'Zweitkanal Move' },
    });
    expect(created.statusCode).toBe(201);
    const secondChannel = created.json();

    const videoId = await createReadyVideo('public', 'Umzugs-Video');
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: ownerCookie },
      payload: { channelId: secondChannel.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().channel.id).toBe(secondChannel.id);

    // taucht in der Liste des neuen Kanals auf, nicht mehr im alten
    const newList = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${secondChannel.handle}/videos`,
    });
    expect(newList.json().items.map((v: { id: string }) => v.id)).toContain(videoId);
    const oldList = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelHandle}/videos`,
    });
    expect(oldList.json().items.map((v: { id: string }) => v.id)).not.toContain(videoId);
  });

  it('verweigert normalen Nutzern das Verschieben auf fremde Kanäle', async () => {
    // "other" ist kein Admin (Owner war der erste registrierte Nutzer)
    const otherChannels = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: otherCookie },
    });
    const otherChannelId = otherChannels.json()[0].id;
    const ownerChannels = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: ownerCookie },
    });
    const ownerChannelId = ownerChannels.json()[0].id;

    // Video von "other" anlegen und auf ready setzen
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: otherCookie },
      payload: { channelId: otherChannelId, filename: 'bleibt.mp4', title: 'Bleibt-hier' },
    });
    const videoId = draft.json().id as string;
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(videos).set({ status: 'ready' }).where(eq(videos.id, videoId));

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/videos/${videoId}`,
      headers: { cookie: otherCookie },
      payload: { channelId: ownerChannelId },
    });
    expect(res.statusCode).toBe(403);
  });

  it('erlaubt Admins das Verschieben auf einen fremden Kanal (Besitzerwechsel)', async () => {
    const otherChannels = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie: otherCookie },
    });
    const otherChannelId = otherChannels.json()[0].id;

    // Video gehört "owner" (= Admin); per Admin-Endpoint auf fremden Kanal verschieben
    const videoId = await createReadyVideo('public', 'Admin-Umzug');
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/videos/${videoId}/move`,
      headers: { cookie: ownerCookie },
      payload: { channelId: otherChannelId },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().channel.id).toBe(otherChannelId);
  });
});

describe('Melden', () => {
  it('nimmt eine Meldung entgegen und verhindert Doppelmeldungen', async () => {
    const videoId = await createReadyVideo('public', 'Meldbar');
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/report`,
      headers: { cookie: otherCookie },
      payload: { reason: 'spam', detail: 'Testmeldung' },
    });
    expect(res.statusCode).toBe(201);

    // zweite offene Meldung desselben Nutzers → 409
    const dup = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/report`,
      headers: { cookie: otherCookie },
      payload: { reason: 'spam' },
    });
    expect(dup.statusCode).toBe(409);

    // Admin sieht die offene Meldung, gruppiert nach Video
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/reports?status=open',
      headers: { cookie: ownerCookie },
    });
    expect(list.statusCode).toBe(200);
    const group = list.json().find((g: { video: { id: string } }) => g.video.id === videoId);
    expect(group).toBeTruthy();
    expect(group.openCount).toBeGreaterThanOrEqual(1);
  });

  it('erfordert eine Anmeldung', async () => {
    const videoId = await createReadyVideo('public', 'Meldbar2');
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/report`,
      payload: { reason: 'spam' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('Kanal-Sortierung', () => {
  it('sortiert nach newest (Default), oldest und popular', async () => {
    const a = await createReadyVideo('public', 'Sort-A');
    const b = await createReadyVideo('public', 'Sort-B');
    const c = await createReadyVideo('public', 'Sort-C');
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    // a am ältesten, c am neuesten; b hat die meisten Views
    const base = Date.now();
    await db
      .update(videos)
      .set({ createdAt: base - 3000, views: 1 })
      .where(eq(videos.id, a));
    await db
      .update(videos)
      .set({ createdAt: base - 2000, views: 99 })
      .where(eq(videos.id, b));
    await db
      .update(videos)
      .set({ createdAt: base - 1000, views: 5 })
      .where(eq(videos.id, c));

    const fetchIds = async (sort?: string) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/channels/${channelHandle}/videos${sort ? `?sort=${sort}` : ''}`,
      });
      expect(res.statusCode).toBe(200);
      return res
        .json()
        .items.map((v: { id: string }) => v.id)
        .filter((id: string) => [a, b, c].includes(id));
    };

    expect(await fetchIds()).toEqual([c, b, a]);
    expect(await fetchIds('oldest')).toEqual([a, b, c]);
    expect(await fetchIds('popular')).toEqual([b, c, a]);
  });
});

describe('Sichtbarkeit', () => {
  it('private: nur Owner, andere bekommen 404', async () => {
    const id = await createReadyVideo('private', 'Privat-Video');

    const asOwner = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
    });
    expect(asOwner.statusCode).toBe(200);

    const asOther = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: otherCookie },
    });
    expect(asOther.statusCode).toBe(404);

    const anon = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(anon.statusCode).toBe(404);
  });

  it('circle: nur freigegebene Nutzer — sichtbar auf der Kanalseite, nicht im Feed', async () => {
    const id = await createReadyVideo('circle', 'Kreis-Video');

    // Ohne Freigabe: wie privat
    expect((await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` })).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/videos/${id}`,
          headers: { cookie: otherCookie },
        })
      ).statusCode,
    ).toBe(404);

    // Der Inhaber gibt „Other" frei
    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: otherCookie },
    });
    const otherId = me.json().id as string;
    const added = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${id}/audience-members`,
      headers: { cookie: ownerCookie },
      payload: { userId: otherId },
    });
    expect(added.statusCode).toBe(200);
    expect(added.json()).toHaveLength(1);

    // Jetzt sichtbar — für Gäste weiterhin nicht
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/videos/${id}`,
          headers: { cookie: otherCookie },
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` })).statusCode).toBe(404);

    // Kanalseite: für das Kreis-Mitglied dabei, für Gäste nicht
    const channelIds = async (cookie?: string) =>
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/channels/${channelHandle}/videos`,
          ...(cookie ? { headers: { cookie } } : {}),
        })
      )
        .json()
        .items.map((v: { id: string }) => v.id);
    expect(await channelIds(otherCookie)).toContain(id);
    expect(await channelIds()).not.toContain(id);

    // Öffentliche Feeds bleiben tabu (wie bei 'unlisted')
    const feed = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed',
      headers: { cookie: otherCookie },
    });
    expect(feed.json().items.map((v: { id: string }) => v.id)).not.toContain(id);

    // Freigabe zurücknehmen → wieder gesperrt
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/videos/${id}/audience-members/${otherId}`,
      headers: { cookie: ownerCookie },
    });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/videos/${id}`,
          headers: { cookie: otherCookie },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('unlisted: per Direktlink abrufbar, taucht aber in keiner Liste auf', async () => {
    const id = await createReadyVideo('unlisted', 'Unlisted-Video');

    const direct = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(direct.statusCode).toBe(200);

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelHandle}/videos`,
    });
    const ids = list.json().items.map((v: { id: string }) => v.id);
    expect(ids).not.toContain(id);
  });

  it('public + ready: erscheint in der Kanal-Liste', async () => {
    const id = await createReadyVideo('public', 'Oeffentlich');
    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/channels/${channelHandle}/videos`,
    });
    const ids = list.json().items.map((v: { id: string }) => v.id);
    expect(ids).toContain(id);
  });

  it('nicht-ready Videos sind für Fremde unsichtbar', async () => {
    const draft = await app.inject({
      method: 'POST',
      url: '/api/v1/videos',
      headers: { cookie: ownerCookie },
      payload: { channelId, filename: 'entwurf.mp4' },
    });
    const id = draft.json().id;
    const anon = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(anon.statusCode).toBe(404);
  });

  it('löschen entfernt das Video', async () => {
    const id = await createReadyVideo('public', 'Zum-Loeschen');
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
    });
    expect(del.statusCode).toBe(200);
    const after = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
    });
    expect(after.statusCode).toBe(404);
  });
});

describe('Studio-Suche', () => {
  it('liefert mit ids= genau die genannten eigenen Videos (Fortschritts-Polling)', async () => {
    const a = await createReadyVideo('public', 'Ids Eins');
    const b = await createReadyVideo('private', 'Ids Zwei');
    await createReadyVideo('public', 'Ids Drei');
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(videos).set({ status: 'processing' }).where(eq(videos.id, b));

    const res = await app.inject({
      method: 'GET',
      // unbekannte ID und Dublette fallen still heraus; q/type gelten hier nicht
      url: `/api/v1/videos/mine?ids=${a},${b},${b},gibt-es-nicht&q=Zwei&type=short`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: { id: string; status: string }[]; nextCursor: null };
    expect(body.items.map((v) => v.id).sort()).toEqual([a, b].sort());
    expect(body.items.find((v) => v.id === b)?.status).toBe('processing');
    expect(body.nextCursor).toBeNull();

    // Fremde bekommen über ids= nichts zu sehen — auch kein öffentliches Video
    const foreign = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/mine?ids=${a},${b}`,
      headers: { cookie: otherCookie },
    });
    expect(foreign.statusCode).toBe(200);
    expect(foreign.json().items).toEqual([]);

    // leere Liste = nichts (nicht „alles")
    const empty = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/mine?ids=',
      headers: { cookie: ownerCookie },
    });
    expect(empty.json().items).toEqual([]);

    // Deckel: mehr als 100 IDs lehnt die Validierung ab
    const tooMany = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/mine?ids=${Array.from({ length: 101 }, (_, i) => `x${i}`).join(',')}`,
      headers: { cookie: ownerCookie },
    });
    expect(tooMany.statusCode).toBe(400);
  });

  it('filtert /videos/mine nach Titel (q)', async () => {
    await createReadyVideo('public', 'Suchtreffer Alpha');
    await createReadyVideo('public', 'Anderes Beta');
    const hit = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/mine?q=Alpha',
      headers: { cookie: ownerCookie },
    });
    expect(hit.statusCode).toBe(200);
    const titles = hit.json().items.map((v: { title: string }) => v.title);
    expect(titles).toContain('Suchtreffer Alpha');
    expect(titles).not.toContain('Anderes Beta');
  });

  it('filtert /videos/mine nach Art (type=video|short)', async () => {
    const shortId = await createReadyVideo('public', 'Studio Hochkant');
    await createReadyVideo('public', 'Studio Querformat');
    // isShort setzt sonst erst der Runner (Phase 3) — hier direkt in der DB.
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    await db.update(videos).set({ isShort: true }).where(eq(videos.id, shortId));

    const titlesOf = async (query: string) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/videos/mine${query}`,
        headers: { cookie: ownerCookie },
      });
      expect(res.statusCode).toBe(200);
      return res.json().items.map((v: { title: string }) => v.title) as string[];
    };

    const shorts = await titlesOf('?type=short');
    expect(shorts).toContain('Studio Hochkant');
    expect(shorts).not.toContain('Studio Querformat');

    const longform = await titlesOf('?type=video');
    expect(longform).toContain('Studio Querformat');
    expect(longform).not.toContain('Studio Hochkant');

    // ohne type: beides — der Filter darf nicht heimlich zum Default werden
    const all = await titlesOf('');
    expect(all).toContain('Studio Hochkant');
    expect(all).toContain('Studio Querformat');
  });
});

describe('Kanal-Videoliste: Pagination verliert nichts', () => {
  it('liefert auch bei identischem createdAt jedes Video über alle Seiten', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await createReadyVideo('public', `tie-${i}`));

    // Alle auf DIESELBE Millisekunde setzen: genau so entstehen Importe (enge
    // Schleife). Mit einem createdAt-Keyset ohne eindeutigen Tiebreaker fielen
    // alle Zeilen an der Seitengrenze aus JEDER folgenden Seite raus.
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { inArray } = await import('drizzle-orm');
    await db.update(videos).set({ createdAt: Date.now() }).where(inArray(videos.id, ids));

    // Seitenweise durchblättern wie die Kanalseite; kleines Limit erzwingt
    // Seitengrenzen mitten in der Gruppe gleicher createdAt.
    const seen = new Set<string>();
    let cursor: number | null = null;
    for (let guard = 0; guard < 50; guard++) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/channels/${channelHandle}/videos?type=video&limit=5${cursor ? `&cursor=${cursor}` : ''}`,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { items: { id: string }[]; nextCursor: number | null };
      for (const v of body.items) seen.add(v.id);
      cursor = body.nextCursor;
      if (cursor === null) break;
    }

    const missing = ids.filter((id) => !seen.has(id));
    expect(missing).toEqual([]);
  });
});

describe('Weitere Videos (related)', () => {
  it('liefert Videos, auch wenn die neuesten Uploads alle Shorts sind', async () => {
    const { db } = await import('../src/db/index.js');
    const { videos } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');

    // Ausgangslage wie auf einer Instanz, die überwiegend Shorts importiert:
    // alle Videos liegen zurück, die Shorts sind die frischesten Uploads.
    const base = Date.now() - 7 * 24 * 3600_000;
    await db.update(videos).set({ publishedAt: base }).where(eq(videos.isShort, false));

    const source = await createReadyVideo('public', 'Related-Quelle');
    const target = await createReadyVideo('public', 'Related-Ziel');
    await db.update(videos).set({ publishedAt: base }).where(eq(videos.id, source));
    await db
      .update(videos)
      .set({ publishedAt: base + 1800_000 })
      .where(eq(videos.id, target));

    for (let i = 0; i < 15; i++) {
      const draft = await app.inject({
        method: 'POST',
        url: '/api/v1/videos',
        headers: { cookie: ownerCookie },
        payload: { channelId, filename: `related-short-${i}.mp4`, shortPreference: 'short' },
      });
      const id = draft.json().id as string;
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/videos/${id}`,
        headers: { cookie: ownerCookie },
        payload: { visibility: 'public' },
      });
      await db
        .update(videos)
        .set({ status: 'ready', publishedAt: base + 3600_000 + i })
        .where(eq(videos.id, id));
    }

    const res = await app.inject({ method: 'GET', url: `/api/v1/videos/${source}/related` });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as { id: string; isShort: boolean }[];
    // Vor dem Fix belegten die 15 neueren Shorts das gesamte Limit einer einzigen
    // gemischten Abfrage — „Weitere Videos" blieb leer.
    expect(items.filter((v) => !v.isShort).map((v) => v.id)).toContain(target);
    // Die Shorts-Reihe daneben bleibt trotzdem befüllt.
    expect(items.some((v) => v.isShort)).toBe(true);
  });
});
