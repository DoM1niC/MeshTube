import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { en } from '../src/i18n/en.js';
// Nur Module ohne env/DB statisch importieren — alles, was env.ts lädt, muss
// NACH createTestApp() kommen, sonst landet der Test in der echten Datenbank
import { localeOf, tr } from '../src/lib/i18n.js';
import { createTestApp, extractSessionCookie } from './helpers.js';
import { collectMessageIds, placeholders } from './support/messageIds.js';

// Server-Meldungen in der Sprache des Aufrufers (lib/i18n.ts): Der deutsche
// Text im Code ist der Schlüssel, i18n/en.ts die englische Fassung.

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const SHARED = fileURLToPath(new URL('../../../packages/shared/src', import.meta.url));
const { ids, dynamic } = collectMessageIds([SRC, SHARED]);

describe('Vollständigkeit der Übersetzungen', () => {
  it('der Sammler findet die Meldungen aller Wege', () => {
    const texts = new Set(ids.map((i) => i.text));
    expect(texts.size).toBeGreaterThan(150);
    // je ein Vertreter: ApiError, errorBody, Zod, WebSocket, Dienst-Ergebnis, fail()
    for (const known of [
      'Video nicht gefunden.',
      'Anmeldung erforderlich.',
      'Benutzername braucht mindestens 3 Zeichen.',
      'Nachricht ist leer oder zu lang (max. 500).',
      'Slow-Mode: noch {wait} s.',
      'Erlaubte Formate: {formats}.',
    ]) {
      expect(texts.has(known), known).toBe(true);
    }
  });

  it('keine zusammengesetzten Meldungen (Werte als {name} + params)', () => {
    expect(dynamic.map((d) => `${d.at}: ${d.text}`)).toEqual([]);
  });

  it('jede Meldung hat eine englische Fassung mit denselben Platzhaltern', () => {
    const missing = ids.filter((i) => !(i.text in en)).map((i) => `${i.at}: ${i.text}`);
    expect(missing).toEqual([]);
    const mismatched = [...new Set(ids.map((i) => i.text))].filter(
      (text) => placeholders(text).join() !== placeholders(en[text] ?? '').join(),
    );
    expect(mismatched).toEqual([]);
  });

  it('keine verwaisten Übersetzungen', () => {
    const used = new Set(ids.map((i) => i.text));
    expect(Object.keys(en).filter((key) => !used.has(key))).toEqual([]);
  });
});

describe('Sprache der Anfrage', () => {
  const req = (headers: Record<string, string>, query?: Record<string, string>) =>
    localeOf({ headers, query });

  it('?lang= vor Cookie vor Accept-Language; ohne Angabe Deutsch', () => {
    expect(req({})).toBe('de');
    expect(req({ 'accept-language': 'en-US,en;q=0.9' })).toBe('en');
    expect(req({ 'accept-language': 'fr-FR, de;q=0.5' })).toBe('de');
    expect(req({ 'accept-language': 'fr-FR' })).toBe('en');
    expect(req({ cookie: 'x=1; mt_locale=de', 'accept-language': 'en' })).toBe('de');
    expect(req({ cookie: 'mt_locale=en' }, { lang: 'de' })).toBe('de');
  });

  it('Platzhalter; Funktionswerte formatieren in der Zielsprache', () => {
    const params = { used: (l: 'de' | 'en') => (l === 'de' ? '1,5 GB' : '1.5 GB'), total: '2 GB' };
    const text = 'Speicherkontingent erschöpft: {used} von {total} belegt.';
    expect(tr(text, 'de', params)).toBe('Speicherkontingent erschöpft: 1,5 GB von 2 GB belegt.');
    expect(tr(text, 'en', params)).toBe('Storage quota used up: 1.5 GB of 2 GB in use.');
    expect(tr('Gibt es nicht im Wörterbuch', 'en')).toBe('Gibt es nicht im Wörterbuch');
  });
});

describe('Ausgelieferte Meldungen', () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    app = await createTestApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'i18n@test.de', password: 'passwort123', displayName: 'Sprache' },
    });
    cookie = extractSessionCookie(res.headers['set-cookie']);
  });

  afterAll(async () => {
    await app.close();
  });

  const get = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers });

  it('errorBody (Hook-Antwort) folgt Accept-Language und Cookie', async () => {
    expect((await get('/api/v1/auth/me')).json().error.message).toBe('Nicht angemeldet.');
    expect(
      (await get('/api/v1/auth/me', { 'accept-language': 'en-GB' })).json().error.message,
    ).toBe('Not signed in.');
    expect(
      (await get('/api/v1/auth/me', { 'accept-language': 'en', cookie: 'mt_locale=de' })).json()
        .error.message,
    ).toBe('Nicht angemeldet.');
  });

  it('ApiError über den Error-Handler', async () => {
    const url = '/api/v1/videos/0190c0de-0000-7000-8000-000000000000';
    const de = await get(url);
    const english = await get(url, { 'accept-language': 'en' });
    expect(de.statusCode).toBe(404);
    expect(english.json().error.code).toBe(de.json().error.code);
    expect(english.json().error.message).toBe(en[de.json().error.message as string]);
  });

  it('Zod-Meldungen aus den Schemas werden übersetzt', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      headers: { 'accept-language': 'en' },
      payload: { email: 'kurz@test.de', username: 'ab', password: 'passwort123', displayName: 'X' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('username: Username needs at least 3 characters.');
  });

  it('Größen im Kontingent-Text mit dem Dezimaltrenner der Sprache', async () => {
    const { formatBytesFor } = await import('../src/services/quota.js');
    expect(formatBytesFor(1.5 * 1024 ** 3, 'de')).toBe('1,5 GB');
    expect(formatBytesFor(1.5 * 1024 ** 3, 'en')).toBe('1.5 GB');
  });

  it('unbekannte Route mit Platzhaltern', async () => {
    const res = await get('/api/v1/gibt-es-nicht', { 'accept-language': 'en' });
    expect(res.json().error.message).toBe('Route GET /api/v1/gibt-es-nicht does not exist');
  });

  it('WebSocket-Fehler in der Sprache aus ?lang= (App: keine Header am Handshake)', async () => {
    const received: { type: string; message?: string }[] = [];
    const ws = await app.injectWS(
      '/api/v1/parties/0190c0de-0000-7000-8000-000000000000/ws?lang=en',
      { headers: { cookie } },
      {
        onInit: (socket) =>
          socket.on('message', (raw: Buffer) => received.push(JSON.parse(raw.toString()))),
      },
    );
    for (let i = 0; i < 50 && received.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    ws.terminate();
    expect(received[0]).toMatchObject({
      type: 'error',
      message: 'This watch party doesn’t exist (anymore).',
    });
  });
});
