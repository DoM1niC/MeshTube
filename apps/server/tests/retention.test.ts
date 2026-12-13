import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, extractSessionCookie } from './helpers.js';

// Aufbewahrung (services/retention.ts, stündlicher Job 'retention'): Tabellen,
// die sonst unbegrenzt wachsen. Vorher wurden abgelaufene Sitzungen und
// API-Token nie gelöscht, Impressionen inaktiver Konten nie, Benachrichtigungen
// nie — und die Funktion für alte föderierte Videos rief niemand auf.

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

let app: FastifyInstance;
let userId: string;

async function schema() {
  const { db } = await import('../src/db/index.js');
  return { db, ...(await import('../src/db/schema.js')) };
}

beforeAll(async () => {
  app = await createTestApp();
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: 'aufbewahrung@test.de',
      password: 'passwort123',
      displayName: 'Aufbewahrung',
    },
  });
  userId = reg.json().id as string;
});

afterAll(async () => {
  await app.close();
});

describe('Aufbewahrung', () => {
  it('löscht Abgelaufenes und Altes, lässt Aktuelles und Ungelesenes stehen', async () => {
    const s = await schema();
    const { eq } = await import('drizzle-orm');
    await s.db.insert(s.sessions).values([
      {
        id: 'ses-alt',
        userId,
        tokenHash: 'h-alt',
        expiresAt: NOW - DAY,
        createdAt: NOW - 40 * DAY,
      },
      { id: 'ses-neu', userId, tokenHash: 'h-neu', expiresAt: NOW + DAY, createdAt: NOW },
    ]);
    await s.db.insert(s.apiTokens).values([
      // abgelaufen UND über die Karenzzeit (30 Tage) hinaus → weg
      {
        id: 'tok-alt',
        userId,
        name: 'alt',
        tokenHash: 't-alt',
        hint: 'a',
        expiresAt: NOW - 31 * DAY,
        createdAt: NOW - 60 * DAY,
      },
      // gerade erst abgelaufen → bleibt (Nutzer soll ihn noch als abgelaufen sehen)
      {
        id: 'tok-frisch',
        userId,
        name: 'frisch',
        tokenHash: 't-frisch',
        hint: 'f',
        expiresAt: NOW - DAY,
        createdAt: NOW - 10 * DAY,
      },
    ]);
    const impression = (itemId: string, lastServedAt: number) => ({
      userId,
      itemId,
      surface: 'home' as const,
      sessionId: 's1',
      firstServedAt: lastServedAt,
      lastServedAt,
    });
    await s.db
      .insert(s.feedImpressions)
      .values([impression('i-alt', NOW - 31 * DAY), impression('i-neu', NOW)]);
    const notification = (id: string, createdAt: number, readAt: number | null) => ({
      id,
      userId,
      type: 'new-video' as const,
      createdAt,
      readAt,
    });
    await s.db
      .insert(s.notifications)
      .values([
        notification('n-alt-gelesen', NOW - 91 * DAY, NOW - 90 * DAY),
        notification('n-alt-ungelesen', NOW - 91 * DAY, null),
        notification('n-neu-gelesen', NOW - DAY, NOW),
      ]);
    // Übergabe-Codes (App-Anmeldung / Browser-Sitzung) gelten 60 s
    const handoff = (id: string, expiresAt: number) => ({
      id,
      userId,
      purpose: 'web-session' as const,
      codeHash: `hash-${id}`,
      expiresAt,
      createdAt: expiresAt - 60_000,
    });
    await s.db
      .insert(s.handoffCodes)
      .values([handoff('hc-alt', NOW - 1000), handoff('hc-neu', NOW + 30_000)]);

    const { runRetention } = await import('../src/services/retention.js');
    const result = await runRetention(undefined, NOW);

    const ids = async (table: { id: unknown }) =>
      (
        await s.db
          .select()
          .from(table as never)
          .all()
      ).map((r) => (r as { id: string }).id);
    expect(await ids(s.sessions)).not.toContain('ses-alt');
    expect(await ids(s.sessions)).toContain('ses-neu');
    expect(await ids(s.apiTokens)).toEqual(['tok-frisch']);
    const items = (
      await s.db.select().from(s.feedImpressions).where(eq(s.feedImpressions.userId, userId)).all()
    ).map((r) => r.itemId);
    expect(items).toEqual(['i-neu']);
    expect((await ids(s.notifications)).sort()).toEqual(['n-alt-ungelesen', 'n-neu-gelesen']);
    expect(result.sessions).toBeGreaterThanOrEqual(1);
    expect(result.notifications).toBe(1);
    expect(await ids(s.handoffCodes)).toEqual(['hc-neu']);
    expect(result.handoffCodes).toBe(1);
  });

  it('föderierte Videos: nur alte, nicht unter den neuesten 50 des Kanals, ohne lokalen Bezug', async () => {
    const s = await schema();
    await s.db.insert(s.remoteActors).values({
      id: 'actor-1',
      uri: 'https://peertube.example/c/kanal',
      handle: 'kanal@peertube.example',
      domain: 'peertube.example',
      inboxUrl: 'https://peertube.example/inbox',
      createdAt: NOW - 400 * DAY,
    });
    // 55 alte Videos: die neuesten 50 bleiben (der Abgleich holt sie sonst im
    // Kreis neu), die 5 ältesten sind Kandidaten
    const old = Array.from({ length: 55 }, (_, i) => ({
      id: `rv-${String(i).padStart(2, '0')}`,
      remoteActorId: 'actor-1',
      uri: `https://peertube.example/v/${i}`,
      title: `Fern ${i}`,
      publishedAt: NOW - (100 + i) * DAY,
      createdAt: NOW - (100 + i) * DAY,
    }));
    await s.db.insert(s.remoteVideos).values(old);
    // von den 5 ältesten (rv-50 … rv-54) haben zwei einen lokalen Bezug
    const playlistId = 'pl-1';
    await s.db.insert(s.playlists).values({
      id: playlistId,
      userId,
      title: 'Gesammelt',
      createdAt: NOW,
      updatedAt: NOW,
    });
    await s.db
      .insert(s.playlistItems)
      .values({ playlistId, videoId: 'rv-50', kind: 'remote', position: 0, addedAt: NOW });
    await s.db
      .insert(s.remoteVideoReactions)
      .values({ userId, remoteVideoId: 'rv-51', type: 'like', createdAt: NOW });
    // alt veröffentlicht, aber gerade erst bei uns angelegt (Kanal frisch abonniert)
    await s.db.insert(s.remoteVideos).values({
      id: 'rv-frisch-abonniert',
      remoteActorId: 'actor-1',
      uri: 'https://peertube.example/v/alt-aber-neu',
      title: 'Alt, aber neu für uns',
      publishedAt: NOW - 300 * DAY,
      createdAt: NOW - DAY,
    });

    const { cleanupOldRemoteVideos } = await import('../src/services/retention.js');
    const deleted = await cleanupOldRemoteVideos(NOW);

    const left = new Set((await s.db.select().from(s.remoteVideos).all()).map((r) => r.id));
    expect(deleted).toBe(3);
    for (const gone of ['rv-52', 'rv-53', 'rv-54']) expect(left.has(gone)).toBe(false);
    for (const kept of ['rv-00', 'rv-49', 'rv-50', 'rv-51', 'rv-frisch-abonniert']) {
      expect(left.has(kept)).toBe(true);
    }
  });

  it('löscht endgültig Gescheitertes nach zwei Tagen und importiert es nicht erneut', async () => {
    const s = await schema();
    const { eq } = await import('drizzle-orm');
    const channel = await s.db.select().from(s.channels).where(eq(s.channels.userId, userId)).get();
    const video = (id: string, status: 'failed' | 'ready', url: string | null) => ({
      id,
      channelId: channel!.id,
      title: id,
      status,
      importedFrom: url,
      createdAt: NOW - 10 * DAY,
    });
    await s.db
      .insert(s.videos)
      .values([
        video('fv-alt', 'failed', 'https://quelle.test/alt'),
        video('fv-frisch', 'failed', 'https://quelle.test/frisch'),
        video('fv-upload', 'failed', null),
        video('fv-ok', 'ready', 'https://quelle.test/ok'),
      ]);
    const job = (videoId: string, finishedAt: number) => ({
      id: `job-${videoId}`,
      videoId,
      type: 'import' as const,
      status: 'failed' as const,
      attempts: 3,
      finishedAt,
      createdAt: NOW - 10 * DAY,
    });
    await s.db
      .insert(s.transcodeJobs)
      .values([job('fv-alt', NOW - 3 * DAY), job('fv-frisch', NOW - DAY)]);

    const { runRetention } = await import('../src/services/retention.js');
    // Frist aus den Einstellungen: 0 = nie, 5 Tage = noch nichts fällig (ältestes: 3 Tage … 10 Tage)
    const { updateSettings } = await import('../src/services/settings.js');
    await updateSettings({ failedVideoRetentionDays: 0 });
    expect((await runRetention(undefined, NOW)).failedVideos).toBe(0);
    await updateSettings({ failedVideoRetentionDays: 5 });
    expect((await runRetention(undefined, NOW)).failedVideos).toBe(1);
    await updateSettings({ failedVideoRetentionDays: 2 });
    const result = await runRetention(undefined, NOW);
    // fv-upload hat keinen Job: zählt ab dem Anlegen (10 Tage)
    expect(result.failedVideos).toBe(1);
    const left = (await s.db.select({ id: s.videos.id }).from(s.videos).all()).map((r) => r.id);
    expect(left).toEqual(expect.arrayContaining(['fv-frisch', 'fv-ok']));
    expect(left).not.toContain('fv-alt');
    expect(left).not.toContain('fv-upload');

    // Admin kann die Bereinigung direkt anstoßen — sonst niemand
    const denied = await app.inject({ method: 'POST', url: '/api/v1/admin/maintenance/cleanup' });
    expect(denied.statusCode).toBe(401);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { identifier: 'aufbewahrung@test.de', password: 'passwort123' },
    });
    const manual = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/maintenance/cleanup',
      headers: { cookie: extractSessionCookie(login.headers['set-cookie']) },
    });
    expect(manual.statusCode).toBe(200);
    expect(manual.json().failedVideos).toBe(0);

    // Der Kanal-Sync hält die gelöschte Quelle weiter für bekannt
    const { existingImportedUrls } = await import('../src/services/channelImports.js');
    const known = await existingImportedUrls(channel!.id);
    expect(known.has('https://quelle.test/alt')).toBe(true);
    expect(known.has('https://quelle.test/frisch')).toBe(true);
    expect(known.size).toBe(3);
  });
});
