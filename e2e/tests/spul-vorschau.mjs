// Vorschaubilder beim Spulen (Bildstreifen vom Runner, `videos.storyboard`): Beim
// Fahren über die Leiste zeigt der Tooltip die Kachel der Stelle — derselbe
// Ausschnitt, den die Zeit darunter nennt — und bleibt am Rand innerhalb der Leiste.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';

// 6-s-Testclip: 6 Kacheln à 1 s, 3 Spalten × 2 Zeilen (wie der Runner: zeilenweise)
const SHEET = { tileWidth: 160, tileHeight: 90, columns: 3, rows: 2, count: 6, intervalSeconds: 1 };

export default async function (t) {
  const id = t.data.ids.V1;
  const dir = path.join(t.mediaDir, 'videos', id);
  const file = 'thumbs/storyboard-1.jpg';
  execFileSync('ffmpeg', [
    ...['-loglevel', 'error', '-y', '-i', path.join(dir, 'hls', 'v0', 'index.m3u8')],
    ...['-an', '-vf', 'fps=1,scale=160:90,tile=3x2', '-frames:v', '1', path.join(dir, file)],
  ]);
  await t.sql('UPDATE videos SET storyboard = ? WHERE id = ?', [
    JSON.stringify({ path: file, ...SHEET }),
    id,
  ]);

  try {
    const page = await t.page({ viewport: { width: 1400, height: 900 } });
    let sheetStatus = 0;
    page.on('response', (response) => {
      if (response.url().includes('/storyboard-1.jpg')) sheetStatus = response.status();
    });
    await page.goto(`${t.base}/watch/${id}`);
    const bar = page.getByRole('slider', { name: 'Fortschritt' });
    await page.locator('video').first().hover();
    await bar.waitFor({ state: 'visible' });
    const box = await bar.boundingBox();
    if (!box) throw new Error('Fortschrittsleiste ohne Maße');
    const y = box.y + box.height / 2;

    // 3,2 s von 6 s → nächstgelegene Kachel 3 = erste Spalte, zweite Zeile
    await page.mouse.move(box.x + box.width * (3.2 / 6), y);
    const tile = page.locator('[role="slider"] div[style*="storyboard-1.jpg"]');
    await tile.waitFor({ state: 'visible', timeout: 5000 });
    const style = (await tile.getAttribute('style')) ?? '';
    t.check('Tooltip zeigt den Bildstreifen', style.includes(`/media/videos/${id}/${file}`), style);
    t.check(
      'Ausschnitt der Kachel an der Stelle (Spalte 1, Zeile 2)',
      /background-position:\s*0px -90px/.test(style),
      style,
    );
    const label = await tile.locator('xpath=..').innerText();
    t.check('Tooltip nennt die Zeit dazu', label.includes('0:03'), JSON.stringify(label));
    await page.waitForTimeout(300);
    t.check('Bildstreifen geladen', sheetStatus === 200, String(sheetStatus));

    // Ganz rechts und ganz links: Der Tooltip ragt nicht aus der Leiste
    const tooltip = tile.locator('xpath=..');
    await page.mouse.move(box.x + box.width - 2, y);
    const right = await tooltip.boundingBox();
    await page.mouse.move(box.x + 2, y);
    const left = await tooltip.boundingBox();
    t.check(
      'Tooltip bleibt am Rand in der Leiste',
      !!right && !!left && right.x + right.width <= box.x + box.width + 1 && left.x >= box.x - 1,
      JSON.stringify({ bar: [box.x, box.x + box.width], right, left }),
    );

    // Ohne Bildstreifen (Shorts, föderiert, nicht nachgerüstet): nur die Zeit
    const other = await t.page({ viewport: { width: 1400, height: 900 } });
    await other.goto(`${t.base}/watch/${t.data.ids.V2}`);
    const otherBar = other.getByRole('slider', { name: 'Fortschritt' });
    await other.locator('video').first().hover();
    await otherBar.waitFor({ state: 'visible' });
    const otherBox = await otherBar.boundingBox();
    if (otherBox) await other.mouse.move(otherBox.x + otherBox.width / 2, otherBox.y + otherBox.height / 2);
    await other.waitForTimeout(300);
    t.check(
      'Ohne Bildstreifen kein Vorschaubild',
      (await other.locator('[role="slider"] div[style*="background-image"]').count()) === 0,
    );
    t.noErrors('Spul-Vorschau');
  } finally {
    await t.sql('UPDATE videos SET storyboard = NULL WHERE id = ?', [id]);
    rmSync(path.join(dir, file), { force: true });
  }
}
