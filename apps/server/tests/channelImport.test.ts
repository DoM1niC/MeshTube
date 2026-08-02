import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

let app: FastifyInstance;
let cookie: string;
let runnerToken: string;

function runnerHeaders() {
  return { authorization: `Bearer ${runnerToken}` };
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'importeur@test.de', password: 'passwort123', displayName: 'Importeur' },
  });
  cookie = extractSessionCookie(reg.headers['set-cookie']);
  const runner = await app.inject({
    method: 'POST',
    url: '/api/v1/admin/runners',
    headers: { cookie },
    payload: { name: 'import-runner' },
  });
  runnerToken = runner.json().token;
});

afterAll(async () => {
  await app.close();
});

describe('Kanal-Import', () => {
  it('legt aus Runner-Metadaten einen Kanal an und reiht Video-Importe ein', async () => {
    // Nutzer startet den Kanal-Import
    const start = await app.inject({
      method: 'POST',
      url: '/api/v1/channels/import',
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@OnionZwo', maxVideos: 5 },
    });
    expect(start.statusCode).toBe(201);

    // Runner claimt den Kanal-Import (vor Transcode-Jobs)
    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(),
    });
    expect(claim.json().job.type).toBe('channel-import');
    expect(claim.json().job.sourceUrl).toBe('https://www.youtube.com/@OnionZwo');
    const jobId = claim.json().job.id;

    // Runner liefert Metadaten + Videoliste
    const complete = await app.inject({
      method: 'POST',
      url: `/api/v1/runner/channel-imports/${jobId}/complete`,
      headers: runnerHeaders(),
      payload: {
        name: 'Onion Zwo',
        description: 'Der zweite Kanal',
        videoUrls: [
          'https://www.youtube.com/watch?v=aaa',
          'https://www.youtube.com/watch?v=bbb',
          'https://www.youtube.com/watch?v=ccc',
        ],
      },
    });
    expect(complete.statusCode).toBe(200);
    expect(complete.json().queued).toBe(3);
    const channelId = complete.json().channelId;

    // Kanal existiert mit den Metadaten
    const mine = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/mine',
      headers: { cookie },
    });
    const imported = mine.json().find((c: { id: string }) => c.id === channelId);
    expect(imported).toBeDefined();
    expect(imported.name).toBe('Onion Zwo');
    expect(imported.handle).toBe('onion-zwo');

    // Import-Jobs stehen bereit: Runner claimt jetzt einen Video-Import
    const videoClaim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(),
    });
    expect(videoClaim.json().job.type).toBe('import');
    expect(videoClaim.json().job.sourceUrl).toContain('youtube.com/watch');

    // Status-Liste zeigt den erledigten Kanal-Import
    const status = await app.inject({
      method: 'GET',
      url: '/api/v1/channels/import/mine',
      headers: { cookie },
    });
    expect(status.json()[0].status).toBe('done');
    expect(status.json()[0].videosQueued).toBe(3);
  });

  it('meldet Fehler zurück, wenn die Kanalseite leer ist', async () => {
    const start = await app.inject({
      method: 'POST',
      url: '/api/v1/channels/import',
      headers: { cookie },
      payload: { url: 'https://example.com/leer' },
    });
    expect(start.statusCode).toBe(201);
    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(),
    });
    const fail = await app.inject({
      method: 'POST',
      url: `/api/v1/runner/channel-imports/${claim.json().job.id}/fail`,
      headers: runnerHeaders(),
      payload: { error: 'Keine Videos gefunden' },
    });
    expect(fail.statusCode).toBe(200);
  });

  it('lehnt den Import SOFORT ab, wenn das Kanal-Limit erreicht ist', async () => {
    // Bisher fiel das Limit erst beim Complete auf — nach dem kompletten
    // yt-dlp-Lauf im Runner. Für den Nutzer sah das aus, als verschwände der
    // Kanal einfach: Start quittiert 201, danach nie wieder etwas.
    const before = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/settings',
      headers: { cookie },
    });
    const previousLimit = before.json().maxChannelsPerUser as number;
    await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie },
      payload: { maxChannelsPerUser: 1 },
    });

    const start = await app.inject({
      method: 'POST',
      url: '/api/v1/channels/import',
      headers: { cookie },
      payload: { url: 'https://www.youtube.com/@ZuVieleKanaele' },
    });
    expect(start.statusCode).toBe(403);
    expect(start.json().error.code).toBe('CHANNEL_LIMIT');

    // Es darf auch KEIN Job entstanden sein, den der Runner nutzlos abarbeitet
    const claim = await app.inject({
      method: 'POST',
      url: '/api/v1/runner/jobs/claim',
      headers: runnerHeaders(),
    });
    const claimed = claim.json().job;
    expect(claimed?.sourceUrl).not.toBe('https://www.youtube.com/@ZuVieleKanaele');

    await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/settings',
      headers: { cookie },
      payload: { maxChannelsPerUser: previousLimit },
    });
  });
});
