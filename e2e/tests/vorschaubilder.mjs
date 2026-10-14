// Vorschaubilder in passender Größe (#lib/thumbs, services/thumbVariants.ts):
// Karten laden per srcset eine kleine Variante statt des 1280er Originals.

const THUMB = /\/media\/videos\/[^/]+\/(?:thumbs\/thumb-\d+|thumb-custom-\d+)\.webp/;

async function measure(t, page, path) {
  const loaded = new Map();
  page.on('response', async (response) => {
    if (!THUMB.test(response.url())) return;
    const body = await response.body().catch(() => null);
    if (body) loaded.set(response.url(), body.length);
  });
  await page.goto(`${t.base}${path}`);
  await page.waitForLoadState('networkidle');
  // Einmal ganz nach unten: lazy geladene Bilder kommen dazu
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(800);
  await page.waitForLoadState('networkidle');

  const urls = [...loaded.keys()];
  const bytes = [...loaded.values()].reduce((sum, n) => sum + n, 0);
  // Zum Vergleich: dieselben Bilder als Original
  const originals = await Promise.all(
    [...new Set(urls.map((url) => url.replace(/[?&]w=\d+/, '')))].map((url) =>
      fetch(url).then(async (res) => (await res.arrayBuffer()).byteLength),
    ),
  );
  const originalBytes = originals.reduce((sum, n) => sum + n, 0);
  return { urls, bytes, originalBytes };
}

export default async function (t) {
  const desktop = await t.page({ viewport: { width: 1400, height: 900 } });
  const home = await measure(t, desktop, '/');
  t.info(
    `Startseite (1400 px): ${home.urls.length} Vorschaubilder, ${(home.bytes / 1024).toFixed(0)} kB ` +
      `statt ${(home.originalBytes / 1024).toFixed(0)} kB`,
  );
  t.check('Startseite lädt Vorschaubilder', home.urls.length >= 6, String(home.urls.length));
  t.check(
    'Alle Vorschaubilder als kleine Variante (?w=)',
    home.urls.every((url) => /[?&]w=(320|640)/.test(url)),
    home.urls.filter((url) => !/[?&]w=/.test(url)).join(' '),
  );
  t.check('Deutlich weniger Bytes (unter der Hälfte)', home.bytes < home.originalBytes / 2);

  // Watch-Seite: Das Poster des laufenden Videos bleibt das Original (groß
  // angezeigt), alles in der rechten Spalte kommt als kleine Variante
  const watch = await t.page();
  const related = await measure(t, watch, `/watch/${t.data.ids.V1}`);
  const others = related.urls.filter((url) => !url.includes(t.data.ids.V1));
  t.check(
    'Watch-Seite: Poster im Original, rechte Spalte als kleine Variante',
    related.urls.some((url) => url.includes(t.data.ids.V1) && !/[?&]w=/.test(url)) &&
      others.length > 0 &&
      others.every((url) => /[?&]w=(320|640)/.test(url)),
    related.urls.join(' '),
  );
  t.noErrors('Vorschaubilder');
}
