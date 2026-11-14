// Einheitliche Emojis auf allen Systemen: Twemoji-Grafiken (SVG vom CDN) statt
// OS-Glyphen — jede Plattform sieht exakt dieselben Bilder.
// Die Palette des Pickers liegt in `#lib/emojiPalette` und wird dort dynamisch
// nachgeladen; dieses Modul steckt im Haupt-Bundle (jede Chat-/Kommentarzeile
// rendert darüber) und bleibt deshalb bewusst datenfrei.
import twemoji from '@twemoji/api';
import { getEmoteUrl } from '#lib/emotes.ts';
import { splitBareUrl } from '#lib/markdown.ts';

const TWEMOJI_OPTS = {
  folder: 'svg',
  ext: '.svg',
  className: 'mt-emoji',
} as const;

const ZWJ = '‍';
const VARIATION_SELECTOR = /️/g;

/**
 * SVG-URL eines einzelnen Emojis (für den Picker-Grid).
 *
 * WICHTIG: Twemoji benennt seine Dateien OHNE den Variantenselektor U+FE0F —
 * außer bei ZWJ-Sequenzen, dort bleibt er drin. Genau so macht es `twemoji.parse`
 * intern (`grabTheRightIcon`). Ohne diese Normalisierung liefert der Picker für
 * jedes Emoji mit Variantenselektor eine 404-URL, also ein kaputtes Bild —
 * betroffen waren u. a. ❤️, ✌️, ☝️, ✍️, 🖐️, ☀️, ✈️, ⚙️ und ⚠️.
 */
export function emojiUrl(emoji: string): string {
  const normalized = emoji.includes(ZWJ) ? emoji : emoji.replace(VARIATION_SELECTOR, '');
  return `${twemoji.base}svg/${twemoji.convert.toCodePoint(normalized)}.svg`;
}

/**
 * Svelte-Action: rendert Text mit Twemoji-Bildern. Der Inhalt des Elements
 * gehört der Action (Svelte darf keinen eigenen Text hineinrendern) — dadurch
 * bleibt das Ersetzen der Emoji-Textknoten XSS-sicher und Update-stabil.
 */
export function emojiText(node: HTMLElement, text: string) {
  const render = (value: string) => {
    node.textContent = value;
    twemoji.parse(node, TWEMOJI_OPTS);
  };
  render(text);
  return {
    update: render,
  };
}

/**
 * Svelte-Action für Chatnachrichten: rendert Emoji (Twemoji) + macht http(s)-Links
 * klickbar + hebt @Mentions hervor. XSS-sicher, weil ausschließlich textContent /
 * createElement genutzt wird (nie innerHTML mit Nutzertext) und nur http(s)-URLs
 * als Link erzeugt werden (kein javascript:-Scheme).
 */
export function chatText(node: HTMLElement, text: string) {
  // Erwähnung: '@' + beliebige Nicht-Leerzeichen (außer @ und :, damit Emotes nicht
  // verschluckt werden) — Anzeigenamen dürfen Sonderzeichen wie „!" enthalten.
  const TOKEN_RE = /(https?:\/\/[^\s]+)|(?<=^|\s)@([^\s@:]{1,40})|:([a-zA-Z0-9_]{2,30}):/gu;
  const render = (value: string) => {
    node.replaceChildren();
    let last = 0;
    for (const match of value.matchAll(TOKEN_RE)) {
      const idx = match.index ?? 0;
      // Emote nur als solches behandeln, wenn der Code bekannt ist — sonst Literaltext
      const emoteUrl = match[3] ? getEmoteUrl(match[3]) : undefined;
      if (match[3] && !emoteUrl) continue;
      if (idx > last) node.appendChild(document.createTextNode(value.slice(last, idx)));
      if (match[1]) {
        // Satzzeichen hinter der Adresse gehören zum Satz, nicht zum Link
        const [url, tail] = splitBareUrl(match[1]);
        const a = document.createElement('a');
        a.href = url;
        a.textContent = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer nofollow';
        a.className = 'text-accent-text underline break-all';
        node.appendChild(a);
        if (tail) node.appendChild(document.createTextNode(tail));
      } else if (match[2] !== undefined) {
        // Nachgestellte Satzzeichen (z. B. „@user!") gehören nicht zum Namen
        const raw = match[2];
        const trail = raw.match(/[.,!?;:)\]}>"']+$/u)?.[0] ?? '';
        const name = raw.slice(0, raw.length - trail.length);
        if (name) {
          const span = document.createElement('span');
          span.textContent = `@${name}`;
          span.className = 'text-accent-text font-medium';
          node.appendChild(span);
          if (trail) node.appendChild(document.createTextNode(trail));
        } else {
          node.appendChild(document.createTextNode(`@${raw}`));
        }
      } else if (emoteUrl) {
        const img = document.createElement('img');
        img.src = emoteUrl;
        img.alt = `:${match[3]}:`;
        img.title = `:${match[3]}:`;
        img.className = 'mt-emote';
        node.appendChild(img);
      }
      last = idx + match[0].length;
    }
    if (last < value.length) node.appendChild(document.createTextNode(value.slice(last)));
    twemoji.parse(node, TWEMOJI_OPTS);
  };
  render(text);
  return { update: render };
}

