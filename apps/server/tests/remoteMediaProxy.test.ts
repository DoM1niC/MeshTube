// Föderierte Medien über die eigene Instanz ausliefern.
//
// Auslöser war peertube.heise.de: Der Server schickt
// `Access-Control-Allow-Origin` ZWEIMAL (nginx + Objektspeicher). Für den
// Browser ist `*, *` ungültig — hls.js bekommt die Antwort nie zu sehen, das
// Video bleibt schwarz, während dieselbe URL per curl tadellos funktioniert.
// Deshalb prüfen die Tests hier genau diese Kopfzeilen-Bewertung, die
// Umschreibung der Playlists und die Riegel des Proxys (Signatur, SSRF,
// Abschaltbarkeit).

import type { FastifyInstance } from 'fastify';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

const ORIGIN = 'http://localhost:5173';

const MASTER = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-STREAM-INF:BANDWIDTH=816259,RESOLUTION=720x1280',
  '720.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1846401,RESOLUTION=1080x1920',
  'https://cdn.example.test/hls/1080.m3u8',
  '',
].join('\n');

const VARIANT = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-MAP:URI="seg.mp4",BYTERANGE="1377@0"',
  '#EXTINF:4.920000,',
  '#EXT-X-BYTERANGE:533035@1377',
  'seg.mp4',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

const SEGMENT = Buffer.alloc(4096, 7);

let app: FastifyInstance;
let mock: Server;
let mockUrl: string;
let cookie: string;
let secondCookie: string;
/** Zählt Abrufe je Pfad — belegt, dass der Proxy wirklich zur Quelle geht. */
const hits = new Map<string, number>();

function startMock(): Promise<void> {
  mock = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]!;
    hits.set(path, (hits.get(path) ?? 0) + 1);

    // /broken = die kaputte Instanz (CORS-Header doppelt, nginx + Objektspeicher),
    // /naked = Instanz ganz ohne CORS-Header, alles andere ist gesund
    const headers: Record<string, string | string[]> = path.startsWith('/broken')
      ? { 'access-control-allow-origin': ['*', '*'] }
      : path.startsWith('/naked')
        ? {}
        : { 'access-control-allow-origin': '*' };

    if (path.endsWith('master.m3u8')) {
      res.writeHead(200, { ...headers, 'content-type': 'application/x-mpegURL' });
      res.end(MASTER);
      return;
    }
    if (path.endsWith('720.m3u8')) {
      res.writeHead(200, { ...headers, 'content-type': 'application/x-mpegURL' });
      res.end(VARIANT);
      return;
    }
    if (path.endsWith('seg.mp4')) {
      const range = req.headers.range;
      if (typeof range === 'string') {
        const match = /bytes=(\d+)-(\d+)?/.exec(range);
        const start = Number(match?.[1] ?? 0);
        const end = Number(match?.[2] ?? SEGMENT.length - 1);
        res.writeHead(206, {
          ...headers,
          'content-type': 'video/mp4',
          'content-range': `bytes ${start}-${end}/${SEGMENT.length}`,
          'accept-ranges': 'bytes',
        });
        res.end(SEGMENT.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, { ...headers, 'content-type': 'video/mp4' });
      res.end(SEGMENT);
      return;
    }
    if (path.endsWith('.html')) {
      res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' });
      res.end('<script>alert(document.cookie)</script>');
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
}

/** Legt Actor + Remote-Video an (kein echter Föderationsverkehr nötig). */
async function seedRemoteVideo(hlsUrl: string): Promise<string> {
  const { db } = await import('../src/db/index.js');
  const { remoteActors, remoteVideos } = await import('../src/db/schema.js');
  const { uuidv7 } = await import('uuidv7');
  const actorId = uuidv7();
  const videoId = uuidv7();
  const host = new URL(hlsUrl).host;
  await db.insert(remoteActors).values({
    id: actorId,
    uri: `${mockUrl}/actor/${actorId}`,
    type: 'Group',
    handle: `kanal@${host}`,
    domain: host,
    name: 'Fremdkanal',
    inboxUrl: `${mockUrl}/inbox`,
    createdAt: Date.now(),
  });
  await db.insert(remoteVideos).values({
    id: videoId,
    remoteActorId: actorId,
    uri: `${mockUrl}/videos/${videoId}`,
    title: 'Föderiertes Video',
    hlsUrl,
    watchUrl: `${mockUrl}/w/${videoId}`,
    publishedAt: Date.now(),
    createdAt: Date.now(),
  });
  return videoId;
}

/** Host-Politik direkt setzen und den Prozess-Cache neu einlesen. */
async function setHostPolicy(
  host: string,
  patch: {
    mode?: 'auto' | 'always' | 'never';
    corsOk?: boolean | null;
    sampleUrl?: string;
    failures?: number;
  },
): Promise<void> {
  const { db } = await import('../src/db/index.js');
  const { remoteMediaHosts } = await import('../src/db/schema.js');
  const svc = await import('../src/services/remoteMediaHosts.js');
  const now = Date.now();
  await db
    .insert(remoteMediaHosts)
    .values({
      host,
      mode: patch.mode ?? 'auto',
      corsOk: patch.corsOk ?? null,
      checkedAt: now,
      sampleUrl: patch.sampleUrl ?? null,
      failures: patch.failures ?? 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: remoteMediaHosts.host,
      set: { ...patch, checkedAt: now, updatedAt: now },
    });
  svc.clearRemoteMediaHostCache();
  await svc.loadRemoteMediaHosts();
}

async function remoteVideoDto(id: string): Promise<{
  hlsUrl: string | null;
  hlsFallbackUrl: string | null;
}> {
  const res = await app.inject({ method: 'GET', url: `/api/v1/subscriptions/remote-videos/${id}` });
  expect(res.statusCode).toBe(200);
  return res.json() as { hlsUrl: string | null; hlsFallbackUrl: string | null };
}

async function register(email: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: 'passwort123', displayName: email.split('@')[0] },
  });
  return extractSessionCookie(res.headers['set-cookie']);
}

