import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Der Schnitt-Rechner gehört dem Runner (eigenes Paket, eigenes rootDir) — zur
// Laufzeit geladen, hier nur so weit beschrieben, wie die Tests ihn brauchen.
interface Chunk {
  start: number;
  end: number;
  speechStart: number;
  speechEnd: number;
  speech: [number, number][];
}
interface Cue {
  start: number;
  end: number;
  text: string;
}
interface Segments {
  FRAME_SEC: number;
  findPauses(frames: number[]): [number, number][];
  planChunks(frames: number[], pauses?: [number, number][]): Chunk[];
  cuesForChunk(text: string, speech: [number, number][]): Cue[];
  cuesToVtt(cues: Cue[]): string;
}
const segmentsPath = new URL('../../runner/src/segments.ts', import.meta.url).href;
const { cuesForChunk, cuesToVtt, findPauses, FRAME_SEC, planChunks } = (await import(
  segmentsPath
)) as Segments;

let app: FastifyInstance;
let adminCookie: string;
let otherCookie: string;
let runnerToken: string;
let channelId: string;

// Attrappe eines OpenAI-kompatiblen Servers: hält fest, was ankommt, und
// antwortet, was der jeweilige Test vorgibt.
let fake: Server;
let fakeUrl: string;
const seen: { path: string; auth: string | undefined; body: Record<string, unknown> }[] = [];
let answer: (body: Record<string, unknown>) => { status?: number; content: string };

const VTT = `WEBVTT

00:00:00.000 --> 00:00:04.000
Hallo und willkommen zu diesem Video.

00:00:04.000 --> 00:00:09.000
Heute bauen wir einen kleinen Server auf.

00:02:00.000 --> 00:02:05.000
Danach sichern wir ihn ab.
`;

async function createReadyVideo(title: string, durationSeconds = 240): Promise<string> {
  const draft = await app.inject({
    method: 'POST',
    url: '/api/v1/videos',
    headers: { cookie: adminCookie },
    payload: { channelId, filename: `${title}.mp4`, title },
  });
  const id = draft.json().id as string;
  const { markUploadComplete } = await import('../src/services/videos.js');
  await markUploadComplete(id, `videos/${id}/original.mp4`);
  const { db } = await import('../src/db/index.js');
  const { videos } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  await db.update(videos).set({ status: 'ready', durationSeconds }).where(eq(videos.id, id));
  return id;
}

async function putCaption(videoId: string, lang: string, vtt = VTT) {
  const res = await app.inject({
    method: 'PUT',
    url: `/api/v1/videos/${videoId}/captions/${lang}`,
    headers: { cookie: adminCookie, 'content-type': 'text/vtt' },
    payload: vtt,
  });
  expect(res.statusCode).toBe(200);
}

async function patchSettings(patch: Record<string, unknown>) {
  return app.inject({
    method: 'PATCH',
    url: '/api/v1/admin/settings',
    headers: { cookie: adminCookie },
    payload: patch,
  });
}

beforeAll(async () => {
  fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += String(chunk)));
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: 'sprachmodell' }] }));
        return;
      }
      const out = answer(body);
      res.statusCode = out.status ?? 200;
      res.end(
        out.status && out.status >= 400
          ? JSON.stringify({ error: { message: out.content } })
          : JSON.stringify({ choices: [{ message: { role: 'assistant', content: out.content } }] }),
      );
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;

  app = await createTestApp();
  const admin = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'admin@test.de', password: 'passwort123', displayName: 'Admin' },
  });
  adminCookie = extractSessionCookie(admin.headers['set-cookie']);
  const other = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'other@test.de', password: 'passwort123', displayName: 'Other' },
  });
  otherCookie = extractSessionCookie(other.headers['set-cookie']);
  const mine = await app.inject({
    method: 'GET',
    url: '/api/v1/channels/mine',
    headers: { cookie: adminCookie },
  });
  channelId = mine.json()[0].id;
  const runner = await app.inject({
    method: 'POST',
    url: '/api/v1/admin/runners',
    headers: { cookie: adminCookie },
    payload: { name: 'ki-runner' },
  });
  runnerToken = runner.json().token;
});

afterAll(async () => {
  await app.close();
  await new Promise((resolve) => fake.close(resolve));
});

