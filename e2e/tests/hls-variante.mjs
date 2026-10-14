// Eigene Videos spielen mit hls.js/light (#lib/hls.ts): 110 statt 172 kB gzip
// bei jedem Abspielen. Die Runner-Ausgabe hat den Ton im Segment, dafür reicht
// die leichte Variante. Nur sie kann aber KEINE getrennte Tonspur — fremde
// Quellen und Live laden deshalb weiter die volle (dort liefe das Bild stumm).
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Dateinamen der beiden hls.js-Chunks aus dem Vite-Manifest des Builds */
function hlsChunks() {
  const manifest = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        '../../apps/web/.svelte-kit/output/client/.vite/manifest.json',
      ),
      'utf8',
    ),
  );
  const find = (suffix) => Object.entries(manifest).find(([key]) => key.endsWith(suffix))?.[1].file;
  return { light: find('hls.js/dist/hls.light.mjs'), full: find('hls.js/dist/hls.mjs') };
}

export default async function (t) {
  const { light, full } = hlsChunks();
  t.check('Build enthält beide hls.js-Varianten', Boolean(light && full), `${light} ${full}`);

  const page = await t.page();
  const requested = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));
  await page.goto(`${t.base}/watch/${t.data.ids.V1}`);
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1, null, {
    timeout: 15_000,
  });
  await page.evaluate(() => void document.querySelector('video')?.play());
  await page
    .waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 1.5, null, {
      timeout: 15_000,
    })
    .catch(() => {});
  const state = await page.evaluate(() => {
    const video = document.querySelector('video');
    return video
      ? { time: video.currentTime, audioBytes: video.webkitAudioDecodedByteCount ?? -1 }
      : null;
  });

  t.check(
    'Watch-Seite lädt hls.js/light',
    requested.some((p) => p.endsWith(light)),
    requested.filter((p) => p.includes('/_app/')).join(' '),
  );
  t.check('… und nicht die volle Variante', !requested.some((p) => p.endsWith(full)));
  t.check(
    'Eigenes Video läuft mit Ton',
    state !== null && state.time > 1.5 && state.audioBytes > 0,
    JSON.stringify(state),
  );
  t.noErrors('hls.js-Variante');
}
