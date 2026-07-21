// Einheitliche Emojis auf allen Systemen: Twemoji-Grafiken (SVG vom CDN) statt
// OS-Glyphen. Der Picker bietet eine feste, kuratierte Palette — jede Plattform
// sieht exakt dieselben Bilder.
import twemoji from '@twemoji/api';
import { getEmoteUrl } from '$lib/emotes';
import { EMOJI_KEYWORDS } from '$lib/emojiKeywords';

const TWEMOJI_OPTS = {
  folder: 'svg',
  ext: '.svg',
  className: 'mt-emoji',
} as const;

/** SVG-URL eines einzelnen Emojis (für den Picker-Grid). */
export function emojiUrl(emoji: string): string {
  return `${twemoji.base}svg/${twemoji.convert.toCodePoint(emoji)}.svg`;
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
        const a = document.createElement('a');
        a.href = match[1];
        a.textContent = match[1];
        a.target = '_blank';
        a.rel = 'noopener noreferrer nofollow';
        a.className = 'text-accent underline break-all';
        node.appendChild(a);
      } else if (match[2] !== undefined) {
        // Nachgestellte Satzzeichen (z. B. „@user!") gehören nicht zum Namen
        const raw = match[2];
        const trail = raw.match(/[.,!?;:)\]}>"']+$/u)?.[0] ?? '';
        const name = raw.slice(0, raw.length - trail.length);
        if (name) {
          const span = document.createElement('span');
          span.textContent = `@${name}`;
          span.className = 'text-accent font-medium';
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
        span.className = 'text-accent font-medium';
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

/** Kuratierte Palette (überall identisch — bewusst keine OS-abhängige Auswahl). */
export const EMOJI_CATEGORIES: { label: string; emojis: string[] }[] = [
  {
    label: 'Smileys',
    emojis: [
      '😀',
      '😃',
      '😄',
      '😁',
      '😆',
      '😅',
      '😂',
      '🤣',
      '😊',
      '😇',
      '🙂',
      '😉',
      '😍',
      '🥰',
      '😘',
      '😋',
      '😛',
      '😜',
      '🤪',
      '🤗',
      '🤔',
      '🤨',
      '😐',
      '😑',
      '🙄',
      '😏',
      '😴',
      '🤤',
      '😪',
      '😷',
      '🤒',
      '🤕',
      '🥵',
      '🥶',
      '😎',
      '🤓',
      '🥳',
      '😭',
      '😢',
      '😤',
      '😠',
      '😡',
      '🤬',
      '😱',
      '😨',
      '😰',
      '😥',
      '🫠',
      '🤯',
      '😳',
      '🥺',
      '😬',
      '😲',
      '🤐',
      '🫡',
      '🤫',
      '🤭',
      '🫢',
      '😶',
      '💀',
    ],
  },
  {
    label: 'Gesten & Hände',
    emojis: [
      '👍',
      '👎',
      '👏',
      '🙌',
      '🤝',
      '🙏',
      '👌',
      '🤌',
      '✌️',
      '🤞',
      '🤟',
      '🤘',
      '👊',
      '✊',
      '🫶',
      '👈',
      '👉',
      '👆',
      '👇',
      '☝️',
      '✋',
      '🤚',
      '🖐️',
      '🖖',
      '👋',
      '💪',
      '🫵',
      '🤙',
      '✍️',
      '🤲',
    ],
  },
  {
    label: 'Herzen & Gefühle',
    emojis: [
      '❤️',
      '🧡',
      '💛',
      '💚',
      '💙',
      '💜',
      '🖤',
      '🤍',
      '🤎',
      '💔',
      '❤️‍🔥',
      '💕',
      '💞',
      '💓',
      '💗',
      '💖',
      '💘',
      '💝',
      '💯',
      '💢',
      '💥',
      '💫',
      '💦',
      '💨',
      '✨',
      '🔥',
      '⭐',
      '🌟',
      '⚡',
      '🎉',
    ],
  },
  {
    label: 'Tiere & Natur',
    emojis: [
      '🐶',
      '🐱',
      '🐭',
      '🐹',
      '🐰',
      '🦊',
      '🐻',
      '🐼',
      '🐨',
      '🐯',
      '🦁',
      '🐮',
      '🐷',
      '🐸',
      '🐵',
      '🙈',
      '🙉',
      '🙊',
      '🐔',
      '🐧',
      '🦆',
      '🦅',
      '🦉',
      '🐺',
      '🐴',
      '🦄',
      '🐝',
      '🦋',
      '🐢',
      '🐙',
      '🌸',
      '🌹',
      '🌻',
      '🌈',
      '🌞',
      '🌙',
      '☀️',
      '☁️',
      '❄️',
      '🌊',
    ],
  },
  {
    label: 'Essen & Trinken',
    emojis: [
      '🍏',
      '🍎',
      '🍌',
      '🍉',
      '🍇',
      '🍓',
      '🍒',
      '🍑',
      '🥭',
      '🍍',
      '🥑',
      '🍅',
      '🌽',
      '🥕',
      '🍔',
      '🍟',
      '🍕',
      '🌭',
      '🥪',
      '🌮',
      '🍝',
      '🍜',
      '🍣',
      '🍩',
      '🍪',
      '🎂',
      '🍰',
      '🍫',
      '🍿',
      '☕',
      '🍺',
      '🍻',
      '🥂',
      '🍷',
      '🥤',
      '🧃',
      '🍹',
      '🧊',
      '🥨',
      '🥐',
    ],
  },
  {
    label: 'Aktivitäten',
    emojis: [
      '⚽',
      '🏀',
      '🏈',
      '⚾',
      '🎾',
      '🏐',
      '🎱',
      '🏓',
      '🏸',
      '🥅',
      '🏒',
      '🎿',
      '🛷',
      '🏂',
      '🏋️',
      '🚴',
      '🏊',
      '🏄',
      '🤸',
      '⛷️',
      '🎮',
      '🕹️',
      '🎲',
      '♟️',
      '🎯',
      '🎳',
      '🎤',
      '🎧',
      '🎸',
      '🥁',
      '🎹',
      '🎺',
      '🎻',
      '🎬',
      '🎨',
      '🎭',
      '🚀',
      '✈️',
      '🚗',
      '🏆',
    ],
  },
  {
    label: 'Objekte & Symbole',
    emojis: [
      '💡',
      '🔦',
      '🕯️',
      '📱',
      '💻',
      '⌨️',
      '🖥️',
      '🖨️',
      '📷',
      '🎥',
      '📺',
      '📻',
      '⏰',
      '⌛',
      '📚',
      '📖',
      '✏️',
      '📌',
      '📎',
      '🔑',
      '🔒',
      '🔓',
      '🔨',
      '🛠️',
      '⚙️',
      '🧲',
      '💰',
      '💎',
      '🎁',
      '🎈',
      '✅',
      '❌',
      '❓',
      '❗',
      '⚠️',
      '♻️',
      '🔞',
      '💤',
      '🆗',
      '🆕',
    ],
  },
];

// ── Suche, :name-Autovervollständigung & zuletzt verwendete Emojis ────────────

// Flache Liste aller Palette-Emojis (für die Suche).
const ALL_EMOJIS: string[] = EMOJI_CATEGORIES.flatMap((c) => c.emojis);

/** Kanonischer Shortcode eines Emojis (erstes Keyword), z. B. 🍺 → "beer". */
export function emojiShortcode(emoji: string): string {
  return (EMOJI_KEYWORDS[emoji] ?? '').split(' ')[0] ?? '';
}

/** Palette nach Keyword durchsuchen — Präfix-Treffer zuerst, dann Teiltreffer. */
export function searchEmojis(query: string, limit = 80): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const prefix: string[] = [];
  const other: string[] = [];
  for (const emoji of ALL_EMOJIS) {
    const words = (EMOJI_KEYWORDS[emoji] ?? '').split(' ');
    if (words.some((w) => w.startsWith(q))) prefix.push(emoji);
    else if (words.some((w) => w.includes(q))) other.push(emoji);
  }
  return [...prefix, ...other].slice(0, limit);
}

/**
 * :name-Autovervollständigung — `query` ist der Text hinter dem `:` (ohne `:`).
 * Liefert Treffer als { emoji, code } (exakte Wort-Treffer zuerst, dann Präfix).
 */
export function matchEmojiShortcodes(query: string, limit = 8): { emoji: string; code: string }[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const exact: { emoji: string; code: string }[] = [];
  const prefix: { emoji: string; code: string }[] = [];
  for (const emoji of ALL_EMOJIS) {
    const words = (EMOJI_KEYWORDS[emoji] ?? '').split(' ');
    const code = words[0] ?? '';
    if (words.includes(q)) exact.push({ emoji, code });
    else if (words.some((w) => w.startsWith(q))) prefix.push({ emoji, code });
  }
  return [...exact, ...prefix].slice(0, limit);
}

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
