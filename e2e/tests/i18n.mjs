// Sprachen (#lib/i18n): Die Wörterbücher kommen nachgeladen — jede Seite lädt
// nur die angezeigte Sprache. Auf dem Server rendert jede Anfrage in IHRER
// Sprache, auch wenn gleichzeitig Anfragen in einer anderen laufen.

/** Merkmale, die nur im jeweiligen Wörterbuch vorkommen (Kern bzw. Verwaltungsteil) */
const MARKER = {
  de: 'Liste verlassen',
  en: 'Leave list',
  deManage: 'Speicherstatistik konnte nicht geladen werden',
  enManage: 'Could not load the storage statistics',
};

async function loadedDictionaries(page) {
  const scripts = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => name.endsWith('.js')),
  );
  const bodies = await Promise.all(scripts.map((url) => fetch(url).then((res) => res.text())));
  return Object.fromEntries(
    Object.entries(MARKER).map(([name, marker]) => [
      name,
      bodies.filter((body) => body.includes(marker)).length,
    ]),
  );
}

export default async function (t) {
  for (const [locale, lang, search] of [
    ['de-DE', 'de', 'Suchen'],
    ['en-US', 'en', 'Search'],
  ]) {
    const page = await t.page({ guest: true, locale });
    await page.goto(`${t.base}/`);
    await page.waitForLoadState('networkidle');
    const placeholder = await page
      .locator('input[type="search"]')
      .first()
      .getAttribute('placeholder');
    const text = await page.locator('body').innerText();
    t.check(
      `${lang}: Oberfläche nach Browsersprache, ohne rohe Schlüssel`,
      placeholder === search && !/\b(?:nav|feed|common|card)\.[a-z][A-Za-z]+\b/.test(text),
      `${placeholder} / ${text.match(/\b(?:nav|feed|common|card)\.[a-z][A-Za-z]+\b/)?.[0] ?? ''}`,
    );
    const dictionaries = await loadedDictionaries(page);
    t.check(
      `${lang}: nur das eigene Wörterbuch geladen, ohne Verwaltungsteil`,
      dictionaries[lang] === 1 &&
        dictionaries[lang === 'de' ? 'en' : 'de'] === 0 &&
        dictionaries.deManage === 0 &&
        dictionaries.enManage === 0,
      JSON.stringify(dictionaries),
    );
  }
  t.noErrors('Browsersprache');

  // Verwaltungsteil: kommt erst mit Studio/Admin — auch beim Wechsel ohne
  // Neuladen (Client-Navigation) ohne leere Texte oder rohe Schlüssel
  const nav = await t.page({ locale: 'en-US' });
  await nav.goto(`${t.base}/`);
  await nav.waitForLoadState('networkidle');
  const before = await loadedDictionaries(nav);
  t.check(
    'Angemeldet auf der Startseite: kein Verwaltungsteil',
    before.en === 1 && before.enManage === 0,
    JSON.stringify(before),
  );
  await nav.evaluate(() => {
    const link = document.createElement('a');
    link.href = '/studio';
    document.body.append(link);
    link.click();
  });
  await nav.getByText('Studio — my videos').waitFor({ timeout: 5000 });
  const after = await loadedDictionaries(nav);
  const studioText = await nav.locator('body').innerText();
  const rawKey = studioText.match(/\b(?:studio|admin|upload|common|menu)\.[a-z][A-Za-z]+\b/)?.[0];
  t.check(
    'Studio per Client-Navigation: Verwaltungsteil nachgeladen, alle Texte da',
    after.enManage === 1 && after.deManage === 0 && !rawKey,
    `${JSON.stringify(after)} ${rawKey ?? ''}`,
  );
  t.noErrors('Wörterbuch-Teile');

  // Sprachwechsel in den Einstellungen: lädt die neue Sprache und schaltet um
  const page = await t.page({ locale: 'de-DE' });
  await page.goto(`${t.base}/settings`);
  await page.getByRole('button', { name: 'Anzeigesprache' }).click();
  await page.getByRole('option', { name: 'English' }).click();
  await page.getByText('Display language').waitFor({ timeout: 5000 });
  const cookies = await page.context().cookies();
  t.check(
    'Einstellungen: Wechsel auf Englisch ohne Neuladen, Wahl gespeichert',
    cookies.some((cookie) => cookie.name === 'mt_locale' && cookie.value === 'en'),
  );
  // … und der Server merkt sie sich — Push-Nachrichten und Mails entstehen ohne
  // Anfrage und gehen in dieser Sprache raus (users.locale)
  const serverLocale = () =>
    page.evaluate(() =>
      fetch('/api/v1/auth/me')
        .then((res) => res.json())
        .then((user) => user.locale),
    );
  let remembered = await serverLocale();
  for (let i = 0; i < 20 && remembered !== 'en'; i++) {
    await page.waitForTimeout(150);
    remembered = await serverLocale();
  }
  t.check('Server merkt die neue Sprache (Push, Mails)', remembered === 'en', String(remembered));
  await page.reload();
  await page.getByText('Display language').waitFor({ timeout: 5000 });
  t.check(
    'Nach dem Neuladen bleibt Englisch (Server liest das Cookie)',
    (await page.locator('html').getAttribute('lang')) === 'en',
  );
  t.noErrors('Sprachwechsel');

  // Gleichzeitige Server-Anfragen in beiden Sprachen: jede bekommt ihre eigene
  const results = await Promise.all(
    Array.from({ length: 24 }, (_, i) => {
      const lang = i % 2 === 0 ? 'de' : 'en';
      return fetch(`${t.base}/`, { headers: { 'accept-language': lang } })
        .then((res) => res.text())
        .then((html) => ({ lang, html }));
    }),
  );
  const mixed = results.filter(
    ({ lang, html }) => !html.includes(`placeholder="${lang === 'de' ? 'Suchen' : 'Search'}"`),
  );
  t.check(
    'Gleichzeitige Anfragen: jede Seite in ihrer Sprache',
    mixed.length === 0,
    `${mixed.length} von ${results.length} in der falschen Sprache`,
  );
}