beforeAll(async () => {
  app = await createTestApp();
  cookie = await register('melder@test.local');
  secondCookie = await register('zweiter@test.local');
  await startMock();
  const address = mock.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  mockUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await app.close();
  mock.close();
});

describe('CORS-Bewertung', () => {
  it('erkennt den doppelten Access-Control-Allow-Origin als kaputt', async () => {
    const { judgeCorsHeaders } = await import('../src/services/remoteMediaHosts.js');
    // Genau der Heise-Fall: zweimal gesendet. Node fasst das zu "*, *" zusammen,
    // die Rohliste zeigt beide Vorkommen — beide Wege müssen greifen.
    expect(judgeCorsHeaders({ 'access-control-allow-origin': '*, *' }, ORIGIN)).toEqual({
      corsOk: false,
      reason: 'duplicate-header',
    });
    expect(
      judgeCorsHeaders({ 'access-control-allow-origin': '*' }, ORIGIN, [
        'Access-Control-Allow-Origin',
        '*',
        'Access-Control-Allow-Origin',
        '*',
      ]),
    ).toEqual({ corsOk: false, reason: 'duplicate-header' });
  });

  it('akzeptiert Wildcard und den eigenen Origin, lehnt fremde ab', async () => {
    const { judgeCorsHeaders } = await import('../src/services/remoteMediaHosts.js');
    expect(judgeCorsHeaders({ 'access-control-allow-origin': '*' }, ORIGIN).corsOk).toBe(true);
    expect(judgeCorsHeaders({ 'access-control-allow-origin': ORIGIN }, ORIGIN).corsOk).toBe(true);
    expect(
      judgeCorsHeaders({ 'access-control-allow-origin': 'https://fremd.test' }, ORIGIN).reason,
    ).toBe('origin-mismatch');
    expect(judgeCorsHeaders({}, ORIGIN).reason).toBe('missing-header');
  });

  it('probt eine echte Gegenstelle: doppelt = kaputt, einfach = in Ordnung', async () => {
    const { probeCors } = await import('../src/services/remoteMediaHosts.js');
    expect(await probeCors(`${mockUrl}/broken/master.m3u8`)).toEqual({
      corsOk: false,
      reason: 'duplicate-header',
    });
    expect((await probeCors(`${mockUrl}/ok/master.m3u8`)).corsOk).toBe(true);
    expect((await probeCors(`${mockUrl}/naked/master.m3u8`)).reason).toBe('missing-header');
    // Unerreichbar ⇒ kein Urteil (nicht „kaputt"), sonst würde ein kurzer
    // Aussetzer eine gesunde Instanz dauerhaft auf den Proxy zwingen
    expect(await probeCors(`${mockUrl}/gibt-es-nicht.m3u8`)).toEqual({
      corsOk: null,
      reason: 'unreachable',
    });
  });
});

