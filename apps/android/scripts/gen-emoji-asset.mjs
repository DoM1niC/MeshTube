// Erzeugt app/src/main/assets/emoji.tsv aus der Emoji-Palette der Web-Oberfläche (apps/web/src/lib/emojiData.ts,
// selbst generiert aus Unicode + CLDR). EINE Quelle für beide: gleiche Reihenfolge, gleiche Kategorien, gleiche
// deutsche + englische Suchbegriffe, gleiche :name-Kürzel (erstes Wort der Suchbegriffe).
//
// Aufruf (vom Repo-Root): node apps/android/scripts/gen-emoji-asset.mjs
// Zeilenformat: <Kategorie 0–8> TAB <Emoji> TAB <Suchbegriffe, durch Leerzeichen getrennt>
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const { EMOJI_CATEGORIES, EMOJI_KEYWORDS } = await import(
  path.join(here, '../../web/src/lib/emojiData.ts')
);

const lines = [];
EMOJI_CATEGORIES.forEach((category, group) => {
  for (const emoji of category.emojis) {
    const keywords = (EMOJI_KEYWORDS[emoji] ?? '').replace(/[\t\n]/g, ' ').trim();
    lines.push(`${group}\t${emoji}\t${keywords}`);
  }
});
const out = path.join(here, '../app/src/main/assets/emoji.tsv');
writeFileSync(out, lines.join('\n') + '\n');
console.log(
  `${lines.length} Emojis in ${EMOJI_CATEGORIES.length} Kategorien → ${path.relative(process.cwd(), out)}`,
);
