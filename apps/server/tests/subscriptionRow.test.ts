// Abo-SHORTS-Reihe (Startseite/„Abos" und /abos): Kanal-Vielfalt statt strikt
// chronologisch. Eigene Datei mit eigener App, weil hier bewusst ein Kanal mit
// einer Video-Flut angelegt wird — in einer geteilten Fixture würde das die
// Erwartungen anderer Tests verschieben.
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let viewerCookie: string;
let vielposterCookie: string;
let seltenCookie: string;
let channelVielposter: string;
let channelSelten: string;
let shortSelten: string;

async function register(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

async function myChannel(cookie: string): Promise<string> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  return res.json()[0].id as string;
}

async function makeShort(
  cookie: string,
  channelId: string,
  title: string,
  publishedAt: number,
): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({
      status: 'ready',
      visibility: 'public',
      publishedAt,
      durationSeconds: 30,
      isShort: true,
    })
    .where(eq(videos.id, id));
  return id;
}

beforeAll(async () => {
  app = await createTestApp();
  // Erster Nutzer wird Admin — hier egal, aber er braucht einen eigenen Kanal
  vielposterCookie = await register('vielposter@reihe.de', 'Vielposter');
  seltenCookie = await register('selten@reihe.de', 'Selten');
  viewerCookie = await register('viewer@reihe.de', 'Viewer');
  channelVielposter = await myChannel(vielposterCookie);
  channelSelten = await myChannel(seltenCookie);

  for (const channelId of [channelVielposter, channelSelten]) {
    await app.inject({
      method: 'POST',
      url: `/api/v1/subscriptions/channel/${channelId}`,
      headers: { cookie: viewerCookie },
    });
  }

  const base = Date.now();
  // Der seltene Kanal postet ZUERST (also älter) — chronologisch stünde sein
  // Short damit hinter der gesamten Flut und wäre nie zu sehen.
  shortSelten = await makeShort(seltenCookie, channelSelten, 'Selten 1', base - 60_000);
  for (let i = 0; i < 14; i++) {
    await makeShort(vielposterCookie, channelVielposter, `Flut ${i}`, base - 1000 + i);
  }
});

afterAll(async () => {
  await app.close();
});

describe('Abo-Shorts-Reihe', () => {
  it('ein Vielposter belegt nicht die ganze Reihe', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=short&feed=abos&limit=12',
      headers: { cookie: viewerCookie },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as { id: string; channel: { id: string } }[];

    expect(items.length).toBe(12);
    // Der seltene Kanal kommt vor, obwohl sein Short der älteste von allen ist
    expect(items.map((v) => v.id)).toContain(shortSelten);
    // …und zwar weit vorne: Round Robin setzt ihn in die erste Runde
    expect(items.findIndex((v) => v.id === shortSelten)).toBeLessThan(2);
    // Kein Kanal füllt die Reihe allein
    expect(items.filter((v) => v.channel.id === channelVielposter).length).toBeLessThan(
      items.length,
    );
  });

  it('zeigt bei erneutem Laden eine andere Auswahl', async () => {
    // Der frühere 5-Minuten-Zeittakt war zu träge: Innerhalb des Fensters kam
    // bei F5 exakt dieselbe Reihe, einen Takt weiter verschob sich alles nur um
    // eine Position. Bei 15 Shorts und 6 Kacheln muss sich sichtbar etwas tun.
    const load = async (): Promise<string> => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/videos/feed?type=short&feed=abos&limit=6',
        headers: { cookie: viewerCookie },
      });
      return (res.json().items as { id: string }[]).map((v) => v.id).join(',');
    };
    const first = await load();
    // Mehrere Versuche: Ein einzelner Zufallsgriff darf zufällig gleich
    // ausfallen, ohne dass der Test deshalb rot wird.
    const others = [await load(), await load(), await load(), await load()];
    expect(others.some((o) => o !== first)).toBe(true);
  });

  it('liefert keinen Cursor — die Reihe lädt nicht nach', async () => {
    // Ein publishedAt-Cursor wäre nach dem Mischen gelogen: Das nächste
    // „älter als"-Fenster hätte mit der gezeigten Reihenfolge nichts zu tun.
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=short&feed=abos&limit=12',
      headers: { cookie: viewerCookie },
    });
    expect(res.json().nextCursor).toBeNull();
  });

  it('das Abo-GRID bleibt chronologisch und behält seinen Cursor', async () => {
    // Gegenprobe: Gemischt wird NUR die Reihe. Das Grid paginiert über
    // publishedAt — würde dort umsortiert, verschluckte das Nachladen Videos.
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=video&feed=abos&limit=5',
      headers: { cookie: viewerCookie },
    });
    const items = res.json().items as { publishedAt: number | null }[];
    const stamps = items.map((v) => v.publishedAt ?? 0);
    expect([...stamps].sort((a, b) => b - a)).toEqual(stamps);
  });

  it('schon Gesehenes rutscht in der Reihe nach hinten', async () => {
    const { db } = await import('../src/db/index.js');
    const { users, watchHistory } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const viewer = (await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, 'viewer@reihe.de'))
      .get())!;

    const before = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=short&feed=abos&limit=6',
      headers: { cookie: viewerCookie },
    });
    const shown = (before.json().items as { id: string }[]).map((v) => v.id);

    // Alles Gezeigte als geschaut markieren
    for (const videoId of shown) {
      await db.insert(watchHistory).values({
        userId: viewer.id,
        videoId,
        watchedAt: Date.now(),
        positionSeconds: 20,
        durationSeconds: 30,
        completed: false,
      });
    }

    const after = await app.inject({
      method: 'GET',
      url: '/api/v1/videos/feed?type=short&feed=abos&limit=6',
      headers: { cookie: viewerCookie },
    });
    const next = (after.json().items as { id: string }[]).map((v) => v.id);

    // Es gibt genug ungesehene Shorts (15 insgesamt) → die Reihe muss sich drehen
    expect(next.some((id) => !shown.includes(id))).toBe(true);
  });
});
