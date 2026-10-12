// Studio → Video bearbeiten: Das Format (Short/Video) wirkt beim Speichern
// sofort — und die Seite zeigt das auch ohne Neuladen: Videolink (/watch ↔
// /shorts), Format des Vorschaubilds (16:9 ↔ 9:16), Einstufung und der Reiter
// „Short erstellen" hängen am geladenen Video. Früher blieb all das bis F5 auf
// dem alten Stand, weil nach dem Speichern niemand das Video neu holte.

async function patchVideo(t, id, body) {
  const res = await fetch(`${t.apiBase}/api/v1/videos/${id}`, {
    method: 'PATCH',
    headers: { cookie: t.data.cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PATCH ${id} → ${res.status} ${await res.text()}`);
}

/** Was die Seite gerade über das Format sagt */
function shown(page, id) {
  return page.evaluate((videoId) => {
    const text = document.querySelector('main')?.textContent ?? '';
    return {
      shortsLink: !!document.querySelector(`a[href="/shorts/${videoId}"]`),
      watchLink: !!document.querySelector(`a[href="/watch/${videoId}"]`),
      portraitThumb: text.includes('Thumbnail (9:16)'),
      wideThumb: text.includes('Thumbnail (16:9)'),
      shortTab: [...document.querySelectorAll('nav a')].some(
        (a) => a.textContent?.trim() === 'Short erstellen',
      ),
    };
  }, id);
}

export default async function (t) {
  const { V1 } = t.data.ids;
  const page = await t.page({ viewport: { width: 1400, height: 900 } });
  try {
    await page.goto(`${t.base}/studio/videos/${V1}`);
    await page.waitForLoadState('networkidle');
    const before = await shown(page, V1);
    t.check(
      'Vorher: Video mit /watch-Link, 16:9 und „Short erstellen"',
      before.watchLink && before.wideThumb && before.shortTab && !before.shortsLink,
      JSON.stringify(before),
    );

    const titleField = page.getByRole('textbox', { name: 'Titel', exact: true });
    const title = await titleField.inputValue();

    const loads = [];
    page.on('request', (request) => {
      if (request.method() === 'GET' && request.url().endsWith(`/api/v1/videos/${V1}`)) {
        loads.push(request.url());
      }
    });

    // Das Auswahlmenü schließt beim Scrollen — Feld vorher in die Mitte holen,
    // damit der Klick auf die Option nicht erst scrollen muss
    const format = page
      .locator('label', { has: page.getByText('Format', { exact: true }) })
      .locator('button[aria-haspopup="listbox"]');
    await format.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await format.click();
    await page.getByRole('option', { name: 'Short', exact: true }).click();
    await page.getByRole('button', { name: 'Speichern', exact: true }).click();
    await page
      .waitForFunction((id) => !!document.querySelector(`a[href="/shorts/${id}"]`), V1, {
        timeout: 5000,
      })
      .catch(() => {});

    const after = await shown(page, V1);
    t.check(
      'Nach dem Speichern ohne Neuladen: /shorts-Link, 9:16, kein „Short erstellen"',
      after.shortsLink && after.portraitThumb && !after.shortTab && !after.watchLink,
      JSON.stringify(after),
    );
    t.check(
      'Dafür wird nur das Video neu geholt, die Seite bleibt',
      loads.length >= 1 && page.url().endsWith(`/studio/videos/${V1}`),
      `${loads.length} Abrufe, ${page.url()}`,
    );
    t.check(
      'Formularfelder behalten ihren Stand',
      (await titleField.inputValue()) === title,
      await titleField.inputValue(),
    );
    t.noErrors('Format im Studio');
  } finally {
    // Spätere Tests erwarten V1 als normales Video
    await patchVideo(t, V1, { shortPreference: 'video' });
  }
}