describe('Auslieferung föderierter Videos', () => {
  it('liefert die fremde URL direkt, solange nichts dagegen spricht', async () => {
    const id = await seedRemoteVideo(`${mockUrl}/ok/master.m3u8`);
    await setHostPolicy(new URL(mockUrl).host, { corsOk: true });
    const dto = await remoteVideoDto(id);
    expect(dto.hlsUrl).toBe(`${mockUrl}/ok/master.m3u8`);
    // …bietet aber die Ausweichquelle an, falls der Browser doch scheitert
    expect(dto.hlsFallbackUrl).toContain('/api/v1/remote-media/hls');
  });

  it('schaltet auf den Proxy um, sobald der Host als kaputt bekannt ist', async () => {
    const id = await seedRemoteVideo(`${mockUrl}/broken/master.m3u8`);
    await setHostPolicy(new URL(mockUrl).host, { corsOk: false });
    const dto = await remoteVideoDto(id);
    expect(dto.hlsUrl).toContain('/api/v1/remote-media/hls');
    // Zurück auf die kaputte Quelle wäre sinnlos
    expect(dto.hlsFallbackUrl).toBeNull();
  });

  it('respektiert „nie weiterleiten" — weder Quelle noch Ausweichquelle proxyt', async () => {
    const id = await seedRemoteVideo(`${mockUrl}/broken/master.m3u8`);
    await setHostPolicy(new URL(mockUrl).host, { corsOk: false, mode: 'never' });
    const dto = await remoteVideoDto(id);
    expect(dto.hlsUrl).toBe(`${mockUrl}/broken/master.m3u8`);
    expect(dto.hlsFallbackUrl).toBeNull();
  });

  it('proxyt bei „immer" auch eine völlig gesunde Instanz', async () => {
    const id = await seedRemoteVideo(`${mockUrl}/ok/master.m3u8`);
    await setHostPolicy(new URL(mockUrl).host, { corsOk: true, mode: 'always' });
    expect((await remoteVideoDto(id)).hlsUrl).toContain('/api/v1/remote-media/hls');
  });
});

