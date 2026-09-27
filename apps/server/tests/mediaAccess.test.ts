import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Regressionstest für den /media-Zugriffsschutz: Mediendateien dürfen NICHT
// allein über ihre URL abrufbar sein, wenn das Video privat ist, der Kanal
// eingeschränkt ist oder es sich um einen laufenden Upload handelt.

let app: FastifyInstance;
let ownerCookie: string;
let channelId: string;

// WICHTIG: hlsPath/thumbnailPath MÜSSEN gesetzt werden. Ohne sie liefert
// toPublicVideo() für beide Felder null, und jede Zusicherung über die
// erzeugten URLs wird inhaltsleer — genau daran ist der fehlende Medien-Token
// monatelang vorbeigerutscht.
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
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({
      status: 'ready',
      hlsPath: `videos/${id}/hls/master.m3u8`,
      thumbnailPath: `videos/${id}/thumbs/thumb-1.webp`,
    })
    .where(eq(videos.id, id));
  return id;
}

// Echte Datei anlegen — sonst wäre ein erlaubter Abruf (404 mangels Datei) nicht
// von einem geblockten (404 vom Wächter) zu unterscheiden.
async function writeMedia(rel: string): Promise<void> {
  const abs = path.join(process.env.MEDIA_DIR!, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, '#EXTM3U\n');
}

beforeAll(async () => {
  app = await createTestApp();
  const owner = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'media-owner@test.de', password: 'passwort123', displayName: 'Owner' },
  });
  ownerCookie = extractSessionCookie(owner.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: ownerCookie },
  });
  channelId = mine.json()[0].id as string;
});

afterAll(async () => {
  await app.close();
});

