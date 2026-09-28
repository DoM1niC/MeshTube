// Zurück zur Kanalseite: Wer im Shorts-Reiter einen Short öffnet und zurückgeht,
// landet im selben Reiter an derselben Stelle — auch hinter nachgeladenen Seiten
// (Snapshot der Kanalseite + Scroll-Wiederherstellung im Root-Layout). Am Desktop
// scrollt das Fenster, auf dem Handy <main>: beide Wege.

const SHORTS = 40; // Seitengröße 24 ⇒ genau eine nachgeladene Seite
const CARDS = 'main a[href^="/shorts/zr-"]';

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

/** Lage des Shorts im Bild und beide Scroll-Werte (Fenster, <main>) */
function position(target) {
  return target.evaluate((el) => ({
    top: Math.round(el.getBoundingClientRect().top),
    window: Math.round(window.scrollY),
    main: Math.round(document.querySelector('main').scrollTop),
  }));
}

async function backToChannel(t, { label, viewport, scroller }) {
  const page = await t.page({ viewport });
  await page.goto(`${t.base}/channel/@zurueck`);
  const tab = (name) => page.getByRole('button', { name, exact: true });
  t.check(
    `${label}: neuer Aufruf beginnt in der Übersicht`,
    (await tab('Übersicht').getAttribute('aria-pressed')) === 'true',
  );

  await tab('Shorts').click();
  const cards = page.locator(CARDS);
  await cards.first().waitFor();
  // Ganz nach unten: die zweite Seite lädt nach
  await page.evaluate(() => {
    const main = document.querySelector('main');
    main.scrollTo(0, main.scrollHeight);
    window.scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForFunction(
    ([selector, n]) => document.querySelectorAll(selector).length === n,
    [CARDS, SHORTS],
  );

  // Einen Short aus der nachgeladenen Seite in die Mitte holen und öffnen
  const target = page.locator('main a[href^="/shorts/zr-34"]');
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  const before = await position(target);
  await target.click();
  await page.waitForURL(/\/shorts\/zr-34/);
  await page.waitForSelector('video');
  await page.waitForTimeout(500);

  await page.goBack();
  await page.waitForFunction(
    () =>
      location.pathname === '/channel/@zurueck' &&
      [...document.querySelectorAll('main button')].some(
        (button) => button.textContent.trim() === 'Übersicht',
      ),
  );
  await page.waitForTimeout(400);

  t.check(
    `${label}: Shorts-Reiter wieder aktiv`,
    (await tab('Shorts').getAttribute('aria-pressed')) === 'true',
  );
  const count = await cards.count();
  t.check(`${label}: nachgeladene Seite ist noch da`, count === SHORTS, `${count} Shorts`);
  const after = await position(target);
  t.check(
    `${label}: dieselbe Stelle (${scroller} bei ${before[scroller]} px)`,
    before[scroller] > 500 &&
      Math.abs(after[scroller] - before[scroller]) <= 2 &&
      Math.abs(after.top - before.top) <= 2,
    `${JSON.stringify(before)} → ${JSON.stringify(after)}`,
  );
  t.noErrors(label);
}

export default async function (t) {
  // Eigener Kanal mit genug Shorts zum Scrollen und Nachladen — die Testdaten
  // haben nur drei. Per SQL gleich „fertig transkodiert" (wie lib/seed.mjs),
  // Medien von Short 1; am Ende wieder weg, damit spätere Tests dieselben
  // Listen sehen.
  const channel = await api(t, 'POST', '/api/v1/channels', {
    name: 'Zurück-Test',
    handle: 'zurueck',
  });
  try {
    const now = Date.now();
    await t.sql(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO videos (id, channel_id, title, visibility, status, is_short, short_preference,
         duration_seconds, width, height, hls_path, thumbnail_path, published_at, created_at)
       SELECT printf('zr-%02d', i), ?, 'Zurück ' || i, 'public', 'ready', 1, 'short', 6, 360, 640,
         s.hls_path, s.thumbnail_path, ? - i * 60000, ? - i * 60000
       FROM n, (SELECT hls_path, thumbnail_path FROM videos WHERE id = ?) AS s`,
      [SHORTS, channel.id, now, now, t.data.ids.S1],
    );

    await backToChannel(t, {
      label: 'Desktop',
      viewport: { width: 1400, height: 900 },
      scroller: 'window',
    });
    await backToChannel(t, {
      label: 'Handy',
      viewport: { width: 390, height: 844 },
      scroller: 'main',
    });
  } finally {
    await api(t, 'DELETE', `/api/v1/channels/${channel.id}`);
  }
}