describe('KI-Server: Einstellungen', () => {
  it('ist ohne Einrichtung aus — Studio-Funktionen antworten 409', async () => {
    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(config.json().ai).toBe(false);
    const videoId = await createReadyVideo('Ohne KI');
    await putCaption(videoId, 'de');
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/ai/suggest`,
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('AI_DISABLED');
  });

  it('lässt sich nicht ohne Adresse einschalten', async () => {
    const res = await patchSettings({ aiEnabled: true });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('AI_INCOMPLETE');
  });

  it('speichert den Schlüssel verschlüsselt und gibt ihn nie heraus', async () => {
    const res = await patchSettings({
      aiEnabled: true,
      aiApiUrl: fakeUrl,
      aiApiKey: 'gk-geheim',
      aiChatModel: 'sprachmodell',
      aiTranscribeModel: 'erkenner',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().aiApiKey).toBeUndefined();
    expect(res.json().aiApiKeySet).toBe(true);
    expect(JSON.stringify(res.json())).not.toContain('gk-geheim');

    const { db } = await import('../src/db/index.js');
    const { instanceSettings } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const row = await db
      .select()
      .from(instanceSettings)
      .where(eq(instanceSettings.key, 'aiApiKey'))
      .get();
    expect(row!.value).not.toContain('gk-geheim');

    // leerer Schlüssel im Patch = unverändert
    await patchSettings({ aiApiKey: '' });
    const { getSettings } = await import('../src/services/settings.js');
    expect((await getSettings()).aiApiKey).toBe('gk-geheim');

    const config = await app.inject({ method: 'GET', url: '/api/v1/instance/config' });
    expect(config.json().ai).toBe(true);
  });

  it('prüft die Verbindung mit dem gespeicherten Schlüssel', async () => {
    answer = () => ({ content: 'ok' });
    seen.length = 0;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/settings/test-ai',
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().models).toEqual(['sprachmodell']);
    expect(res.json().chatMs).toBeTypeOf('number');
    expect(seen.map((s) => s.path)).toEqual(['/v1/models', '/v1/chat/completions']);
    expect(seen.every((s) => s.auth === 'Bearer gk-geheim')).toBe(true);
  });

  it('gibt dem Runner die Spracherkennung mit dem Untertitel-Job mit', async () => {
    const videoId = await createReadyVideo('Mit Erkennung');
    const { db } = await import('../src/db/index.js');
    const { transcodeJobs } = await import('../src/db/schema.js');
    await db.delete(transcodeJobs);

    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/captions/auto`,
      headers: { cookie: adminCookie },
      payload: { lang: 'de' },
    });
    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: { authorization: `Bearer ${runnerToken}` },
    });
    expect(claim.json().job.type).toBe('caption');
    expect(claim.json().job.asr).toEqual({ url: fakeUrl, apiKey: 'gk-geheim', model: 'erkenner' });
    await db.delete(transcodeJobs);
  });
});