describe('/media-Zugriffsschutz', () => {
  it('öffentliches Video: Mediendatei ist für Gäste abrufbar', async () => {
    const id = await createReadyVideo('public', 'oeffentlich');
    await writeMedia(`videos/${id}/hls/master.m3u8`);
    const res = await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` });
    expect(res.statusCode).toBe(200);
  });

  it('privates Video: Gast bekommt 404, Inhaber 200', async () => {
    const id = await createReadyVideo('private', 'privat');
    await writeMedia(`videos/${id}/hls/master.m3u8`);

    const guest = await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` });
    expect(guest.statusCode).toBe(404);

    const owner = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8`,
      headers: { cookie: ownerCookie },
    });
    expect(owner.statusCode).toBe(200);
  });

  it('eingeschränkter Kanal (audience=private): Gast bekommt 404 trotz öffentlichem Video', async () => {
    const id = await createReadyVideo('public', 'kanal-privat');
    await writeMedia(`videos/${id}/hls/master.m3u8`);

    // vorher abrufbar
    expect(
      (await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` })).statusCode,
    ).toBe(200);

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'private' },
    });
    expect(patch.statusCode).toBe(200);

    // Cache muss sofort verworfen sein — kein 60-s-Nachlauf
    const guest = await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` });
    expect(guest.statusCode).toBe(404);

    // Inhaber sieht es weiterhin
    const owner = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8`,
      headers: { cookie: ownerCookie },
    });
    expect(owner.statusCode).toBe(200);

    // aufräumen für nachfolgende Tests
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('audience=registered: angemeldeter Fremd-Nutzer darf, Gast nicht', async () => {
    const id = await createReadyVideo('public', 'nur-registrierte');
    await writeMedia(`videos/${id}/hls/master.m3u8`);

    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });
    expect(patch.statusCode).toBe(200);

    // Gast: gesperrt
    const guest = await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` });
    expect(guest.statusCode).toBe(404);

    // Angemeldeter Nutzer, der NICHT der Inhaber ist: erlaubt
    const other = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'media-other@test.de', password: 'passwort123', displayName: 'Other' },
    });
    const otherCookie = extractSessionCookie(other.headers['set-cookie']);
    const res = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8`,
      headers: { cookie: otherCookie },
    });
    expect(res.statusCode).toBe(200);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('geschützte Inhalte bekommen einen Token, öffentliche nicht', async () => {
    const pub = await createReadyVideo('public', 'token-public');
    const pubRes = await app.inject({ method: 'GET', url: `/api/v1/videos/${pub}` });
    expect(pubRes.statusCode).toBe(200);
    // Öffentlich ⇒ kein Token (bleibt CDN-cachebar). Volle Gleichheit statt
    // einer Substring-Negation, damit die Zusicherung nicht auf '' zutrifft.
    expect(pubRes.json().hlsUrl).toBe(`/media/videos/${pub}/hls/master.m3u8`);
    expect(pubRes.json().thumbnailUrl).toBe(`/media/videos/${pub}/thumbs/thumb-1.webp`);

    const id = await createReadyVideo('public', 'token-protected');
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    // Geschützt + angemeldet ⇒ signierte URLs. KEIN `?? '…'`-Ausweg: der
    // Nullish-Operator gehört nie in eine Zusicherung, sonst prüft sie den
    // Fallback statt des Ergebnisses.
    expect(res.json().thumbnailUrl).toContain('?t=');
    expect(res.json().hlsUrl).toContain('?t=');
    expect(res.json().previewUrl).toContain('?t=');

    // Gast bekommt gar keinen Zugriff auf das DTO-Feld … bzw. keinen Token
    const guestRes = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(guestRes.statusCode).toBe(404);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  // Der eigentliche Produktionsfehler: der Serializer erzeugte gar keinen
  // Token. Deshalb hier NICHT selbst signieren, sondern die vom Server
  // gelieferte URL 1:1 ohne Cookie abrufen — beide Hälften in einem Test.
  it('die vom Server gelieferte URL funktioniert ohne Cookie (Medien-Domain)', async () => {
    const id = await createReadyVideo('public', 'e2e-token');
    await writeMedia(`videos/${id}/thumbs/thumb-1.webp`);
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });

    const dto = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${id}`,
      headers: { cookie: ownerCookie },
    });
    const thumbUrl = dto.json().thumbnailUrl as string;
    expect(thumbUrl).toContain('?t=');

    // Ohne Cookie — genau die Situation auf media.example.org
    const res = await app.inject({ method: 'GET', url: thumbUrl });
    expect(res.statusCode).toBe(200);

    // … und ohne den Token eben nicht
    const bare = await app.inject({ method: 'GET', url: thumbUrl.split('?')[0]! });
    expect(bare.statusCode).toBe(404);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  // Zentrale Sicherheitszusage: Der Token nennt GENAU den Anfragenden. Ein
  // Kontext-Leck zwischen nebenläufigen Requests würde hier auffallen.
  it('signierte URL trägt die ID genau des anfragenden Nutzers', async () => {
    const id = await createReadyVideo('public', 'user-binding');
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'binding@test.de', password: 'passwort123', displayName: 'Zwei' },
    });
    const secondCookie = extractSessionCookie(second.headers['set-cookie']);

    const { db } = await import('../src/db/index.js');
    const { users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const ownerRow = await db
      .select()
      .from(users)
      .where(eq(users.email, 'media-owner@test.de'))
      .get();
    const secondRow = await db
      .select()
      .from(users)
      .where(eq(users.email, 'binding@test.de'))
      .get();

    // Bewusst parallel: ein geteilter AsyncLocalStorage-Kontext würde hier
    // einen Token für den falschen Nutzer liefern.
    const [a, b] = await Promise.all([
      app.inject({ method: 'GET', url: `/api/v1/videos/${id}`, headers: { cookie: ownerCookie } }),
      app.inject({ method: 'GET', url: `/api/v1/videos/${id}`, headers: { cookie: secondCookie } }),
    ]);
    const userIdFromUrl = (url: string) => new URL(url, 'http://x').searchParams.get('t')!.split('.')[3];
    expect(userIdFromUrl(a.json().hlsUrl)).toBe(ownerRow!.id);
    expect(userIdFromUrl(b.json().hlsUrl)).toBe(secondRow!.id);

    // Und ein Gast bekommt gar keine signierte URL
    const guest = await app.inject({ method: 'GET', url: `/api/v1/videos/${id}` });
    expect(guest.statusCode).toBe(404);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('Token aus der URL erlaubt den Abruf ohne Cookie (Medien-Domain-Fall)', async () => {
    const id = await createReadyVideo('public', 'token-abruf');
    await writeMedia(`videos/${id}/hls/master.m3u8`);
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });

    // Ohne alles: gesperrt
    expect(
      (await app.inject({ method: 'GET', url: `/media/videos/${id}/hls/master.m3u8` })).statusCode,
    ).toBe(404);

    // Token minten wie der Serializer es täte
    const { signMediaToken } = await import('../src/lib/mediaToken.js');
    const { db } = await import('../src/db/index.js');
    const { users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const owner = await db.select().from(users).where(eq(users.email, 'media-owner@test.de')).get();
    const token = signMediaToken(owner!.id, id, 'm', owner!.mediaEpoch);

    const ok = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8?t=${token}`,
    });
    expect(ok.statusCode).toBe(200);
    // Geschützt ⇒ niemals öffentlich cachebar
    expect(String(ok.headers['cache-control'])).toContain('private');

    // Manipulierte Signatur fliegt raus. Das Ersatzzeichen muss vom letzten
    // abweichen — endete die Signatur schon auf „X", war der „manipulierte"
    // Token der echte und der Test scheiterte zufällig (1 von 64 Läufen).
    const tampered = token.slice(0, -1) + (token.endsWith('X') ? 'Y' : 'X');
    const bad = await app.inject({
      method: 'GET',
      url: `/media/videos/${id}/hls/master.m3u8?t=${tampered}`,
    });
    expect(bad.statusCode).toBe(404);

    // Token gilt nur für DIESES Video
    const other = await createReadyVideo('public', 'token-fremd');
    await writeMedia(`videos/${other}/hls/master.m3u8`);
    const wrong = await app.inject({
      method: 'GET',
      url: `/media/videos/${other}/hls/master.m3u8?t=${token}`,
    });
    expect(wrong.statusCode).toBe(404);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('laufende tus-Uploads sind nie abrufbar', async () => {
    await writeMedia('tmp-uploads/irgendeine-upload-id');
    const res = await app.inject({ method: 'GET', url: '/media/tmp-uploads/irgendeine-upload-id' });
    expect(res.statusCode).toBe(404);
  });

  // Regression: '/media//videos/<id>/…' umging den Wächter komplett (200 statt
  // 404), weil der Anker-Regex nicht traf, fastify-static den Pfad aber sehr
  // wohl normalisierte. Die Sicht des Wächters muss der des Dateiservers
  // entsprechen.
  it('Pfad-Varianten umgehen den Wächter nicht', async () => {
    const id = await createReadyVideo('private', 'pfad-varianten');
    await writeMedia(`videos/${id}/hls/master.m3u8`);
    await writeMedia('tmp-uploads/geheime-upload-id');

    const urls = [
      `/media/videos/${id}/hls/master.m3u8`,
      `/media//videos/${id}/hls/master.m3u8`,
      `/media/./videos/${id}/hls/master.m3u8`,
      `/media/%2e/videos/${id}/hls/master.m3u8`,
      `/media/videos//${id}/hls/master.m3u8`,
      `/media/videos/${id}/./hls/master.m3u8`,
      `/media/x/../videos/${id}/hls/master.m3u8`,
      '/media//tmp-uploads/geheime-upload-id',
      '/media/./tmp-uploads/geheime-upload-id',
    ];
    const results: string[] = [];
    for (const url of urls) {
      results.push(`${(await app.inject({ method: 'GET', url })).statusCode} ${url}`);
    }
    expect(results.join('\n')).toBe(urls.map((u) => `404 ${u}`).join('\n'));
  });

  it('unbekannte Medien-Verzeichnisse sind gesperrt (Allowlist)', async () => {
    await writeMedia('irgendwas-neues/datei.bin');
    const res = await app.inject({ method: 'GET', url: '/media/irgendwas-neues/datei.bin' });
    expect(res.statusCode).toBe(404);
  });

  it('Medien-Token öffnet niemals die Originaldatei', async () => {
    const id = await createReadyVideo('public', 'token-original');
    await writeMedia(`videos/${id}/original.mp4`);
    await writeMedia(`videos/${id}/ORIGINAL.mp4`);
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });

    const { signMediaToken } = await import('../src/lib/mediaToken.js');
    const { db } = await import('../src/db/index.js');
    const { users } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const owner = await db.select().from(users).where(eq(users.email, 'media-owner@test.de')).get();
    const token = signMediaToken(owner!.id, id, 'm', owner!.mediaEpoch);

    // Der 'm'-Token ist kein Download-Schlüssel …
    expect(
      (await app.inject({ method: 'GET', url: `/media/videos/${id}/original.mp4?t=${token}` }))
        .statusCode,
    ).toBe(404);
    // … auch nicht über abweichende Schreibweise (case-insensitive Dateisysteme)
    expect(
      (await app.inject({ method: 'GET', url: `/media/videos/${id}/ORIGINAL.mp4?t=${token}` }))
        .statusCode,
    ).toBe(404);
    // Der Inhaber per Cookie darf dagegen
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/media/videos/${id}/original.mp4`,
          headers: { cookie: ownerCookie },
        })
      ).statusCode,
    ).toBe(200);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('mediaEpoch und Sperre entwerten ausgegebene Token', async () => {
    const id = await createReadyVideo('public', 'widerruf');
    await writeMedia(`videos/${id}/hls/master.m3u8`);
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'registered' },
    });

    const { signMediaToken } = await import('../src/lib/mediaToken.js');
    const { invalidateMediaAccess } = await import('../src/services/mediaAccess.js');
    const { db } = await import('../src/db/index.js');
    const { users } = await import('../src/db/schema.js');
    const { eq, sql } = await import('drizzle-orm');

    const other = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'widerruf@test.de', password: 'passwort123', displayName: 'W' },
    });
    expect(other.statusCode).toBe(201);
    const row = await db.select().from(users).where(eq(users.email, 'widerruf@test.de')).get();
    const token = signMediaToken(row!.id, id, 'm', row!.mediaEpoch);
    const url = `/media/videos/${id}/hls/master.m3u8?t=${token}`;
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);

    // Epoch erhöhen ⇒ alter Token ungültig
    await db
      .update(users)
      .set({ mediaEpoch: sql`${users.mediaEpoch} + 1` })
      .where(eq(users.id, row!.id));
    invalidateMediaAccess();
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);

    // Frischer Token gilt wieder — bis das Konto gesperrt wird
    const fresh = await db.select().from(users).where(eq(users.id, row!.id)).get();
    const url2 = `/media/videos/${id}/hls/master.m3u8?t=${signMediaToken(fresh!.id, id, 'm', fresh!.mediaEpoch)}`;
    expect((await app.inject({ method: 'GET', url: url2 })).statusCode).toBe(200);

    await db.update(users).set({ bannedAt: Date.now() }).where(eq(users.id, row!.id));
    invalidateMediaAccess();
    expect((await app.inject({ method: 'GET', url: url2 })).statusCode).toBe(404);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/channels/${channelId}`,
      headers: { cookie: ownerCookie },
      payload: { audience: 'public' },
    });
  });

  it('Avatare/Banner bleiben öffentlich', async () => {
    await writeMedia('avatars/jemand-123.webp');
    const res = await app.inject({ method: 'GET', url: '/media/avatars/jemand-123.webp' });
    expect(res.statusCode).toBe(200);
  });
});
