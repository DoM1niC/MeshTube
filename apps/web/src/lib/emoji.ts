// Einheitliche Emojis auf allen Systemen: Twemoji-Grafiken (SVG vom CDN) statt
// OS-Glyphen. Der Picker bietet eine feste, kuratierte Palette — jede Plattform
// sieht exakt dieselben Bilder.
import twemoji from '@twemoji/api';
import { getEmoteUrl } from '$lib/emotes';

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
