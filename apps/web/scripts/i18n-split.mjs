// Aufteilung der Wörterbücher prüfen ($lib/i18n: Kern + Verwaltung).
//
// Der Verwaltungsteil (de-manage.ts/en-manage.ts) wird erst auf Admin-, Studio-,
// Upload- und Token-Seiten geladen. Jede Datei, die eine normale Seite (auch nur
// indirekt) einbindet, darf deshalb nur Schlüssel aus dem Kern benutzen — sonst
// zeigte die Seite bis zum Nachladen einen leeren Text.
//
// Ermittelt über den Import-Graphen: Einstiege sind alle Routen-Dateien, die
// Verwaltungsrouten liefern nur den Verwaltungsteil. Läuft vor jedem Web-Build
// (package.json) und bricht mit einer Liste ab, wenn etwas falsch einsortiert ist.
//   node scripts/i18n-split.mjs          Prüfung
//   node scripts/i18n-split.mjs --report welche Schlüssel nur die Verwaltung braucht
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(WEB, 'src');
const I18N = path.join(SRC, 'lib', 'i18n');
const MANAGE_ROUTES = ['admin', 'studio', 'upload', 'settings/api-tokens'].map(
  (r) => path.join(SRC, 'routes', r) + path.sep,
);

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });

function dictionaryKeys(file) {
  if (!existsSync(file)) return new Set();
  return new Set([...readFileSync(file, 'utf8').matchAll(/^ {2}'([^']+)':/gm)].map((m) => m[1]));
}

const files = walk(SRC).filter(
  (f) => /\.(svelte|ts|js)$/.test(f) && !f.startsWith(I18N + path.sep),
);
const fileSet = new Set(files);

function resolveImport(from, spec) {
  let base;
  if (spec.startsWith('$lib/')) base = path.join(SRC, 'lib', spec.slice(5));
  else if (spec === '$lib') base = path.join(SRC, 'lib', 'index');
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.svelte`,
    `${base}.js`,
    `${base}.svelte.ts`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.svelte.ts'),
  ]) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const graph = new Map();
const sources = new Map();
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  sources.set(file, text);
  const deps = new Set();
  for (const m of text.matchAll(IMPORT_RE)) {
    const target = resolveImport(file, m[1] ?? m[2]);
    if (target) deps.add(target);
  }
  graph.set(file, deps);
}

const isRouteFile = (f) =>
  f.startsWith(path.join(SRC, 'routes') + path.sep) && /\/\+(page|layout|error|server)/.test(f);
const isManage = (f) => MANAGE_ROUTES.some((prefix) => f.startsWith(prefix));
const coreEntries = files.filter(
  (f) => (isRouteFile(f) && !isManage(f)) || /\/src\/hooks\.(server|client)\.ts$/.test(f),
);

const reachable = new Set();
const stack = [...coreEntries];
while (stack.length) {
  const file = stack.pop();
  if (reachable.has(file)) continue;
  reachable.add(file);
  for (const dep of graph.get(file) ?? []) stack.push(dep);
}

const coreKeys = new Set([...dictionaryKeys(path.join(I18N, 'de.ts'))]);
const manageKeys = dictionaryKeys(path.join(I18N, 'de-manage.ts'));
const allKeys = new Set([...coreKeys, ...manageKeys]);
const KEY_RE = /(['"`])([a-zA-Z]+\.[a-zA-Z0-9]+)\1/g;
const usedBy = new Map();
for (const [file, text] of sources) {
  for (const m of text.matchAll(KEY_RE)) {
    if (!allKeys.has(m[2])) continue;
    if (!usedBy.has(m[2])) usedBy.set(m[2], new Set());
    usedBy.get(m[2]).add(file);
  }
}
const coreUsed = new Set(
  [...usedBy].filter(([, users]) => [...users].some((f) => reachable.has(f))).map(([k]) => k),
);

if (process.argv.includes('--report')) {
  const manageOnly = [...allKeys].filter((k) => usedBy.has(k) && !coreUsed.has(k));
  const unused = [...allKeys].filter((k) => !usedBy.has(k));
  console.log(
    JSON.stringify({
      manageOnly,
      unused,
      coreEntries: coreEntries.length,
      reachable: reachable.size,
    }),
  );
  process.exit(0);
}

const wrong = [...manageKeys].filter((k) => coreUsed.has(k));
if (wrong.length) {
  console.error(
    'i18n: Diese Schlüssel stehen im Verwaltungsteil (de-manage/en-manage), werden aber von ' +
      'normalen Seiten gebraucht — in de.ts/en.ts verschieben:',
  );
  for (const key of wrong) {
    const users = [...usedBy.get(key)]
      .filter((f) => reachable.has(f))
      .map((f) => path.relative(SRC, f));
    console.error(`  ${key}  ← ${users.join(', ')}`);
  }
  process.exit(1);
}
const deKeys = dictionaryKeys(path.join(I18N, 'de-manage.ts'));
const enKeys = dictionaryKeys(path.join(I18N, 'en-manage.ts'));
const diff = [...deKeys]
  .filter((k) => !enKeys.has(k))
  .concat([...enKeys].filter((k) => !deKeys.has(k)));
const both = [...manageKeys].filter((k) => coreKeys.has(k));
if (diff.length || both.length) {
  console.error('i18n: Verwaltungsteil uneinheitlich:', { nurEinSprache: diff, doppelt: both });
  process.exit(1);
}
console.log(
  `i18n: Aufteilung stimmt (${coreKeys.size} Kern, ${manageKeys.size} Verwaltung, ${reachable.size} Dateien an normalen Seiten).`,
);
