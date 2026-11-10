// Mehrere Videos auf einmal hochladen und bearbeiten (#lib/uploadQueue):
// Alle Dateien einer Auswahl landen in der Warteschlange, höchstens drei
// übertragen gleichzeitig, jedes Video hat sein eigenes Formular — auch
// während die anderen noch laufen —, „Auf alle übertragen" kopiert die
// Einstellungen, „Alle speichern" speichert jedes einzeln. Wer die Seite
// verlässt, bricht nichts ab: Die Leiste unten zeigt den Stand und führt zurück.

/** Anfang einer MP4-Datei (ftyp) plus Füllbytes — der Server prüft nur den Container. */
function fakeMp4(fill) {
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom'),
    Buffer.alloc(12),
    Buffer.alloc(64 * 1024, fill),
  ]);
}
const clip = (name, fill) => ({ name, mimeType: 'video/mp4', buffer: fakeMp4(fill) });

async function api(t, method, path) {
  const res = await fetch(`${t.apiBase}${path}`, { method, headers: { cookie: t.data.cookie } });
  return res.ok && method === 'GET' ? res.json() : null;
}

export default async function (t) {
  const page = await t.page({ viewport: { width: 1400, height: 900 } });
  const created = [];
  page.on('response', async (res) => {
    if (res.request().method() === 'POST' && res.url().endsWith('/api/v1/videos') && res.ok()) {
      created.push((await res.json()).id);
    }
  });
  // Übertragungen bremsen: So lässt sich zählen, wie viele gleichzeitig laufen
  let delay = 700;
  let inflight = 0;
  let maxInflight = 0;
  await page.route('**/api/v1/upload/**', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    await new Promise((resolve) => setTimeout(resolve, delay));
    inflight--;
    await route.continue();
  });

  try {
    await page.goto(`${t.base}/upload`);
    await page.waitForLoadState('networkidle');
    await page
      .locator('input[type="file"]')
      .setInputFiles([
        clip('eins.mp4', 1),
        clip('zwei.mp4', 2),
        clip('drei.mp4', 3),
        clip('vier.mp4', 4),
      ]);
    const items = page.locator('section[aria-labelledby="upload-queue-heading"] li');
    await items.nth(3).waitFor({ timeout: 5000 });
    t.check('Alle vier Dateien in der Warteschlange', (await items.count()) === 4);

    // Bearbeiten, während die Übertragungen laufen — jedes Video für sich
    const title = page.getByRole('textbox', { name: 'Titel', exact: true });
    await items.nth(1).locator('button').first().click();
    await title.fill('Zweites Video');
    await items.nth(0).locator('button').first().click();
    await title.fill('Erstes Video');
    t.check(
      'Titel bleiben je Video erhalten',
      (await items.nth(1).innerText()).includes('Zweites Video') &&
        (await title.inputValue()) === 'Erstes Video',
    );

    // Einstellungen auf alle übertragen
    const tagField = page.getByPlaceholder('Tag eingeben, Enter drücken');
    await tagField.fill('serie');
    await tagField.press('Enter');
    await page.getByRole('button', { name: 'Auf alle übertragen' }).click();
    await items.nth(2).locator('button').first().click();
    await page.locator('form').getByText('#serie').waitFor({ timeout: 3000 });
    t.check('„Auf alle übertragen" setzt die Tags im dritten Video', true);
    t.check('Titel bleibt beim Übertragen je Video', (await title.inputValue()) === 'drei');

    await page.getByText('4 von 4 hochgeladen').waitFor({ timeout: 30000 });
    t.check(
      'Höchstens drei Übertragungen gleichzeitig, aber mehr als eine',
      maxInflight >= 2 && maxInflight <= 3,
      `gleichzeitig: ${maxInflight}`,
    );

    await page.getByRole('button', { name: 'Alle speichern (4)' }).click();
    await page.getByText('4 Videos gespeichert.').waitFor({ timeout: 10000 });
    const videos = await Promise.all(created.map((id) => api(t, 'GET', `/api/v1/videos/${id}`)));
    const titles = videos.map((v) => v?.title).sort();
    t.check(
      'Server hat alle vier mit ihren eigenen Titeln',
      JSON.stringify(titles) === JSON.stringify(['Erstes Video', 'Zweites Video', 'drei', 'vier']),
      JSON.stringify(titles),
    );
    t.check(
      'Server hat die übertragenen Tags bei allen',
      videos.every((v) => v?.tags?.includes('serie')),
      JSON.stringify(videos.map((v) => v?.tags)),
    );
    t.check(
      'Gespeichert = nicht mehr privat',
      videos.every((v) => v?.visibility === 'public'),
      JSON.stringify(videos.map((v) => v?.visibility)),
    );
    t.noErrors('Mehrfach-Upload');

    // Seite verlassen, während noch hochgeladen wird
    delay = 2500;
    await page.locator('input[type="file"]').setInputFiles([clip('fuenf.mp4', 5)]);
    await items.nth(4).waitFor({ timeout: 5000 });
    await page.getByText('Lädt hoch … 0 %').waitFor({ timeout: 5000 });
    await page.locator('header a[href="/"]').first().click();
    await page.waitForURL(`${t.base}/`);
    const bar = page.locator('[data-upload-minibar]');
    await bar.waitFor({ timeout: 5000 });
    t.check('Leiste zeigt den laufenden Upload', (await bar.innerText()).includes('Lädt hoch'));
    await bar.getByText('Details noch nicht gespeichert').waitFor({ timeout: 15000 });
    t.check('Upload lief auf der Startseite weiter', true);
    await bar.getByRole('button').first().click();
    await page.waitForURL(`${t.base}/upload`);
    await page.getByText('5 von 5 hochgeladen').waitFor({ timeout: 5000 });
    t.check('Zurück auf der Upload-Seite: dieselbe Warteschlange', (await items.count()) === 5);
    t.noErrors('Upload beim Seitenwechsel');
  } finally {
    for (const id of created) await api(t, 'DELETE', `/api/v1/videos/${id}`);
  }
}
