// Content-Security-Policy: Svelte spielt Lade-/Fehlerereignisse, die vor der
// Hydration kommen, über den Inline-Handler `this.__e=event` nach. Die CSP
// erlaubt genau diesen Handler per Hash (svelte.config.js) — sonst blieben
// kaputte Vorschaubilder kaputt und die Konsole voller CSP-Meldungen.
import { rmSync } from 'node:fs';
import path from 'node:path';

export default async function (t) {
  const { ids } = t.data;

  const res = await fetch(`${t.base}/`);
  const csp = res.headers.get('content-security-policy') ?? '';
  t.check(
    'CSP erlaubt nur den Svelte-Handler (unsafe-hashes + Hash, kein unsafe-inline)',
    /script-src[^;]*'unsafe-hashes'[^;]*'sha256-7dQwUgLau1NFCCGjfn9FsYptB6ZtWxJin6VohGIu20I='/.test(
      csp,
    ) && !/script-src[^;]*'unsafe-inline'/.test(csp),
    csp,
  );

  // Shorts-Feed aus dem Server-Bild: das Vorschaubild lädt vor der Hydration
  const shorts = await t.page();
  await shorts.goto(`${t.base}/shorts/${ids.S3}`);
  await shorts.waitForSelector('video');
  await shorts.waitForTimeout(1000);
  t.noErrors('Shorts-Feed ohne CSP-Meldungen');

  // Kaputtes Vorschaubild im Server-Bild → nach der Hydration die Ersatzgrafik
  rmSync(path.join(t.mediaDir, 'videos', ids.V3, 'thumbs', 'thumb-1.webp'));
  const page = await t.page();
  await page.goto(`${t.base}/tag/see`);
  const card = page.locator('a.mt-card', { hasText: 'Video 3' });
  await card.waitFor();
  await page.waitForTimeout(800);
  t.check(
    'Kaputtes Vorschaubild: Ersatzgrafik statt Bild-Platzhalter',
    (await card.locator('img').count()) === 0,
  );
  t.noErrors('Ersatzgrafik');
}
