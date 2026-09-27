// Meldungen (Toasts) kommen aus den Wörterbüchern — in der englischen
// Oberfläche erscheinen sie englisch, nicht mehr fest eingebaut deutsch.
// Dazu die Upload-Seite in ihrer ersten Sekunde: Eine Datei, die vor der
// Kanalliste kommt, wartet auf sie, statt still verworfen zu werden.

async function toastText(page, trigger) {
  await trigger();
  const toast = page.locator('[role="status"], [role="alert"]').filter({ hasText: /\S/ }).last();
  await toast.waitFor({ timeout: 5000 });
  return toast.innerText();
}

const clip = { name: 'clip.mp4', mimeType: 'video/mp4', buffer: Buffer.from('00') };

function chooseFile(page, file) {
  return page.locator('input[type="file"]').first().setInputFiles(file);
}

export default async function (t) {
  for (const [locale, expected] of [
    ['en-US', '“notes.txt” is not a video file — allowed are mp4, mkv, webm, mov.'],
    ['de-DE', '„notes.txt" ist keine Videodatei — erlaubt sind mp4, mkv, webm, mov.'],
  ]) {
    const page = await t.page({ locale });
    // Die Kanal-Abfrage stellt erst die hydrierte Seite — auf ihre ANTWORT
    // muss der Test nicht mehr warten
    const hydrated = page.waitForRequest((request) =>
      request.url().includes('/api/v1/channels/mine'),
    );
    await page.goto(`${t.base}/upload`);
    await hydrated;
    const text = await toastText(page, () =>
      chooseFile(page, {
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('kein Video'),
      }),
    );
    t.check(`Upload-Meldung auf ${locale.slice(0, 2)}`, text.includes(expected), text);
  }
  t.noErrors('Meldungen');

  // Kanalliste künstlich zurückhalten: Die Anfrage beweist zugleich, dass die
  // Seite hydriert ist (onMount lief, der Datei-Handler hängt)
  const early = await t.page();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let markRequested;
  const requested = new Promise((resolve) => (markRequested = resolve));
  await early.route('**/api/v1/channels/mine', async (route) => {
    markRequested();
    await held;
    await route.continue();
  });
  // Kein echter Entwurf in der Testinstanz — die Anfrage selbst ist der Beweis
  let draft = null;
  await early.route('**/api/v1/videos', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    draft = route.request().postDataJSON();
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'E2E_STOP', message: 'e2e-stop' } }),
    });
  });
  await early.goto(`${t.base}/upload`);
  await requested;
  await chooseFile(early, clip);
  const waiting = early.getByText('„clip.mp4" wartet auf die Kanalliste');
  await waiting.waitFor({ timeout: 5000 });
  t.check('Frühe Datei: sichtbar vorgemerkt, noch kein Entwurf', draft === null);
  release();
  await early.getByText('e2e-stop').waitFor({ timeout: 5000 });
  const channels = await (await early.request.get(`${t.base}/api/v1/channels/mine`)).json();
  const expectedChannel = (channels.find((c) => c.isDefault) ?? channels[0])?.id;
  t.check(
    'Frühe Datei: startet, sobald der Kanal da ist',
    draft?.channelId === expectedChannel && draft?.filename === 'clip.mp4',
    JSON.stringify(draft),
  );
  t.check('Hinweis verschwindet danach', !(await waiting.isVisible()));

  // Kanalliste scheitert: Meldung statt Stille
  const failing = await t.page();
  await failing.route('**/api/v1/channels/mine', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'E2E', message: 'kaputt' } }),
    }),
  );
  await failing.goto(`${t.base}/upload`);
  await failing.waitForLoadState('networkidle');
  const failText = await toastText(failing, () => chooseFile(failing, clip));
  t.check(
    'Kanalliste fehlt: Meldung statt Stille',
    failText.includes('Deine Kanäle konnten nicht geladen werden'),
    failText,
  );
  t.noErrors('Upload vor der Kanalliste');
}
