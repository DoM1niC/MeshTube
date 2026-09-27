// Streamer-Dashboard nach dem Server-Rendering: Beide Formulare müssen
// funktionieren — „Stream-Details" (Speichern über form=) und die Mit-Streamer
// (eigenes Formular). Früher steckte das zweite im ersten; verschachtelte
// Formulare verwirft der HTML-Parser, das Server-HTML passte nicht mehr zum
// Aufbau im Client, und jeder direkte Aufruf warf beim Laden einen TypeError.

export default async function (t) {
  const page = await t.page();
  const [channel] = await (await page.request.get(`${t.base}/api/v1/channels/mine`)).json();
  const studioApi = `/api/v1/live/studio/${channel.id}`;

  const requests = [];
  page.on('request', (request) => {
    if (request.url().includes(studioApi) && request.method() !== 'GET') {
      requests.push({
        method: request.method(),
        path: new URL(request.url()).pathname,
        body: request.postDataJSON(),
      });
    }
  });

  // Direkter Aufruf = Server-Rendering + Hydration (nicht Client-Navigation)
  const hydrated = page.waitForRequest((request) => request.url().includes(`${studioApi}/stats`));
  await page.goto(`${t.base}/studio/live/${channel.id}`);
  await hydrated;

  const title = `E2E-Stream ${Date.now()}`;
  await page.getByLabel('Titel', { exact: true }).fill(title);
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await page.waitForTimeout(1_000);
  const saved = requests.find((r) => r.method === 'PATCH' && r.path === studioApi);
  t.check(
    'Speichern schickt die Stream-Details',
    saved?.body?.title === title,
    JSON.stringify(saved),
  );

  // Enter im Einladungsfeld schickt das Formular ab, in dem es steckt — das
  // muss das Einladen sein, nicht „Speichern"
  const invite = page.getByPlaceholder('Kanal einladen (@handle)');
  await invite.fill('@niemand-e2e');
  await invite.press('Enter');
  await page.waitForTimeout(1_000);
  const invited = requests.find(
    (r) => r.method === 'POST' && r.path === `${studioApi}/collaborators`,
  );
  t.check(
    'Einladen schickt das eigene Formular (nicht „Speichern")',
    invited?.body?.handle === 'niemand-e2e' &&
      requests.filter((r) => r.method === 'PATCH').length === 1,
    JSON.stringify(requests),
  );
  t.noErrors('Streamer-Dashboard');
}
