import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Cross-Request-Leakage-Test für den AsyncLocalStorage-Zuschauerkontext.
//
// app.inject() umgeht den echten HTTP-Stack (kein Socket, keine Keep-Alive-
// Verbindung, andere Async-Verschachtelung) und ist deshalb KEIN Beweis.
// Hier läuft ein echter Server (Port 0) und es werden viele gleichzeitige
// Requests von zwei angemeldeten Nutzern + Gästen über EINE Agent-Instanz mit
// keepAlive:true gefeuert, damit sich Requests dieselbe TCP-Verbindung teilen.

let app: FastifyInstance;
let baseUrl: string;
let agent: http.Agent;
let bootTimer: NodeJS.Timeout;
const bootSamples: (string | null)[] = [];
const deferredSamples: { reqUser: string | null; seen: string | null }[] = [];

interface User {
  id: string;
  cookie: string;
  channelId: string;
  videoId: string;
}

const users: Record<'a' | 'b', User> = {} as Record<'a' | 'b', User>;

async function makeUser(email: string, name: string): Promise<User> {
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: name },
  });
  const cookie = extractSessionCookie(reg.headers['set-cookie']);
  const id = reg.json().id as string;

  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie },
  });
  const channelId = mine.json()[0].id as string;

  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie },
    payload: { channelId, filename: `${name}.mp4`, title: `Video ${name}` },
  });
  const videoId = draft.json().id as string;

  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db
    .update(videos)
    .set({
      status: 'ready',
      hlsPath: `videos/${videoId}/hls/master.m3u8`,
      thumbnailPath: `videos/${videoId}/thumb-1.webp`,
    })
    .where(eq(videos.id, videoId));

  // Video öffentlich schalten — die Einschränkung kommt allein vom Kanal,
  // damit BEIDE angemeldeten Nutzer es sehen dürfen (und Gäste nicht).
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/videos/${videoId}`,
    headers: { cookie },
    payload: { visibility: 'public' },
  });

  // Kanal auf "nur angemeldete Nutzer" → Inhalte sind geschützt ⇒ müssen signiert werden
  await app.inject({
    method: 'PATCH',
    url: `/api/v1/channels/${channelId}`,
    headers: { cookie },
    payload: { audience: 'registered' },
  });

  return { id, cookie, channelId, videoId };
}

beforeAll(async () => {
  app = await createTestApp();

  // Sonde: misst GENAU das, was services/media.ts sieht — den ALS-Store im
  // Route-Handler — und stellt es req.user (von Fastify pro Request geführt)
  // gegenüber. Weicht beides ab, ist der Kontext geleakt.
  app.get<{ Params: { videoId: string } }>('/_probe/:videoId', async (req) => {
    // Async-Grenzen erzwingen, damit ein evtl. falsch gebundener Kontext auffällt
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 3)));
    const { currentViewer } = await import('../src/lib/requestContext.js');
    const { videoMediaUrl } = await import('../src/services/media.js');
    const videoId = req.params.videoId;
    const url = await videoMediaUrl(`videos/${videoId}/hls/master.m3u8`, videoId);
    return {
      reqUser: req.user?.id ?? null,
      alsViewer: currentViewer()?.id ?? null,
      url,
    };
  });

  // Hintergrund-Sonde: ein beim START (nicht in einem Request) geplanter Timer.
  // Er darf NIE einen Zuschauer sehen — sonst würden Hintergrund-Jobs signieren.
  {
    const { currentViewer } = await import('../src/lib/requestContext.js');
    bootTimer = setInterval(() => {
      bootSamples.push(currentViewer()?.id ?? null);
    }, 5);
  }

  // Sonde für in einem Request geplante, verzögerte Arbeit (fire-and-forget).
  app.get('/_defer', async (req) => {
    const { currentViewer } = await import('../src/lib/requestContext.js');
    setTimeout(() => {
      deferredSamples.push({ reqUser: req.user?.id ?? null, seen: currentViewer()?.id ?? null });
    }, 20);
    return { ok: true };
  });
  app.get('/_defer/results', async () => ({
    boot: bootSamples,
    deferred: deferredSamples,
  }));

  users.a = await makeUser('leak-a@test.de', 'AAA');
  users.b = await makeUser('leak-b@test.de', 'BBB');

  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
  // Wenige Sockets, damit Requests sich Verbindungen teilen MÜSSEN
  const maxSockets = Number(process.env.MT_LEAK_SOCKETS ?? '4');
  agent = new http.Agent({ keepAlive: true, maxSockets, maxFreeSockets: maxSockets });
});

afterAll(async () => {
  clearInterval(bootTimer);
  agent?.destroy();
  await app.close();
});

interface Res {
  status: number;
  body: string;
  socketId: number;
}

// Jedem TCP-Socket eine stabile Nummer geben → zeigt, wie viele Verbindungen
// sich die Requests wirklich geteilt haben (Keep-Alive-Beweis).
const socketIds = new WeakMap<object, number>();
let nextSocketId = 1;

function get(path: string, cookie?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    let socketId = 0;
    const req = http.request(
      `${baseUrl}${path}`,
      { agent, headers: cookie ? { cookie } : {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            socketId,
          }),
        );
      },
    );
    req.on('socket', (s) => {
      let id = socketIds.get(s);
      if (id === undefined) {
        id = nextSocketId++;
        socketIds.set(s, id);
      }
      socketId = id;
    });
    req.on('error', reject);
    req.end();
  });
}

/** userId aus "…?t=1.<exp36>.m.<userId>.<sig>" ziehen (Feld 4 nach Split auf '.') */
function tokenUser(url: string | null | undefined): string | null {
  if (!url) return null;
  const q = url.indexOf('?t=');
  if (q < 0) return null;
  const parts = url.slice(q + 3).split('.');
  return parts.length === 5 ? parts[3]! : null;
}

describe('Zuschauerkontext unter echter HTTP-Last (Keep-Alive, gemischte Nutzer)', () => {
  it('signiert nie für den falschen Nutzer und nie für Gäste', async () => {
    const ROUNDS = 120; // 120 * 3 = 360 Requests
    const plan: { who: 'a' | 'b' | 'guest'; target: 'a' | 'b' }[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      plan.push({ who: 'a', target: i % 2 === 0 ? 'a' : 'b' });
      plan.push({ who: 'b', target: i % 2 === 0 ? 'b' : 'a' });
      plan.push({ who: 'guest', target: i % 2 === 0 ? 'a' : 'b' });
    }

    const counters = {
      total: 0,
      ok: 0,
      signedCorrect: 0,
      signedWrongUser: 0,
      guestSigned: 0,
      guestUnsigned: 0,
      alsMismatch: 0,
      unsignedForLoggedIn: 0,
      httpErrors: 0,
    };
    const sockets = new Set<number>();
    const wrongSamples: string[] = [];

    const results = await Promise.all(
      plan.map(async (p) => {
        const cookie = p.who === 'guest' ? undefined : users[p.who].cookie;
        const expectedUser = p.who === 'guest' ? null : users[p.who].id;
        const res = await get(`/_probe/${users[p.target].videoId}`, cookie);
        return { p, res, expectedUser };
      }),
    );

    for (const { p, res, expectedUser } of results) {
      counters.total++;
      if (res.socketId) sockets.add(res.socketId);
      if (res.status !== 200) {
        counters.httpErrors++;
        continue;
      }
      counters.ok++;
      const body = JSON.parse(res.body) as {
        reqUser: string | null;
        alsViewer: string | null;
        url: string | null;
      };
      if (body.reqUser !== expectedUser) counters.httpErrors++;
      if (body.alsViewer !== body.reqUser) {
        counters.alsMismatch++;
        if (wrongSamples.length < 5)
          wrongSamples.push(
            `ALS-Mismatch: who=${p.who} reqUser=${body.reqUser} alsViewer=${body.alsViewer}`,
          );
      }
      const signed = tokenUser(body.url);
      if (p.who === 'guest') {
        if (signed) {
          counters.guestSigned++;
          if (wrongSamples.length < 5) wrongSamples.push(`Gast signiert als ${signed}: ${body.url}`);
        } else counters.guestUnsigned++;
      } else if (!signed) {
        counters.unsignedForLoggedIn++;
        if (wrongSamples.length < 5) wrongSamples.push(`unsigniert für ${p.who}: ${body.url}`);
      } else if (signed === expectedUser) counters.signedCorrect++;
      else {
        counters.signedWrongUser++;
        if (wrongSamples.length < 5)
          wrongSamples.push(`FALSCHER Nutzer: erwartet ${expectedUser}, signiert ${signed}`);
      }
    }


    expect(counters.signedWrongUser).toBe(0);
    expect(counters.guestSigned).toBe(0);
    expect(counters.alsMismatch).toBe(0);
    expect(counters.unsignedForLoggedIn).toBe(0);
    expect(counters.httpErrors).toBe(0);
    // Beweis, dass Keep-Alive wirklich Verbindungen teilte
    expect(sockets.size).toBeLessThan(counters.total / 4);
  }, 60_000);

  it('echte Route /api/v1/videos/:id unter gemischter Last', async () => {
    const ROUNDS = 100; // 100 * 3 = 300 Requests
    const plan: ('a' | 'b' | 'guest')[] = [];
    for (let i = 0; i < ROUNDS; i++) plan.push('a', 'b', 'guest');

    const counters = {
      total: 0,
      signedCorrect: 0,
      signedWrongUser: 0,
      unsigned: 0,
      guest404: 0,
      guestLeak: 0,
      other: 0,
    };
    const sockets = new Set<number>();
    const samples: string[] = [];

    const results = await Promise.all(
      plan.map(async (who, i) => {
        // Wechselnd das eigene und das fremde Video abrufen
        const target = i % 2 === 0 ? users.a.videoId : users.b.videoId;
        const cookie = who === 'guest' ? undefined : users[who].cookie;
        return { who, res: await get(`/api/v1/videos/${target}`, cookie) };
      }),
    );

    for (const { who, res } of results) {
      counters.total++;
      if (res.socketId) sockets.add(res.socketId);
      if (who === 'guest') {
        // Kanal audience=registered ⇒ Gast sieht das Video gar nicht
        if (res.status === 404) counters.guest404++;
        else {
          counters.guestLeak++;
          if (samples.length < 5) samples.push(`Gast status=${res.status} body=${res.body}`);
        }
        continue;
      }
      if (res.status !== 200) {
        counters.other++;
        if (samples.length < 5) samples.push(`status=${res.status} für ${who}`);
        continue;
      }
      const body = JSON.parse(res.body) as { hlsUrl: string | null; thumbnailUrl: string | null };
      const signedHls = tokenUser(body.hlsUrl);
      const signedThumb = tokenUser(body.thumbnailUrl);
      if (!signedHls || !signedThumb) {
        counters.unsigned++;
        if (samples.length < 5) samples.push(`unsigniert (${who}): ${body.hlsUrl}`);
      } else if (signedHls === users[who].id && signedThumb === users[who].id)
        counters.signedCorrect++;
      else {
        counters.signedWrongUser++;
        if (samples.length < 5)
          samples.push(`FALSCH: ${who}=${users[who].id} hls=${signedHls} thumb=${signedThumb}`);
      }
    }


    expect(counters.signedWrongUser).toBe(0);
    expect(counters.guestLeak).toBe(0);
    expect(counters.unsigned).toBe(0);
    expect(counters.other).toBe(0);
  }, 60_000);

  it('Hintergrund-/verzoegerte Arbeit: Boot-Timer sieht nie einen Zuschauer', async () => {
    // Requests von zwei Nutzern feuern, die verzoegerte Arbeit planen
    await Promise.all([
      ...Array.from({ length: 40 }, () => get('/_defer', users.a.cookie)),
      ...Array.from({ length: 40 }, () => get('/_defer', users.b.cookie)),
      ...Array.from({ length: 40 }, () => get('/_defer')),
    ]);
    await new Promise((r) => setTimeout(r, 200));
    const res = await get('/_defer/results');
    const data = JSON.parse(res.body) as {
      boot: (string | null)[];
      deferred: { reqUser: string | null; seen: string | null }[];
    };
    const bootNonNull = data.boot.filter((v) => v !== null);
    const deferMismatch = data.deferred.filter((d) => d.seen !== d.reqUser);
    // Beim Start geplante Arbeit (BullMQ-Worker, Scheduler) MUSS zuschauerfrei bleiben
    expect(bootNonNull.length).toBe(0);
    // In einem Request geplante Arbeit erbt dessen Zuschauer — und NUR dessen
    expect(deferMismatch.length).toBe(0);
  }, 60_000);

  it('Hintergrund-Kontext bleibt fail-closed und runWithoutViewer funktioniert', async () => {
    const { currentViewer, runWithoutViewer } = await import('../src/lib/requestContext.js');
    const { videoMediaUrl } = await import('../src/services/media.js');
    // Außerhalb jedes Requests (Testprozess = Hintergrund-Job-Analogon)
    expect(currentViewer()).toBeNull();
    const url = await videoMediaUrl(
      `videos/${users.a.videoId}/hls/master.m3u8`,
      users.a.videoId,
    );
    expect(url).not.toContain('?t=');

    // runWithoutViewer schirmt auch dann ab, wenn ein Zuschauer aktiv wäre
    const inner = runWithoutViewer(() => currentViewer());
    expect(inner).toBeNull();

    // oEmbed (nutzt runWithoutViewer) darf nie signieren
    const oe = await get(
      `/api/v1/oembed?url=${encodeURIComponent(`http://localhost/watch/${users.a.videoId}`)}`,
    );
    expect(oe.body).not.toContain('?t=');
  });
});