describe('Proxy-Route', () => {
  it('schreibt Playlists um — relative UND absolute URIs', async () => {
    const { proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    await setHostPolicy(new URL(mockUrl).host, { corsOk: false });
    const res = await app.inject({
      method: 'GET',
      url: proxyMediaUrl(`${mockUrl}/broken/master.m3u8`),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    const lines = res.body.split('\n').filter((l) => l && !l.startsWith('#'));
    expect(lines).toHaveLength(2);
    // Beide Varianten laufen jetzt über uns — auch die auf fremder CDN-Domain,
    // denn genau dort liegt bei PeerTube oft das eigentliche Problem
    for (const line of lines) expect(line.startsWith('/api/v1/remote-media/hls?')).toBe(true);
  });

  it('reicht Segmente inklusive Byte-Range durch', async () => {
    const { proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    const res = await app.inject({
      method: 'GET',
      url: proxyMediaUrl(`${mockUrl}/broken/seg.mp4`, 2),
      headers: { range: 'bytes=0-99' },
    });
    // Ohne 206 + content-range spult der Player bei EXT-X-BYTERANGE ins Leere
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 0-99/${SEGMENT.length}`);
    expect(res.rawPayload).toHaveLength(100);
  });

  it('liefert fremdes HTML niemals als HTML aus', async () => {
    const { proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    await setHostPolicy(new URL(mockUrl).host, { corsOk: false, mode: 'auto' });
    const res = await app.inject({
      method: 'GET',
      // Die Ziel-URL stammt aus einer FREMDEN Playlist — zeigt sie auf HTML,
      // liefe fremdes Skript sonst auf unserem Origin (Sitzungsdiebstahl)
      url: proxyMediaUrl(`${mockUrl}/broken/evil.html`, 2),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('behält echte Medien-Inhaltstypen bei', async () => {
    const { proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    const res = await app.inject({
      method: 'GET',
      url: proxyMediaUrl(`${mockUrl}/broken/seg.mp4`, 2),
    });
    expect(res.headers['content-type']).toBe('video/mp4');
  });

  it('lehnt fremde, manipulierte und abgelaufene Signaturen ab', async () => {
    const { proxyMediaUrl, currentProxyExp } = await import('../src/lib/remoteMediaProxy.js');
    const url = proxyMediaUrl(`${mockUrl}/broken/master.m3u8`);

    // Signatur verbogen
    const tampered = url.replace(/&s=.{4}/, '&s=AAAA');
    expect((await app.inject({ method: 'GET', url: tampered })).statusCode).toBe(404);

    // Ziel-URL ausgetauscht, Signatur behalten ⇒ der Proxy ist kein offener Proxy
    const foreign = Buffer.from('http://example.test/beliebig.m3u8', 'utf8').toString('base64url');
    const swapped = url.replace(/u=[^&]+/, `u=${foreign}`);
    expect((await app.inject({ method: 'GET', url: swapped })).statusCode).toBe(404);

    // Abgelaufen
    const expiredExp = currentProxyExp(Date.now() - 40 * 3600 * 1000);
    const expired = url.replace(/e=[^&]+/, `e=${expiredExp.toString(36)}`);
    expect((await app.inject({ method: 'GET', url: expired })).statusCode).toBe(404);

    // Ohne Parameter
    expect((await app.inject({ method: 'GET', url: '/api/v1/remote-media/hls' })).statusCode).toBe(
      404,
    );
  });

  it('folgt keiner Playlist aus dem Ursprungs-Host heraus', async () => {
    const { isRelatedHost, proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    await setHostPolicy(new URL(mockUrl).host, { corsOk: false, mode: 'auto' });
    // Eine fremde Instanz kontrolliert ihre Playlists. Ohne Ursprungs-Bindung
    // wäre eine Zeile `https://opfer.example/4gb.iso` genug, um unsere Leitung
    // als Downloadbeschleuniger für Dritte zu benutzen.
    const url = proxyMediaUrl('https://opfer.example/4gb.iso', 2, new URL(mockUrl).host);
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);

    // Subdomains desselben Ursprungs bleiben erlaubt (Objektspeicher-Setups)
    expect(isRelatedHost('media.peertube.test', 'peertube.test')).toBe(true);
    expect(isRelatedHost('peertube.test', 'media.peertube.test')).toBe(true);
    expect(isRelatedHost('boese.test', 'peertube.test')).toBe(false);
  });

  it('liefert nichts mehr aus, sobald die Domain gesperrt ist', async () => {
    const { proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    const settings = await import('../src/services/settings.js');
    const host = new URL(mockUrl).host;
    await setHostPolicy(host, { corsOk: false, mode: 'auto' });
    const url = proxyMediaUrl(`${mockUrl}/broken/master.m3u8`);
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);

    // Eine Moderationssperre, die ausgerechnet über die eigene Adresse
    // weiterstreamt, wäre wertlos
    await settings.updateSettings({ federationBlockedDomains: [host.split(':')[0]!] });
    try {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    } finally {
      await settings.updateSettings({ federationBlockedDomains: [] });
    }

    await settings.updateSettings({ federationEnabled: false });
    try {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    } finally {
      await settings.updateSettings({ federationEnabled: true });
    }
  });

  it('speichert Fehlerantworten der Gegenseite nicht zwischen', async () => {
    const { proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    await setHostPolicy(new URL(mockUrl).host, { corsOk: false, mode: 'auto' });
    // Ein kurzes 503 der Quelle eine Stunde lang festzuhalten hieße: Der Player
    // liest den Fehler auch dann noch aus dem Browser-Cache, wenn längst wieder
    // alles läuft.
    const res = await app.inject({
      method: 'GET',
      url: proxyMediaUrl(`${mockUrl}/broken/fehlt.mp4`, 2),
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('verweigert den Dienst, wenn der Host auf „nie" steht', async () => {
    const { proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    const url = proxyMediaUrl(`${mockUrl}/broken/master.m3u8`);
    await setHostPolicy(new URL(mockUrl).host, { mode: 'never' });
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    await setHostPolicy(new URL(mockUrl).host, { mode: 'auto', corsOk: false });
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
  });

  it('verweigert den Dienst, solange der Instanz-Schalter aus ist', async () => {
    const { proxyMediaUrl } = await import('../src/lib/remoteMediaProxy.js');
    const settings = await import('../src/services/settings.js');
    const url = proxyMediaUrl(`${mockUrl}/broken/master.m3u8`);
    await settings.updateSettings({ remoteMediaProxyEnabled: false });
    try {
      // Bereits ausgelieferte Signaturen bleiben Stunden gültig — der Schalter
      // muss deshalb bei JEDEM Abruf greifen, nicht erst beim nächsten Feed
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    } finally {
      await settings.updateSettings({ remoteMediaProxyEnabled: true });
    }
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
  });
});

describe('Meldungen aus dem Player', () => {
  it('nimmt die Meldung an, prüft selbst nach und schaltet um', async () => {
    const svc = await import('../src/services/remoteMediaHosts.js');
    const id = await seedRemoteVideo(`${mockUrl}/broken/master.m3u8`);
    await setHostPolicy(new URL(mockUrl).host, { corsOk: true, mode: 'auto' });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/remote-media/report',
      headers: { cookie },
      payload: { videoId: id },
    });
    expect(res.statusCode).toBe(204);

    // Die Nachprüfung läuft im Hintergrund; ihr Befund zählt, nicht die Meldung
    await new Promise((r) => setTimeout(r, 300));
    const hosts = await svc.listRemoteMediaHosts();
    const entry = hosts.find((h) => h.host === new URL(mockUrl).host);
    expect(entry?.corsOk).toBe(false);
    expect(entry?.proxied).toBe(true);
  });

  it('weist anonyme Meldungen ab', async () => {
    const id = await seedRemoteVideo(`${mockUrl}/ok/master.m3u8`);
    // Sonst genügte eine Schleife, um jede gesunde Instanz dauerhaft über
    // unsere Leitung zu zwingen — die Meldung kostet UNSERE Bandbreite.
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/remote-media/report',
      payload: { videoId: id },
    });
    expect(res.statusCode).toBe(401);
  });

  it('zählt pro Nutzer, nicht pro Anfrage', async () => {
    const svc = await import('../src/services/remoteMediaHosts.js');
    const id = await seedRemoteVideo(`${mockUrl}/ok/master.m3u8`);
    const host = new URL(mockUrl).host;
    await setHostPolicy(host, { corsOk: true, mode: 'auto', failures: 0 });

    const report = async (who: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/remote-media/report',
        headers: { cookie: who },
        payload: { videoId: id },
      });

    // Fünf Meldungen desselben Nutzers bleiben EINE Stimme
    for (let i = 0; i < 5; i++) expect((await report(cookie)).statusCode).toBe(204);
    await new Promise((r) => setTimeout(r, 200));
    let entry = (await svc.listRemoteMediaHosts()).find((h) => h.host === host);
    expect(entry?.failures).toBe(1);

    // Ein zweiter Nutzer ist eine zweite Stimme
    expect((await report(secondCookie)).statusCode).toBe(204);
    await new Promise((r) => setTimeout(r, 200));
    entry = (await svc.listRemoteMediaHosts()).find((h) => h.host === host);
    expect(entry?.failures).toBe(2);
    // Zwei Stimmen reichen noch nicht (REPORTS_UNTIL_PROXY = 3)
    expect(entry?.proxied).toBe(false);
  });

  it('ignoriert Meldungen zu unbekannten Videos', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/remote-media/report',
      headers: { cookie },
      payload: { videoId: 'gibt-es-nicht' },
    });
    expect(res.statusCode).toBe(204);
  });
});

describe('SSRF-Riegel', () => {
  it('lässt nur öffentliche http(s)-Ziele durch', async () => {
    const { checkTarget } = await import('../src/lib/remoteMediaProxy.js');
    const strict = { allowPrivate: false };
    expect((await checkTarget('http://127.0.0.1:8080/x.m3u8', strict)).reason).toBe('private');
    expect((await checkTarget('http://169.254.169.254/latest/meta-data', strict)).reason).toBe(
      'private',
    );
    expect((await checkTarget('http://10.0.0.5/x', strict)).reason).toBe('private');
    expect((await checkTarget('http://[::1]/x', strict)).reason).toBe('private');
    expect((await checkTarget('file:///etc/passwd', strict)).reason).toBe('scheme');
    expect((await checkTarget('https://user:pw@example.test/x', strict)).reason).toBe(
      'credentials',
    );
    expect((await checkTarget('https://93.184.216.34/x.m3u8', strict)).ok).toBe(true);
  });

  it('durchschaut IPv6-Schreibweisen, die auf private IPv4-Adressen zeigen', async () => {
    const { isPrivateAddress } = await import('../src/lib/remoteMediaProxy.js');
    // Der URL-Parser normalisiert [::ffff:127.0.0.1] zu [::ffff:7f00:1] — eine
    // Prüfung auf die punktierte Schreibweise liefe komplett ins Leere und
    // machte Loopback zu einem „öffentlichen" Ziel.
    expect(isPrivateAddress('::ffff:7f00:1')).toBe(true); // 127.0.0.1
    expect(isPrivateAddress('::ffff:a9fe:a9fe')).toBe(true); // 169.254.169.254
    expect(isPrivateAddress('::ffff:a00:5')).toBe(true); // 10.0.0.5
    expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true); // punktiert ebenso
    expect(isPrivateAddress('64:ff9b::7f00:1')).toBe(true); // NAT64
    expect(isPrivateAddress('2002:7f00:1::')).toBe(true); // 6to4 auf Loopback
    expect(isPrivateAddress('::1')).toBe(true);
    expect(isPrivateAddress('fd00::1')).toBe(true);
    expect(isPrivateAddress('fe80::1')).toBe(true);
    expect(isPrivateAddress('ff02::1')).toBe(true);
    expect(isPrivateAddress('kein-ip')).toBe(true); // unparsbar ⇒ fail-closed
    // …und lässt echtes Global Unicast durch
    expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateAddress('2a00:1450:4001:800::200e')).toBe(false);
  });

  it('weist IPv6-Literale auf Loopback auch über checkTarget ab', async () => {
    const { checkTarget } = await import('../src/lib/remoteMediaProxy.js');
    const strict = { allowPrivate: false };
    // So kommt es real an: der URL-Parser hat die Adresse schon umgeschrieben
    expect(new URL('http://[::ffff:127.0.0.1]/x').hostname).toBe('[::ffff:7f00:1]');
    expect((await checkTarget('http://[::ffff:127.0.0.1]/x.m3u8', strict)).reason).toBe('private');
    expect((await checkTarget('http://[::ffff:169.254.169.254]/meta', strict)).reason).toBe(
      'private',
    );
  });

  it('erlaubt private Ziele nur außerhalb der Produktion', async () => {
    const { allowPrivateTargets, checkTarget } = await import('../src/lib/remoteMediaProxy.js');
    // Im Test lauschen die Gegenstellen auf 127.0.0.1 — ohne diese Ausnahme
    // wäre der Proxy hier nicht testbar (und im Dev nicht benutzbar)
    expect(allowPrivateTargets()).toBe(true);
    expect((await checkTarget('http://127.0.0.1:9/x')).ok).toBe(true);
  });
});

