// Abfragen im Takt ruhen, solange der Tab versteckt ist (#lib/poll.ts), und
// holen beim Zurückkehren sofort nach. Ohne Livestreaming fragt die Startseite
// gar nicht erst nach Live-Streams.

/** Sichtbarkeit so umschalten, wie der Browser es beim Tab-Wechsel tut */
async function setVisibility(page, state) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true });
    Object.defineProperty(document, 'hidden', { value: value === 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

function countRequests(page, pattern) {
  const counter = { n: 0 };
  page.on('request', (request) => {
    if (pattern.test(request.url())) counter.n++;
  });
  return counter;
}

export default async function (t) {
  const page = await t.page();
  // Autoplay aus: Die Testvideos sind 6 s lang — sonst ginge es mitten im
  // Messfenster zum nächsten Video, und der Takt begänne jedes Mal von vorn
  await page.addInitScript(() => localStorage.setItem('mt_autoplay_next', '0'));
  const stats = countRequests(page, /\/api\/v1\/videos\/[^/]+\/stats/);
  await page.goto(`${t.base}/watch/${t.data.ids.V1}`);
  // Der Takt beginnt erst nach der Hydration — erster Abruf also nach gut 8 s
  await page.waitForTimeout(12_000);
  const visibility = await page.evaluate(() => document.visibilityState);
  t.check('Sichtbar: /stats im 8-s-Takt', stats.n >= 1, `${stats.n} (${visibility})`);

  await setVisibility(page, 'hidden');
  const beforeHidden = stats.n;
  await page.waitForTimeout(17_000);
  t.check(
    'Versteckt: keine Abfragen',
    stats.n === beforeHidden,
    `${stats.n - beforeHidden} Abfragen`,
  );

  await setVisibility(page, 'visible');
  await page.waitForTimeout(1_000);
  t.check(
    'Wieder sichtbar: sofort nachgeholt',
    stats.n === beforeHidden + 1,
    String(stats.n - beforeHidden),
  );
  t.noErrors('Watch-Seite');

  const home = await t.page();
  const live = countRequests(home, /\/api\/v1\/live\/feed/);
  await home.goto(`${t.base}/`);
  await home.waitForTimeout(11_000);
  t.check('Startseite ohne Livestreaming: keine Live-Abfragen', live.n === 0, String(live.n));
  t.noErrors('Startseite');

  // Streamer-Dashboard: Live-Statistik im 3-s-Takt, aber nur im sichtbaren Tab
  const studio = await t.page();
  const [channel] = await (await studio.request.get(`${t.base}/api/v1/channels/mine`)).json();
  const liveStats = countRequests(studio, /\/api\/v1\/live\/studio\/[^/]+\/stats/);
  await studio.goto(`${t.base}/studio/live/${channel.id}`);
  await studio.waitForTimeout(7_000);
  t.check('Dashboard sichtbar: Statistik im 3-s-Takt', liveStats.n >= 3, String(liveStats.n));

  await setVisibility(studio, 'hidden');
  const beforeStudioHidden = liveStats.n;
  await studio.waitForTimeout(10_000);
  t.check(
    'Dashboard versteckt: keine Abfragen',
    liveStats.n === beforeStudioHidden,
    `${liveStats.n - beforeStudioHidden} Abfragen`,
  );

  await setVisibility(studio, 'visible');
  await studio.waitForTimeout(1_000);
  t.check(
    'Dashboard wieder sichtbar: sofort nachgeholt',
    liveStats.n === beforeStudioHidden + 1,
    String(liveStats.n - beforeStudioHidden),
  );
  t.noErrors('Streamer-Dashboard');
}