/**
 * Svelte-Action für Kommentartext: rendert Emoji (Twemoji) + hebt @Mentions
 * hervor. Wie chatText, aber ohne Link-/Emote-Behandlung — in Kommentaren gibt
 * es keine Instanz-Emotes, und URLs bleiben Klartext. XSS-sicher, weil nur
 * textContent / createElement genutzt wird (nie innerHTML mit Nutzertext).
 */
export function mentionText(node: HTMLElement, text: string) {
  // '@' + beliebige Nicht-Leerzeichen (außer @ und :) — Anzeigenamen/Handles;
  // davor Zeilenanfang oder Leerzeichen, damit z. B. E-Mails nicht matchen.
  const MENTION_RE = /(?<=^|\s)@([^\s@:]{1,40})/gu;
  const render = (value: string) => {
    node.replaceChildren();
    let last = 0;
    for (const match of value.matchAll(MENTION_RE)) {
      const idx = match.index ?? 0;
      if (idx > last) node.appendChild(document.createTextNode(value.slice(last, idx)));
      // Nachgestellte Satzzeichen (z. B. „@user!") gehören nicht zum Namen
      const raw = match[1];
      const trail = raw.match(/[.,!?;:)\]}>"']+$/u)?.[0] ?? '';
      const name = raw.slice(0, raw.length - trail.length);
      if (name) {
        const span = document.createElement('span');
        span.textContent = `@${name}`;
        span.className = 'text-accent-text font-medium';
        node.appendChild(span);
        if (trail) node.appendChild(document.createTextNode(trail));
      } else {
        node.appendChild(document.createTextNode(`@${raw}`));
      }
      last = idx + match[0].length;
    }
    if (last < value.length) node.appendChild(document.createTextNode(value.slice(last)));
    twemoji.parse(node, TWEMOJI_OPTS);
  };
  render(text);
  return { update: render };
}

/**
 * Svelte-Action für Beschreibungen (Videos, Kanäle, Streams, Playlists).
 *
 * Rendert Markdown — Überschriften, Listen, Zitate, Code, Tabellen, Links —
 * und darin weiterhin Emoji (Twemoji), Zeitstempel („1:23" → Sprungknopf über
 * `onSeek`, nur wenn ≤ `duration`), `#hashtags` (→ `/tag/<name>`) und
 * @Erwähnungen. XSS-sicher, weil ausschließlich textContent/createElement
 * genutzt wird — siehe #lib/markdown.ts.
 *
 * Bleibt hier als Re-Export, damit die rund ein Dutzend bestehenden
 * Aufrufstellen (`use:descriptionText`) unverändert weiterlaufen.
 */
export { markdownText as descriptionText } from '#lib/markdown.ts';

/** Kuratierte Palette (überall identisch — bewusst keine OS-abhängige Auswahl). */
// Zuletzt verwendete Emojis (localStorage, jüngste zuerst).
const RECENT_EMOJI_KEY = 'mt_recent_emojis';
const RECENT_EMOJI_MAX = 24;

export function getRecentEmojis(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_EMOJI_KEY);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((e): e is string => typeof e === 'string').slice(0, RECENT_EMOJI_MAX);
  } catch {
    return [];
  }
}

export function pushRecentEmoji(emoji: string): void {
  try {
    const next = [emoji, ...getRecentEmojis().filter((e) => e !== emoji)].slice(
      0,
      RECENT_EMOJI_MAX,
    );
    localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify(next));
  } catch {
    /* localStorage nicht verfügbar */
  }
}