describe('KI-Server: Vorschläge', () => {
  it('liefert geprüfte Vorschläge aus den Untertiteln', async () => {
    const videoId = await createReadyVideo('IMG_4711');
    await putCaption(videoId, 'de');
    seen.length = 0;
    answer = () => ({
      content:
        'Hier ist das JSON:\n```json\n' +
        JSON.stringify({
          title: '  Kleinen Server aufbauen und absichern ',
          description: 'Wir bauen einen Server auf und sichern ihn ab.',
          tags: ['#Server', 'Sicherheit', 'server', 'x'.repeat(40)],
          chapters: [
            { time: '0:00', title: 'Einleitung' },
            { time: '2:00', title: 'Absichern' },
            { time: '1:00', title: 'Rückwärts' },
            { time: '9:00', title: 'Hinter dem Ende' },
          ],
        }) +
        '\n```',
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/ai/suggest`,
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      title: 'Kleinen Server aufbauen und absichern',
      description: 'Wir bauen einen Server auf und sichern ihn ab.',
      tags: ['server', 'sicherheit'],
      chapters: [
        { seconds: 0, title: 'Einleitung' },
        { seconds: 120, title: 'Absichern' },
      ],
    });
    // Das Transkript geht mit Zeitmarken an das Modell, in der Sprache der Spur
    const messages = seen[0]!.body.messages as { role: string; content: string }[];
    expect(messages[0]!.content).toContain('German');
    expect(messages[1]!.content).toContain('[0:00] Hallo und willkommen');
    expect(messages[1]!.content).toContain('[2:00] Danach sichern wir ihn ab.');
  });

  it('wiederholt ohne reasoning_effort, wenn der Server den Parameter ablehnt', async () => {
    const videoId = await createReadyVideo('Strenger Server');
    await putCaption(videoId, 'de');
    seen.length = 0;
    answer = (body) =>
      'reasoning_effort' in body
        ? { status: 400, content: 'unknown parameter' }
        : { content: '{"title":"Titel","description":"Text","tags":[],"chapters":[]}' };
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/ai/suggest`,
      headers: { cookie: adminCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().title).toBe('Titel');
    expect(seen).toHaveLength(2);
  });

  it('verlangt Untertitel, eine brauchbare Antwort und die Rechte am Video', async () => {
    const videoId = await createReadyVideo('Ohne Untertitel');
    const none = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/ai/suggest`,
      headers: { cookie: adminCookie },
    });
    expect(none.json().error.code).toBe('NO_TRANSCRIPT');

    await putCaption(videoId, 'de');
    answer = () => ({ content: 'Dabei kann ich nicht helfen.' });
    const bad = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/ai/suggest`,
      headers: { cookie: adminCookie },
    });
    expect(bad.statusCode).toBe(502);
    expect(bad.json().error.code).toBe('AI_BAD_ANSWER');

    answer = () => ({ status: 503, content: 'Kurze Wartung' });
    const down = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/ai/suggest`,
      headers: { cookie: adminCookie },
    });
    expect(down.statusCode).toBe(502);
    expect(down.json().error.message).toContain('Kurze Wartung');

    const foreign = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/ai/suggest`,
      headers: { cookie: otherCookie },
    });
    expect(foreign.statusCode).toBe(403);
  });
});

