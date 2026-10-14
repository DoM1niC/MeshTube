// Browser-Tests gegen eine eigene Wegwerf-Instanz — nichts davon berührt ./data.
//
//   pnpm e2e                  alle Tests (baut vorher das Web)
//   pnpm e2e --skip-build     vorhandenes apps/web/build verwenden
//   pnpm e2e listen           nur Tests, deren Dateiname „listen" enthält
//
// Startet: Valkey (Docker, eigener Container), die API (tsx, Wegwerf-DB und
// -Medien im Temp-Verzeichnis), den Web-Build (adapter-node) und davor einen
// Proxy wie Caddy (lib/proxy.mjs), jeweils auf freien Ports, legt Testdaten an
// (lib/seed.mjs), führt tests/*.mjs aus und räumt alles wieder ab. Voraussetzungen: Docker, ffmpeg, ein Chromium
// (siehe lib/browser.mjs).
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser, openPage } from './lib/browser.mjs';
import { startFrontProxy } from './lib/proxy.mjs';
import { openDb, seed } from './lib/seed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.join(ROOT, 'apps', 'server');
const WEB_DIR = path.join(ROOT, 'apps', 'web');

const args = process.argv.slice(2);
const skipBuild = args.includes('--skip-build');
const filters = args.filter((arg) => !arg.startsWith('-'));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(url, label, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // läuft noch nicht
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`${label} nicht erreichbar (${url})`);
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'meshtube-e2e-'));
const children = [];
let container = null;
let browser = null;
let frontProxy = null;
let db = null;

/** Aufräumen; die Protokolle bleiben, wenn etwas schiefging (oder E2E_KEEP gesetzt ist). */
async function cleanup(keepLogs = false) {
  await browser?.close().catch(() => {});
  frontProxy?.close();
  db?.close();
  for (const child of children) child.kill('SIGTERM');
  if (container) {
    try {
      execFileSync('docker', ['stop', container], { stdio: 'ignore' });
    } catch {
      // schon weg
    }
  }
  if (keepLogs || process.env.E2E_KEEP) console.log(`Protokolle: ${tmp}`);
  else rmSync(tmp, { recursive: true, force: true });
}
process.on('SIGINT', () => {
  void cleanup().then(() => process.exit(130));
});

function start(label, command, commandArgs, options) {
  const log = createWriteStream(path.join(tmp, `${label}.log`));
  const child = spawn(command, commandArgs, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  children.push(child);
  return child;
}

let failed = 0;
let passed = 0;
try {
  if (!skipBuild) {
    console.log('▸ Web bauen …');
    execFileSync('pnpm', ['--filter', '@meshtube/web', 'build'], { cwd: ROOT, stdio: 'ignore' });
  }

  const [apiPort, webPort, valkeyPort, frontPort] = [
    await freePort(),
    await freePort(),
    await freePort(),
    await freePort(),
  ];
  const apiBase = `http://127.0.0.1:${apiPort}`;
  // Davor ein Proxy wie Caddy in Produktion (lib/proxy.mjs) — der Browser
  // spricht nur mit ihm, auch für WebSockets
  const base = `http://localhost:${frontPort}`;

  console.log('▸ Valkey, API und Web starten …');
  container = `meshtube-e2e-${process.pid}`;
  execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--name',
      container,
      '-p',
      `127.0.0.1:${valkeyPort}:6379`,
      'valkey/valkey:latest',
    ],
    { stdio: 'ignore' },
  );

  const dbFile = path.join(tmp, 'e2e.db');
  const mediaDir = path.join(tmp, 'media');
  start('api', path.join(SERVER_DIR, 'node_modules', '.bin', 'tsx'), ['src/index.ts'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(apiPort),
      DATABASE_URL: `file:${dbFile}`,
      MEDIA_DIR: mediaDir,
      REDIS_URL: `redis://127.0.0.1:${valkeyPort}`,
      REDIS_PREFIX: 'mte2e',
      PUBLIC_BASE_URL: base,
    },
  });
  start('web', process.execPath, ['build/index.js'], {
    cwd: WEB_DIR,
    env: {
      ...process.env,
      PORT: String(webPort),
      HOST: '127.0.0.1',
      // Der Proxy (lib/proxy.mjs) meldet http — sonst nähme adapter-node https an
      PROTOCOL_HEADER: 'x-forwarded-proto',
      API_URL: apiBase,
    },
  });
  frontProxy = await startFrontProxy({ port: frontPort, apiPort, webPort });
  await waitFor(`${apiBase}/api/v1/healthz`, 'API');
  await waitFor(`${base}/`, 'Web');

  console.log('▸ Testdaten anlegen …');
  const data = await seed({ apiBase, dbFile, mediaDir, serverDir: SERVER_DIR });
  db = openDb({ dbFile, serverDir: SERVER_DIR });

  browser = await launchBrowser();
  const testsDir = path.join(ROOT, 'e2e', 'tests');
  const files = readdirSync(testsDir)
    .filter((file) => file.endsWith('.mjs'))
    .filter((file) => filters.length === 0 || filters.some((f) => file.includes(f)))
    .sort();

  for (const file of files) {
    console.log(`\n■ ${file}`);
    const pages = [];
    const t = {
      base,
      apiBase,
      data,
      /** Medienverzeichnis der Testinstanz (z. B. um ein Vorschaubild zu entfernen) */
      mediaDir,
      /** SQL gegen die Testdatenbank — für Daten, die nur ein Test braucht (danach wieder weg) */
      sql: (statement, args = []) => db.execute({ sql: statement, args }),
      /** Neue Seite; `guest: true` = nicht angemeldet */
      page: async ({ guest = false, ...options } = {}) => {
        const page = await openPage(browser, base, {
          cookie: guest ? undefined : data.cookie,
          ...options,
        });
        pages.push(page);
        return page;
      },
      check(name, ok, detail = '') {
        if (ok) passed++;
        else failed++;
        console.log(`  ${ok ? '✓' : '✗'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
      },
      /** Messwert o. Ä. ausgeben (keine Prüfung) */
      info(message) {
        console.log(`  · ${message}`);
      },
      /** Keine JS-/Konsolenfehler seit dem letzten Aufruf (auf allen Seiten dieses Tests) */
      noErrors(label) {
        const errors = pages.flatMap((page) => page.errors.splice(0));
        this.check(`Keine JS-Fehler (${label})`, errors.length === 0, errors.join(' / '));
      },
    };
    try {
      const run = (await import(pathToFileURL(path.join(testsDir, file)).href)).default;
      await run(t);
    } catch (err) {
      failed++;
      console.log(`  ✗ Abbruch: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
    } finally {
      for (const page of pages)
        await page
          .context()
          .close()
          .catch(() => {});
    }
  }
} catch (err) {
  failed++;
  console.error(`\nE2E-Aufbau gescheitert: ${err instanceof Error ? err.message : err}`);
} finally {
  await cleanup(failed > 0);
}

console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed > 0 ? 1 : 0);
