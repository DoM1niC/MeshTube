// Admin, Studio, Upload und API-Token in englischer Oberfläche: kein fest
// eingebautes Deutsch mehr — weder im sichtbaren Text noch in Platzhaltern,
// aria-label/title (Screenreader, Tooltips). Dazu keine rohen Schlüssel.

/** Wörter, die nur im Deutschen vorkommen (plus Umlaute/ß) */
const GERMAN =
  /[äöüÄÖÜß]|\b(?:und|der|das|nicht|mit|für|oder|ist|wird|werden|kein|keine|noch|auch|sich|bei|nach|einen|einem|eine|Einstellungen|Speichern|Löschen|Nutzer|Kanal|Abbrechen|Hochladen|Sichtbarkeit|Beschreibung|Zuschauer|Aufrufe|Verarbeitung|Fehlgeschlagen|Warteschlange|Bereit|Entfernen|Hinzufügen|Bearbeiten|Schließen|Suchen|Gespeichert|Speicher|Kontingent|unbegrenzt|Anmeldung|Registrierung|Mitteilungen|Rechtliches|Titel|Kategorie|Abonnenten|Kommentare|Einladen|Zeitraum|Gesamt|Tage|Monate|Woche|Datei|importieren|Vorschau|Zugangsdaten|Schlüssel|Aufnahme|Kapitel|Bereich)\b/;
const RAW_KEY =
  /\b(?:admin|studio|upload|live|apiTokens|analytics|picker|common|error|settings|channel)\.[a-z][A-Za-z0-9]+\b/;

/** Sichtbarer Text + Beschriftungs-Attribute der Seite */
function collectTexts(page) {
  return page.evaluate(() => {
    const out = [document.body.innerText];
    for (const el of document.querySelectorAll('[placeholder], [aria-label], [title], img[alt]')) {
      for (const attr of ['placeholder', 'aria-label', 'title', 'alt']) {
        const value = el.getAttribute(attr);
        if (value) out.push(`@${attr}: ${value}`);
      }
    }
    return out.join('\n');
  });
}

function findings(text) {
  const hits = [];
  for (const line of text.split('\n')) {
    // Slugs sind Daten (Standardkategorien aus Migration 0022), keine Beschriftung
    if (/^\/[a-z0-9-]+$/.test(line.trim())) continue;
    if (GERMAN.test(line) || RAW_KEY.test(line)) hits.push(line.trim().slice(0, 120));
  }
  return [...new Set(hits)];
}

export default async function (t) {
  const page = await t.page({ locale: 'en-US' });
  const [channel] = await (await page.request.get(`${t.base}/api/v1/channels/mine`)).json();
  const video = t.data.ids.V1;

  const settingsSections = [
    'instanz',
    'anmeldung',
    'medien',
    'foederation',
    'live',
    'mitteilungen',
    'rechtliches',
  ];
  const routes = [
    '/admin',
    '/admin/analytics',
    '/admin/users',
    '/admin/videos',
    '/admin/channels',
    '/admin/runners',
    '/admin/storage',
    '/admin/audit',
    '/admin/reports',
    '/admin/federation',
    '/admin/emotes',
    '/admin/categories',
    '/admin/live',
    ...settingsSections.map((section) => `/admin/settings?s=${section}`),
    '/studio',
    '/studio/channels',
    `/studio/channels/${channel.id}`,
    '/studio/analytics',
    '/studio/comments',
    '/studio/collabs',
    '/studio/subscribers',
    '/studio/live',
    `/studio/live/${channel.id}`,
    `/studio/videos/${video}`,
    `/studio/videos/${video}/editor`,
    `/studio/videos/${video}/short`,
    '/upload',
    '/settings/api-tokens',
  ];

  // Zusätzliche Zustände, die erst nach einem Klick erscheinen
  const interactions = {
    '/admin/runners': async () => {
      await page.getByRole('button', { name: 'Jobs & logs' }).click();
      await page.waitForTimeout(500);
    },
    '/upload': async () => {
      await page.getByRole('button', { name: 'Import whole channel' }).click();
      await page.waitForTimeout(300);
    },
  };

  const failures = [];
  for (const route of routes) {
    await page.goto(`${t.base}${route}`);
    await page.waitForLoadState('networkidle');
    let text = await collectTexts(page);
    const interact = interactions[route];
    if (interact) {
      await interact();
      text += `\n${await collectTexts(page)}`;
    }
    const hits = findings(text);
    if (hits.length) failures.push(`${route}: ${hits.join(' | ')}`);
  }
  t.check(
    `${routes.length} Admin-/Studio-Seiten auf Englisch ohne deutsche Reste`,
    failures.length === 0,
    failures.join('\n      '),
  );

  // Studio-Editor: Kategorien und eine Fehlermeldung des Servers
  await page.goto(`${t.base}/studio/videos/${video}`);
  await page.waitForLoadState('networkidle');
  // Standardkategorien (Migration 0022) in der Oberflächensprache
  // Der umschließende <label> gibt dem Knopf seinen Namen — daher über den Text
  await page.locator('button[aria-haspopup="listbox"]', { hasText: 'No category' }).click();
  // innerText hängt am Layout: Der Leerraum zwischen Beschriftung und Häkchen
  // zählt mal mit, mal nicht — geprüft wird die Sprache, nicht der Weißraum
  const options = (await page.getByRole('option').allInnerTexts()).map((o) => o.trim());
  t.check(
    'Standardkategorien auf Englisch',
    options.includes('Music') &&
      options.includes('Science & Technology') &&
      !options.includes('Musik'),
    options.join(', '),
  );

  await page.keyboard.press('Escape');

  // Meldungen des SERVERS kommen in der Sprache der Oberfläche
  const collab = page.getByPlaceholder('Search channel (name or @handle)');
  await collab.fill('@gibt-es-nicht');
  await collab.press('Enter');
  const toast = page.locator('[role="alert"]').filter({ hasText: /\S/ }).last();
  await toast.waitFor({ timeout: 5000 });
  const toastText = await toast.innerText();
  t.check(
    'Server-Fehler (unbekannter Kanal) als Toast auf Englisch',
    /channel/i.test(toastText) && !GERMAN.test(toastText),
    toastText,
  );

  // Gegenprobe: dieselbe Prüfung schlägt auf Deutsch an (der Detektor greift)
  const de = await t.page({ locale: 'de-DE' });
  await de.goto(`${t.base}/admin/settings?s=instanz`);
  await de.waitForLoadState('networkidle');
  t.check(
    'Gegenprobe: deutsche Oberfläche wird erkannt',
    findings(await collectTexts(de)).length > 0,
  );
  t.noErrors('Admin/Studio auf Englisch');
}
