// Generator für apps/web/src/lib/emojiData.ts — die Emoji-Palette des Pickers.
//
// Warum generiert und nicht handgepflegt: Eine handkuratierte Liste ist immer
// unvollständig, und die Twemoji-Dateinamen sind fehleranfällig (Variantenselektor
// U+FE0F muss raus, außer bei ZWJ-Sequenzen). Dieses Skript zieht die Emoji in
// Unicode-Reihenfolge, holt deutsche UND englische Suchbegriffe aus den
// CLDR-Annotationen und prüft JEDEN Eintrag gegen das Twemoji-CDN — was dort
// fehlt, kommt nicht in die Palette. Damit kann der Picker keine kaputten Bilder
// mehr zeigen.
//
// Aufruf (braucht Netz):  node scripts/gen-emoji-data.mjs
// Ergebnis wird committet; zur Laufzeit wird nichts nachgeladen.

import fs from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '..');
const OUT = path.join(REPO, 'apps/web/src/lib/emojiData.ts');
const TWEMOJI_PKG = path.join(
  REPO,
  'node_modules/.pnpm/@twemoji+api@17.0.3/node_modules/@twemoji/api/dist/twemoji.npm.js',
);

const GROUP_JSON = 'https://cdn.jsdelivr.net/npm/unicode-emoji-json/data-by-group.json';
const CLDR = (lang, derived) =>
  derived
    ? `https://cdn.jsdelivr.net/npm/cldr-annotations-derived-full/annotationsDerived/${lang}/annotations.json`
    : `https://cdn.jsdelivr.net/npm/cldr-annotations-full/annotations/${lang}/annotations.json`;

// Unicode-Gruppen → deutsche Kategorie-Labels des Pickers. Reihenfolge hier =
// Reihenfolge im Picker. Gruppen ohne Eintrag fliegen raus.
const GROUPS = [
  ['Smileys & Emotion', 'Smileys'],
  ['People & Body', 'Gesten & Menschen'],
  ['Animals & Nature', 'Tiere & Natur'],
  ['Food & Drink', 'Essen & Trinken'],
  ['Travel & Places', 'Reisen & Orte'],
  ['Activities', 'Aktivitäten'],
  ['Objects', 'Objekte'],
  ['Symbols', 'Symbole'],
  ['Flags', 'Flaggen'],
];

const ZWJ = '‍';
const VARIATION = /️/g;

const json = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
};

const twemoji = (await import(TWEMOJI_PKG)).default ?? (await import(TWEMOJI_PKG));

/** Twemoji-Dateiname — dieselbe Regel wie twemoji.parse (grabTheRightIcon). */
function codePoint(emoji) {
  return twemoji.convert.toCodePoint(
    emoji.includes(ZWJ) ? emoji : emoji.replace(VARIATION, ''),
  );
}

/** Suchbegriff normalisieren: klein, ohne Umlaute/Sonderzeichen. */
function slugWords(text) {
  return text
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
}

console.log('Lade Emoji-Gruppen …');
const byGroup = await json(GROUP_JSON);

console.log('Lade CLDR-Annotationen (de + en) …');
const [deA, deD, enA, enD] = await Promise.all([
  json(CLDR('de', false)),
  json(CLDR('de', true)),
  json(CLDR('en', false)),
  json(CLDR('en', true)),
]);
const annotations = new Map();
for (const src of [deA, deD, enA, enD]) {
  const root = src.annotations ?? src.annotationsDerived;
  for (const [char, entry] of Object.entries(root.annotations)) {
    const words = [
      ...slugWords(entry.tts?.[0] ?? ''),
      ...(entry.default ?? []).flatMap(slugWords),
    ];
    const list = annotations.get(char) ?? [];
    annotations.set(char, [...list, ...words]);
  }
}

// Nur prüfen, was wir wirklich brauchen — jeder HEAD ist ein Netz-Roundtrip.
const cache = new Map();
async function exists(cp) {
  if (cache.has(cp)) return cache.get(cp);
  let ok = false;
  for (let attempt = 0; attempt < 3 && !ok; attempt++) {
    try {
      const res = await fetch(`${twemoji.base}svg/${cp}.svg`, { method: 'HEAD' });
      if (res.status === 200) ok = true;
      else if (res.status === 404) break;
    } catch {
      /* Netzhänger → nochmal */
    }
  }
  cache.set(cp, ok);
  return ok;
}

const categories = [];
const keywords = new Map();
let missing = 0;

for (const [group, label] of GROUPS) {
  const entries = byGroup.find((g) => g.name === group)?.emojis ?? [];
  if (entries.length === 0) {
    console.warn(`  ! Gruppe "${group}" nicht gefunden`);
    continue;
  }
  const emojis = [];
  const chunk = 24;
  for (let i = 0; i < entries.length; i += chunk) {
    const batch = entries.slice(i, i + chunk);
    const checked = await Promise.all(
      batch.map(async (e) => ({ e, ok: await exists(codePoint(e.emoji)) })),
    );
    for (const { e, ok } of checked) {
      if (!ok) {
        missing++;
        continue;
      }
      // Shortcode = Slug aus unicode-emoji-json (stabil, englisch, eindeutig-ish)
      const code = (e.slug ?? '').replace(/_/g, '-');
      const words = [code, ...slugWords(e.name), ...(annotations.get(e.emoji) ?? [])];
      keywords.set(e.emoji, [...new Set(words.filter(Boolean))].join(' '));
      emojis.push(e.emoji);
    }
  }
  categories.push({ label, emojis });
  console.log(`  ${label.padEnd(20)} ${emojis.length}`);
}

const total = categories.reduce((n, c) => n + c.emojis.length, 0);
console.log(`\n${total} Emojis, ${missing} ohne Twemoji-Grafik übersprungen`);

const q = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const header = `// AUTO-GENERIERT von scripts/gen-emoji-data.mjs — NICHT von Hand ändern.
//
// Vollständige Emoji-Palette in Unicode-Reihenfolge. Jeder Eintrag ist gegen das
// Twemoji-CDN geprüft, es kann also kein kaputtes Bild im Picker auftauchen.
// Suchbegriffe kommen aus den CLDR-Annotationen (deutsch UND englisch), das
// erste Wort je Eintrag ist der kanonische Shortcode für :name-Vervollständigung.
//
// Neu erzeugen (braucht Netz): node scripts/gen-emoji-data.mjs
`;

let out = `${header}
export const EMOJI_CATEGORIES: { label: string; emojis: string[] }[] = [
`;
for (const c of categories) {
  out += `  {\n    label: ${q(c.label)},\n    emojis: [\n`;
  for (let i = 0; i < c.emojis.length; i += 12) {
    out += `      ${c.emojis.slice(i, i + 12).map(q).join(', ')},\n`;
  }
  out += `    ],\n  },\n`;
}
out += `];\n\nexport const EMOJI_KEYWORDS: Record<string, string> = {\n`;
for (const [emoji, words] of keywords) out += `  ${q(emoji)}: ${q(words)},\n`;
out += `};\n`;

fs.writeFileSync(OUT, out);
console.log(`→ ${path.relative(REPO, OUT)} (${(out.length / 1024).toFixed(0)} kB)`);
