// Gäste-Chat: Der Streamer schaltet ihn im Live-Dashboard ein (wirkt sofort,
// ohne „Speichern"), ein Zuschauer ohne Konto wählt einen Namen und schreibt —
// der Streamer sieht die Nachricht mit Gast-Abzeichen im Dashboard-Chat. Ein
// Neuladen setzt denselben Gast fort, Abschalten nimmt ihm das Eingabefeld,
// ohne dass er neu lädt.

async function api(t, method, url, body) {
  const res = await fetch(t.apiBase + url, {
    method,
    headers: {
      cookie: t.data.cookie,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

const SIGN_IN = 'Zum Mitchatten anmelden';
const NAME_FIELD = 'Dein Name im Chat';
const COMPOSER = 'Nachricht senden …';

export default async function (t) {
  const [channel] = await api(t, 'GET', '/api/v1/channels/mine');
  // Livestreaming braucht eine MediaMTX-Adresse; hier läuft keiner — die Live-
  // Seite und der Chat kommen ohne aus (Stream bleibt offline)
  await api(t, 'PATCH', '/api/v1/admin/settings', {
    mediamtxApiUrl: 'http://127.0.0.1:9',
    livestreamingEnabled: true,
  });
  try {
    const studio = await t.page();
    const hydrated = studio.waitForRequest((request) =>
      request.url().includes(`/api/v1/live/studio/${channel.id}/stats`),
    );
    await studio.goto(`${t.base}/studio/live/${channel.id}`);
    await hydrated;
    const toggle = studio.getByRole('switch', { name: 'Gäste-Chat' });
    t.check('Gäste-Chat ist anfangs aus', (await toggle.getAttribute('aria-checked')) === 'false');

    const guest = await t.page({ guest: true });
    await guest.goto(`${t.base}/live/@${channel.handle}`);
    await guest.getByRole('link', { name: SIGN_IN }).waitFor();

    const patches = [];
    studio.on('request', (request) => {
      if (request.method() === 'PATCH' && request.url().includes('/api/v1/live/studio/')) {
        patches.push(request.postDataJSON());
      }
    });
    await toggle.click();
    // Das Namensfeld kommt per WebSocket — der Gast lädt nicht neu
    const name = guest.getByPlaceholder(NAME_FIELD);
    await name.waitFor();
    t.check(
      'Schalter speichert sofort und nur sich selbst',
      (await toggle.getAttribute('aria-checked')) === 'true' &&
        patches.length === 1 &&
        JSON.stringify(patches[0]) === '{"anonymousChat":true}',
      JSON.stringify(patches),
    );
    t.check('Gast bekommt das Namensfeld ohne Neuladen', true);

    await name.fill('E2E Gast');
    await guest.getByRole('button', { name: 'Mitchatten', exact: true }).click();
    const composer = guest.getByPlaceholder(COMPOSER);
    await composer.waitFor();
    await composer.fill('Hallo aus dem Gäste-Chat');
    await composer.press('Enter');

    const line = studio.locator('div.group', { hasText: 'Hallo aus dem Gäste-Chat' });
    await line.waitFor();
    const text = (await line.textContent()) ?? '';
    t.check(
      'Streamer sieht die Nachricht mit Namen und Gast-Abzeichen',
      text.includes('E2E Gast') && /\bGast\b/.test(text.replace('E2E Gast', '')),
      text,
    );

    // Neuladen: der gemerkte Name setzt denselben Gast fort, ohne Namensfeld
    await guest.reload();
    await guest.getByPlaceholder(COMPOSER).waitFor();
    t.check(
      'Nach dem Neuladen schreibt derselbe Gast weiter',
      (await guest.getByText('Du schreibst als Gast:').count()) === 1 &&
        (await guest.getByPlaceholder(NAME_FIELD).count()) === 0,
    );

    await toggle.click();
    await guest.getByRole('link', { name: SIGN_IN }).waitFor();
    t.check(
      'Abschalten nimmt dem Gast das Eingabefeld sofort',
      (await guest.getByPlaceholder(COMPOSER).count()) === 0 &&
        (await toggle.getAttribute('aria-checked')) === 'false',
    );
    t.noErrors('Gäste-Chat');
  } finally {
    // Spätere Tests erwarten eine Instanz ohne Livestreaming und einen leeren
    // Chat (i18n-verwaltung prüft das Dashboard auf deutsche Reste)
    const stream = await api(t, 'PATCH', `/api/v1/live/studio/${channel.id}`, {
      anonymousChat: false,
    });
    await api(t, 'POST', `/api/v1/chat/${stream.id}/mod/clear`, {});
    await api(t, 'PATCH', '/api/v1/admin/settings', {
      livestreamingEnabled: false,
      mediamtxApiUrl: '',
    });
  }
}
