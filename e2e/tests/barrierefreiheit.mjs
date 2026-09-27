// Barrierefreiheit (axe-core, WCAG 2.1 A/AA) auf zentralen Seiten in BEIDEN
// Themes. Vorher: 146 Kontrastfehler im Dark-Theme (grauer Nebentext 3,7–4,0:1,
// Weiß auf dem Standard-Akzent 3,7:1) und im Light-Mode Status-Schrift bis
// hinunter auf 1,6:1. Jetzt 0 — dieser Test hält das fest.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

export default async function (t) {
  const { ids, channel, cookie } = t.data;
  const pages = [
    ['Start (Gast)', '/', true],
    ['Watch (Gast)', `/watch/${ids.V1}`, true],
    ['Shorts (Gast)', `/shorts/${ids.S1}`, true],
    ['Kanal (Gast)', `/channel/@${channel}`, true],
    ['Suche (Gast)', '/search?q=Video', true],
    ['Anmelden', '/login', true],
    ['Start', '/', false],
    ['Watch', `/watch/${ids.V1}`, false],
    ['Einstellungen', '/settings', false],
    ['Studio', '/studio', false],
    ['Studio-Editor', `/studio/videos/${ids.V1}`, false],
    ['Admin', '/admin', false],
    ['Admin-Einstellungen', '/admin/settings', false],
  ];
  // Eigene Kontexte mit bypassCSP: Die CSP lässt (zu Recht) kein fremdes
  // Inline-Skript zu — axe muss aber in die Seite
  const browser = (await t.page()).context().browser();
  for (const theme of ['dark', 'light']) {
    const found = [];
    for (const [label, path, guest] of pages) {
      const context = await browser.newContext({
        bypassCSP: true,
        viewport: { width: 1400, height: 900 },
        locale: 'de-DE',
      });
      if (!guest) {
        const [name, ...rest] = cookie.split('=');
        await context.addCookies([
          { name, value: rest.join('='), domain: new URL(t.base).hostname, path: '/' },
        ]);
      }
      const page = await context.newPage();
      if (theme === 'light') {
        await page.addInitScript(() => localStorage.setItem('mt_theme', 'light'));
      }
      await page.goto(`${t.base}${path}`);
      await page.waitForLoadState('networkidle');
      await page.addScriptTag({ content: AXE });
      const violations = await page.evaluate(async () => {
        const result = await window.axe.run(document, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
        });
        return result.violations.flatMap((v) =>
          v.nodes.map((n) => {
            const data = n.any[0]?.data ?? {};
            const colors = data.contrastRatio
              ? ` ${data.fgColor} auf ${data.bgColor} = ${data.contrastRatio}:1`
              : '';
            return `${v.id}${colors} @ ${n.target.join(' ').slice(0, 70)}`;
          }),
        );
      });
      for (const v of violations) found.push(`${label}: ${v}`);
      await context.close();
    }
    t.check(
      `${pages.length} Seiten ohne WCAG-2.1-AA-Verstöße (${theme === 'dark' ? 'dunkel' : 'hell'})`,
      found.length === 0,
      found.slice(0, 8).join('\n      '),
    );
  }
}
