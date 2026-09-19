// Generiert App-Icons (rotes abgerundetes Quadrat + weißes Play-Dreieck,
// analog zum Topbar-Logo) und einfarbige Splash-Screens (#0e0e10) direkt in
// die Android-res-Ordner. Aufruf: pnpm --filter @meshtube/mobile icons
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const res = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../android/app/src/main/res',
);

const ACCENT = '#f43f5e'; // --color-accent
const SURFACE = '#0e0e10'; // --color-surface

/** Volles Icon: roter Rounded-Rect füllt die Fläche, weißes Play-Dreieck. */
function launcherSvg(size, { round = false } = {}) {
  const r = round ? size / 2 : size * 0.2;
  // Dreieck ~ 38 % der Kantenlänge, optisch leicht nach rechts versetzt
  const cx = size * 0.54;
  const cy = size / 2;
  const h = size * 0.38;
  const w = h * 0.9;
  const points = [
    [cx - w / 2, cy - h / 2],
    [cx + w / 2, cy],
    [cx - w / 2, cy + h / 2],
  ]
    .map((p) => p.map((n) => n.toFixed(2)).join(','))
    .join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
  <rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="${ACCENT}"/>
  <polygon points="${points}" fill="#ffffff"/>
</svg>`;
}

/** Adaptive-Icon-Foreground: nur das Dreieck, transparent, in der Safe-Zone. */
function foregroundSvg(size) {
  const cx = size * 0.53;
  const cy = size / 2;
  const h = size * 0.3; // Safe-Zone: innere ~61 % des Adaptive-Rasters
  const w = h * 0.9;
  const points = [
    [cx - w / 2, cy - h / 2],
    [cx + w / 2, cy],
    [cx - w / 2, cy + h / 2],
  ]
    .map((p) => p.map((n) => n.toFixed(2)).join(','))
    .join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
  <polygon points="${points}" fill="#ffffff"/>
</svg>`;
}

/**
 * Android-TV-Banner (320×180 px = xhdpi): Logo-Kachel + Schriftzug auf der
 * dunklen Fläche. Der TV-Launcher zeigt ihn statt des Icons — ohne Banner
 * erscheint die App dort nur als nacktes Icon mit abgeschnittenem Namen.
 * Schrift: Inter, wie die Web-Oberfläche (fontconfig muss sie finden, sonst
 * fällt librsvg auf die Systemschrift zurück).
 */
function tvBannerSvg() {
  const w = 320;
  const h = 180;
  const tile = 64;
  const gap = 16;
  const textWidth = 170; // „MeshTube" in Inter Bold 36px, gemessen
  const left = Math.round((w - tile - gap - textWidth) / 2);
  const top = (h - tile) / 2;
  const logo = launcherSvg(tile)
    .replace(/^<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <rect width="${w}" height="${h}" fill="${SURFACE}"/>
  <g transform="translate(${left} ${top})">${logo}</g>
  <text x="${left + tile + gap}" y="${h / 2}" dominant-baseline="central"
    font-family="Inter, sans-serif" font-size="36" font-weight="700"
    letter-spacing="-0.5" fill="#ffffff">MeshTube</text>
</svg>`;
}

async function png(svg, file) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, await sharp(Buffer.from(svg)).png().toBuffer());
  console.log('✓', path.relative(res, file));
}

// Launcher-Icons (legacy PNGs) + Adaptive-Foregrounds
const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [density, scale] of Object.entries(densities)) {
  const dir = path.join(res, `mipmap-${density}`);
  const base = 48 * scale; // Launcher-Raster: 48dp
  const fg = 108 * scale; // Adaptive-Raster: 108dp
  await png(launcherSvg(base), path.join(dir, 'ic_launcher.png'));
  await png(launcherSvg(base, { round: true }), path.join(dir, 'ic_launcher_round.png'));
  await png(foregroundSvg(fg), path.join(dir, 'ic_launcher_foreground.png'));
}

// Splash: einfarbig --color-surface (Capacitor-Template-Dateien überschreiben)
const splashDirs = [
  ['drawable', 480, 320],
  ['drawable-land-mdpi', 480, 320],
  ['drawable-land-hdpi', 800, 480],
  ['drawable-land-xhdpi', 1280, 720],
  ['drawable-land-xxhdpi', 1600, 960],
  ['drawable-land-xxxhdpi', 1920, 1280],
  ['drawable-port-mdpi', 320, 480],
  ['drawable-port-hdpi', 480, 800],
  ['drawable-port-xhdpi', 720, 1280],
  ['drawable-port-xxhdpi', 960, 1600],
  ['drawable-port-xxxhdpi', 1280, 1920],
];
for (const [dir, w, h] of splashDirs) {
  const file = path.join(res, dir, 'splash.png');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    await sharp({
      create: { width: w, height: h, channels: 4, background: SURFACE },
    })
      .png()
      .toBuffer(),
  );
  console.log('✓', path.relative(res, file));
}

// Android TV: Banner für den Leanback-Launcher (Manifest: android:banner)
await png(tvBannerSvg(), path.join(res, 'drawable-xhdpi', 'tv_banner.png'));

console.log('Fertig — Icons, Splash & TV-Banner generiert.');
