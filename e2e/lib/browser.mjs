// Chromium für die Browser-Tests finden und Seiten mit Fehlerprotokoll öffnen.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

/**
 * Reihenfolge: E2E_CHROMIUM, der Browser-Cache von Playwright
 * (~/.cache/ms-playwright, neueste Revision zuerst), dann ein System-Chromium.
 */
export function findChromium() {
  if (process.env.E2E_CHROMIUM) return process.env.E2E_CHROMIUM;
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (existsSync(cache)) {
    const revisions = readdirSync(cache)
      .filter((dir) => /^chromium-\d+$/.test(dir))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const dir of revisions) {
      for (const bin of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const candidate = path.join(cache, dir, bin);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  for (const bin of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']) {
    try {
      return execFileSync('which', [bin], { encoding: 'utf8' }).trim();
    } catch {
      // nächster Kandidat
    }
  }
  throw new Error(
    'Kein Chromium gefunden — E2E_CHROMIUM=/pfad/zu/chrome setzen oder ' +
      '`pnpm exec playwright-core install chromium` ausführen.',
  );
}

export async function launchBrowser() {
  return chromium.launch({
    executablePath: findChromium(),
    // Autoplay ohne Geste, sonst startet kein Player von selbst
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
}

/**
 * Neue Seite in eigenem Kontext. `cookie` (name=wert) meldet an; JS-Fehler
 * und Konsolenfehler landen in `page.errors`. Bewusst ignoriert: fehlgeschlagene
 * Ressourcen (Testmedien ohne Vorschau) — sie sind kein Fehler der Oberfläche.
 */
export async function openPage(
  browser,
  baseUrl,
  { cookie, viewport, locale = 'de-DE', userAgent } = {},
) {
  const context = await browser.newContext({
    viewport: viewport ?? { width: 1400, height: 900 },
    locale,
    // Eigener User-Agent (z. B. ein Mobilgerät), sonst der von Chromium. Die
    // Fernseher-Oberfläche hängt NICHT daran, sondern an localStorage `mt_tv`
    // (siehe tests/fernseher.mjs).
    ...(userAgent ? { userAgent } : {}),
  });
  if (cookie) {
    const [name, ...rest] = cookie.split('=');
    await context.addCookies([
      { name, value: rest.join('='), domain: new URL(baseUrl).hostname, path: '/' },
    ]);
  }
  const page = await context.newPage();
  // goto/reload kehren erst zurück, wenn die Seite hydratisiert ist: SvelteKit 3
  // lädt die App erst nach dem `load`-Ereignis fertig (start.js → init → app.js
  // nacheinander), ein Klick direkt nach goto ginge sonst ins Leere. Das
  // Root-Layout setzt dafür <html data-hydrated>. Nur für HTML-Seiten der App.
  for (const method of ['goto', 'reload']) {
    const original = page[method].bind(page);
    page[method] = async (...args) => {
      const response = await original(...args);
      if (response?.headers()['content-type']?.startsWith('text/html')) {
        await page
          .waitForFunction(() => document.documentElement.hasAttribute('data-hydrated'), null, {
            timeout: 10_000,
          })
          .catch(() => {});
      }
      return response;
    };
  }
  page.errors = [];
  page.on('pageerror', (err) => page.errors.push(String(err)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) {
      page.errors.push(message.text());
    }
  });
  return page;
}
