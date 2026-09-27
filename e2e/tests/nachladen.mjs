// Selten Gebrauchtes kommt nachgeladen statt im Start-Bundle ($lib/lazy.svelte.ts,
// Root-Layout): Fernbedienung, Cast-Empfänger, Watch Party, Teilen samt QR,
// Menü-Renderer, Playlist-Dialog, Warteschlange. Startseite 132 → 99 kB gzip.
// Geprüft: Die Startseite fordert diese Teile nicht an — und trotzdem
// funktioniert alles, auch eine Watch Party über das Neuladen hinweg.
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Chunk-Dateien der nachgeladenen Module aus dem Vite-Manifest. Über den
 * Chunk-NAMEN: Module, die Seiten auch statisch importieren (Player → Cast-
 * Empfänger, Watch-Seite → Party), legt Rolldown in gemeinsame Chunks ohne
 * eigenen Pfad-Schlüssel.
 */
function lazyChunks() {
  const manifest = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        '../../apps/web/.svelte-kit/output/client/.vite/manifest.json',
      ),
      'utf8',
    ),
  );
  const modules = {
    Fernbedienung: 'tvRemote',
    'Cast-Empfänger': 'receiver.svelte',
    'Watch Party': 'party.svelte',
    Teilen: 'ShareDialog',
  };
  const byName = (name) => Object.values(manifest).find((entry) => entry.name === name)?.file;
  return Object.fromEntries(Object.entries(modules).map(([label, name]) => [label, byName(name)]));
}

export default async function (t) {
  const { ids } = t.data;
  const chunks = lazyChunks();
  t.check(
    'Nachgeladene Module sind eigene Chunks',
    Object.values(chunks).every(Boolean),
    JSON.stringify(chunks),
  );

  // Startseite: nichts davon im Start
  const page = await t.page({ viewport: { width: 1400, height: 900 } });
  const requested = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  await page.goto(`${t.base}/`);
  await page.waitForLoadState('networkidle');
  const loadedEarly = Object.entries(chunks)
    .filter(([, file]) => requested.some((p) => p.endsWith(file)))
    .map(([name]) => name);
  t.check(
    'Startseite lädt Fernbedienung, Cast, Party und Teilen nicht',
    loadedEarly.length === 0,
    loadedEarly.join(', '),
  );

  // Menüs von VIDEO-Karten (Shorts haben keine Warteschlange): der nächste
  // Vorfahr eines /watch/-Links, der einen Menüknopf enthält
  const cardMenu = page
    .locator(
      `xpath=//a[starts-with(@href,'/watch/')]/ancestor::div[.//button[@aria-label='Weitere Optionen']][1]//button[@aria-label='Weitere Optionen']`,
    )
    .first();

  // Kartenmenü → Playlist-Dialog (Menü-Renderer und Dialog kommen nachgeladen)
  await cardMenu.click();
  await page.getByRole('button', { name: 'Zu Playlist' }).click();
  const saveDialog = page.getByRole('dialog', { name: 'In Playlist speichern' });
  await saveDialog.waitFor({ timeout: 5000 }).catch(() => {});
  t.check('Kartenmenü + Playlist-Dialog', await saveDialog.isVisible());
  await page.keyboard.press('Escape');
  await saveDialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});

  // Kartenmenü → Warteschlange: das Panel erscheint (ebenfalls nachgeladen)
  await cardMenu.click();
  await page.getByRole('button', { name: 'Zur Warteschlange' }).click();
  const queue = page.getByText('Warteschlange', { exact: false }).last();
  await queue.waitFor({ timeout: 5000 }).catch(() => {});
  t.check('Kartenmenü + Warteschlange', await queue.isVisible());
  await page.evaluate(() => localStorage.removeItem('mt_queue'));

  // Watch-Seite: Teilen mit QR-Code
  await page.goto(`${t.base}/watch/${ids.V1}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Teilen', exact: true }).click();
  const share = page.getByRole('dialog', { name: 'Teilen' });
  await share.waitFor({ timeout: 5000 }).catch(() => {});
  t.check(
    'Teilen-Dialog mit QR-Code',
    (await share.isVisible()) && (await share.locator('svg path').count()) > 0,
  );
  t.check(
    '… lädt den Teilen-Chunk erst jetzt',
    requested.some((p) => p.endsWith(chunks.Teilen)),
  );
  await page.keyboard.press('Escape');

  // Watch Party starten, neu laden, auf der Startseite weiter „läuft"
  await page.locator('button[aria-label="Gemeinsam ansehen"]:visible').first().click();
  const panel = page.locator('[data-party-panel]');
  await panel.waitFor({ timeout: 8000 }).catch(() => {});
  t.check('Watch Party startet', await panel.isVisible());
  await page.reload();
  await page.waitForLoadState('networkidle');
  await panel.waitFor({ timeout: 8000 }).catch(() => {});
  t.check('Watch Party übersteht das Neuladen (Watch-Seite)', await panel.isVisible());

  await page.goto(`${t.base}/`);
  const running = page.getByText('Watch Party läuft');
  await running.waitFor({ timeout: 8000 }).catch(() => {});
  t.check('Startseite setzt die gemerkte Party fort (Minileiste)', await running.isVisible());
  await page.getByRole('button', { name: 'Verlassen' }).click();
  await running.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  t.check('Party verlassen', !(await running.isVisible()));

  t.noErrors('Nachgeladene Bausteine');
}