describe('Playlist-Umschreibung', () => {
  it('macht relative URIs absolut und lässt data:-URIs in Ruhe', async () => {
    const { rewriteRemotePlaylist } = await import('../src/lib/remoteMediaProxy.js');
    const playlist = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXT-X-MAP:URI="init.mp4",BYTERANGE="1377@0"',
      '#EXT-X-MEDIA:TYPE=AUDIO,URI="data:application/x-mpegurl;base64,QQ=="',
      '#EXTINF:4.0,',
      '../seg/0001.ts',
      '',
    ].join('\n');
    const out = rewriteRemotePlaylist(playlist, 'https://quelle.test/hls/720/index.m3u8', 1);

    expect(out).toContain('#EXT-X-KEY:METHOD=AES-128,URI="/api/v1/remote-media/hls?');
    expect(out).toContain('#EXT-X-MAP:URI="/api/v1/remote-media/hls?');
    // data: bleibt unangetastet — sonst zerbricht die eingebettete Nutzlast
    expect(out).toContain('URI="data:application/x-mpegurl;base64,QQ=="');
    // Der Segmentpfad wurde gegen die PLAYLIST-URL aufgelöst (../ beachtet)
    const segLine = out
      .split('\n')
      .find((l) => l.startsWith('/api/v1/remote-media/hls') && !l.includes('URI='))!;
    const encoded = new URLSearchParams(segLine.split('?')[1]).get('u')!;
    expect(Buffer.from(encoded, 'base64url').toString('utf8')).toBe(
      'https://quelle.test/hls/seg/0001.ts',
    );
    expect(out.endsWith('\n')).toBe(true);
  });

  it('bricht die Kette nach drei Ebenen ab (Schutz vor Playlist-Schleifen)', async () => {
    const { MAX_PLAYLIST_DEPTH, proxyMediaUrl, verifyProxyTarget } =
      await import('../src/lib/remoteMediaProxy.js');
    const url = proxyMediaUrl('https://quelle.test/a.m3u8', MAX_PLAYLIST_DEPTH);
    const query = Object.fromEntries(new URLSearchParams(url.split('?')[1]));
    expect(verifyProxyTarget(query)?.depth).toBe(MAX_PLAYLIST_DEPTH);
    // Eine Ebene tiefer signieren wir gar nicht erst
    const tooDeep = proxyMediaUrl('https://quelle.test/a.m3u8', MAX_PLAYLIST_DEPTH + 1);
    const deepQuery = Object.fromEntries(new URLSearchParams(tooDeep.split('?')[1]));
    expect(verifyProxyTarget(deepQuery)).toBeNull();
  });
});