describe('KI-Server: Untertitel übersetzen', () => {
  it('übersetzt eine Spur und behält die Zeiten', async () => {
    const videoId = await createReadyVideo('Zum Übersetzen');
    await putCaption(videoId, 'de');
    // Das Modell lässt Zeile 2 aus — sie wird einzeln nachgeholt
    let calls = 0;
    answer = () => {
      calls++;
      return calls === 1
        ? { content: '1| Hello and welcome to this video.\n3| Then we secure it.' }
        : { content: '1| Today we are setting up a small server, step by step.' };
    };
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/captions/translate`,
      headers: { cookie: adminCookie },
      payload: { from: 'de', to: 'EN' },
    });
    expect(res.statusCode).toBe(202);
    const { translationsSettled } = await import('../src/services/ai.js');
    await translationsSettled();

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}/captions`,
      headers: { cookie: adminCookie },
    });
    const en = (list.json().items as { lang: string; autoGenerated: boolean; url: string }[]).find(
      (c) => c.lang === 'en',
    )!;
    expect(en.autoGenerated).toBe(true);
    const { db } = await import('../src/db/index.js');
    const { videoCaptions } = await import('../src/db/schema.js');
    const { and, eq } = await import('drizzle-orm');
    const row = await db
      .select()
      .from(videoCaptions)
      .where(and(eq(videoCaptions.videoId, videoId), eq(videoCaptions.lang, 'en')))
      .get();
    const { readFile } = await import('node:fs/promises');
    const { mediaFilePath } = await import('../src/services/media.js');
    const vtt = await readFile(mediaFilePath(row!.path), 'utf8');
    expect(vtt).toBe(
      'WEBVTT\n\n' +
        '00:00:00.000 --> 00:00:04.000\nHello and welcome to this video.\n\n' +
        // über 42 Zeichen: auf zwei Zeilen umbrochen
        '00:00:04.000 --> 00:00:09.000\nToday we are setting up a\nsmall server, step by step.\n\n' +
        '00:02:00.000 --> 00:02:05.000\nThen we secure it.\n',
    );

    const jobs = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}/captions/jobs`,
      headers: { cookie: adminCookie },
    });
    expect(jobs.json().items).toEqual([]);
  });

  it('meldet eine gescheiterte Übersetzung in der Job-Liste', async () => {
    const videoId = await createReadyVideo('Scheitert');
    await putCaption(videoId, 'de');
    answer = () => ({ status: 500, content: 'kaputt' });
    await app.inject({
      method: 'POST',
      url: `/api/v1/videos/${videoId}/captions/translate`,
      headers: { cookie: adminCookie },
      payload: { from: 'de', to: 'fr' },
    });
    const { translationsSettled } = await import('../src/services/ai.js');
    await translationsSettled();
    const jobs = await app.inject({
      method: 'GET',
      url: `/api/v1/videos/${videoId}/captions/jobs`,
      headers: { cookie: adminCookie },
    });
    expect(jobs.json().items).toEqual([
      { lang: 'fr', status: 'failed', progress: 0, kind: 'translate' },
    ]);
  });

  it('lehnt gleiche Sprachen, fehlende Spuren und Fremde ab', async () => {
    const videoId = await createReadyVideo('Grenzen');
    await putCaption(videoId, 'de');
    const post = (cookie: string, payload: object) =>
      app.inject({
        method: 'POST',
        url: `/api/v1/videos/${videoId}/captions/translate`,
        headers: { cookie },
        payload,
      });
    expect((await post(adminCookie, { from: 'de', to: 'de' })).json().error.code).toBe('SAME_LANG');
    expect((await post(adminCookie, { from: 'it', to: 'en' })).json().error.code).toBe(
      'NO_TRANSCRIPT',
    );
    expect((await post(otherCookie, { from: 'de', to: 'en' })).statusCode).toBe(403);
  });
});

describe('KI-Server: Sprecherwechsel in Untertiteln', () => {
  const DIALOG = `WEBVTT

00:00:00.000 --> 00:00:04.000
Und wie lief es? War gut, danke.

00:00:04.000 --> 00:00:05.000
Echt? Ja.

00:00:05.000 --> 00:00:09.000
Dann erzähle ich jetzt einfach weiter.
`;

  async function trackText(videoId: string): Promise<string> {
    const { db } = await import('../src/db/index.js');
    const { videoCaptions } = await import('../src/db/schema.js');
    const { eq } = await import('drizzle-orm');
    const { mediaFilePath } = await import('../src/services/media.js');
    const { readFile } = await import('node:fs/promises');
    const row = await db
      .select()
      .from(videoCaptions)
      .where(eq(videoCaptions.videoId, videoId))
      .get();
    return readFile(mediaFilePath(row!.path), 'utf8');
  }

  it('teilt Cues an den Marken und lässt verfälschte Zeilen unangetastet', async () => {
    const { upsertCaption } = await import('../src/services/captions.js');
    const { queueSpeakerSplit, speakerSplitsSettled } =
      await import('../src/services/captionSpeakers.js');
    const videoId = await createReadyVideo('Dialog');
    await upsertCaption(videoId, 'de', DIALOG, true);

    // ausgeschaltet: nichts passiert
    queueSpeakerSplit(videoId, 'de');
    await speakerSplitsSettled();
    expect(await trackText(videoId)).toBe(DIALOG);

    expect((await patchSettings({ aiSpeakerSplit: true })).statusCode).toBe(200);
    // Zeile 3 kommt mit geändertem Wortlaut zurück — sie darf nicht übernommen werden
    answer = () => ({
      content:
        '1| Und wie lief es? ¶War gut, danke.\n2| Echt? ¶ Ja.\n3| ¶Dann erzähle ich einfach weiter.',
    });
    await speakerSplitsSettled();
    const { parseVtt } = await import('../src/services/ai.js');
    const text = await trackText(videoId);
    expect(text).toContain('NOTE meshtube:speakers');
    expect(parseVtt(text)).toEqual([
      // je eine Sekunde fest, der Rest anteilig nach Zeichen (16 zu 15)
      { start: 0, end: 2.032, text: 'Und wie lief es?' },
      { start: 2.032, end: 4, text: 'War gut, danke.' },
      // zu kurz für zwei eigene Cues: je Person eine Zeile
      { start: 4, end: 5, text: '– Echt?\n– Ja.' },
      { start: 5, end: 9, text: 'Dann erzähle ich jetzt einfach weiter.' },
    ]);

    // schon durchgesehen: kein zweiter Durchgang
    const before = seen.length;
    queueSpeakerSplit(videoId, 'de');
    await speakerSplitsSettled();
    expect(seen.length).toBe(before);

    // von Hand hochgeladene Spuren bleiben, wie sie sind
    const manual = await createReadyVideo('Handarbeit');
    await putCaption(manual, 'de', DIALOG);
    queueSpeakerSplit(manual, 'de');
    await speakerSplitsSettled();
    expect(seen.length).toBe(before);
    await patchSettings({ aiSpeakerSplit: false });
  });
});

describe('Runner: Abschnitte ohne Zeitstempel vom Erkenner', () => {
  // Lautstärke je 20 ms: Sprache −20 dB, Pause −60 dB
  const loud = (seconds: number) => Array<number>(Math.round(seconds / FRAME_SEC)).fill(-20);
  const quiet = (seconds: number) => Array<number>(Math.round(seconds / FRAME_SEC)).fill(-60);

  it('schneidet in Sprechpausen und zeigt Cues ohne die Pausenränder', () => {
    // 5 s Sprache, 1 s Pause, 5 s Sprache, 1 s Pause, 5 s Sprache
    const frames = [...loud(5), ...quiet(1), ...loud(5), ...quiet(1), ...loud(5)];
    const pauses = findPauses(frames);
    expect(pauses).toHaveLength(2);
    const chunks = planChunks(frames);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]!.start).toBe(0);
    expect(chunks[0]!.end).toBeCloseTo(5.5, 1);
    // Anzeige endet mit der Sprache, die nächste beginnt nach der Pause
    expect(chunks[0]!.speechEnd).toBeCloseTo(5, 1);
    expect(chunks[1]!.speechStart).toBeCloseTo(6, 1);
    expect(chunks.at(-1)!.end).toBeCloseTo(17, 1);
  });

  it('lässt reine Stille aus und kappt Dauerton an der leisesten Stelle', () => {
    const silence = planChunks([...loud(3), ...quiet(40), ...loud(3)]);
    expect(silence).toHaveLength(2);
    expect(silence[1]!.speechStart).toBeCloseTo(43, 1);

    // 30 s ohne Pause, bei 7 s eine einzelne etwas leisere Stelle
    const frames = loud(30);
    frames[Math.round(7 / FRAME_SEC)] = -26;
    const chunks = planChunks(frames, []);
    expect(chunks[0]!.end).toBeCloseTo(7, 1);
    expect(chunks.every((c) => c.end - c.start <= 10.01)).toBe(true);
    expect(chunks.at(-1)!.end).toBeCloseTo(30, 1);
  });

  it('verteilt langen Text auf zweizeilige Cues', () => {
    const text =
      'Das ist ein ziemlich langer Satz, der so nicht in einen Untertitel passt. ' +
      'Deshalb wird er an einer Satzgrenze geteilt und auf zwei Zeilen umbrochen.';
    const cues = cuesForChunk(text, [[10, 20]]);
    expect(cues.length).toBeGreaterThan(1);
    expect(cues[0]!.start).toBe(10);
    expect(cues.at(-1)!.end).toBeCloseTo(20, 5);
    for (const cue of cues) {
      expect(cue.text.split('\n').length).toBeLessThanOrEqual(2);
      expect(cue.text.replace('\n', ' ').length).toBeLessThanOrEqual(84);
    }
    expect(cues.map((c) => c.text.replace('\n', ' ')).join(' ')).toBe(text);
    expect(cuesToVtt(cues)).toMatch(/^WEBVTT\n\n00:00:10\.000 --> /);
    expect(cuesForChunk('   ', [[0, 1]])).toEqual([]);
  });

  it('richtet Cues an den Pausen im Abschnitt aus', () => {
    // 2 s Sprache, 1 s Pause, 4 s Sprache: Der Text teilt sich am Satzzeichen
    // nahe einem Drittel — nicht mitten im Satz und nicht in der Pause
    const [chunk] = planChunks([...loud(2), ...quiet(1), ...loud(4)]);
    expect(chunk!.speech).toHaveLength(2);
    expect(chunk!.speech[0]![1]).toBeCloseTo(2, 1);
    expect(chunk!.speech[1]![0]).toBeCloseTo(3, 1);
    const cues = cuesForChunk('Hallo zusammen. Heute schauen wir uns den neuen Server an.', [
      [0, 2],
      [3, 7],
    ]);
    expect(cues).toEqual([
      { start: 0, end: 2, text: 'Hallo zusammen.' },
      { start: 3, end: 7, text: 'Heute schauen wir uns den neuen Server an.' },
    ]);
    // Ein Stück ohne passende Wortgrenze geht im nächsten Cue auf
    const merged = cuesForChunk('Ja genau.', [
      [0, 0.2],
      [0.6, 0.8],
      [1.2, 2],
    ]);
    expect(merged.map((c) => c.text).join(' ')).toBe('Ja genau.');
    expect(merged.at(-1)!.end).toBe(2);
  });
});
