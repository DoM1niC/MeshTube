// Markdown für Beschreibungen (Videos, Kanäle, Livestreams, Playlists).
//
// WARUM HANDGESCHRIEBEN statt marked/markdown-it + DOMPurify:
// Der gesamte Nutzertext dieser Codebase wird über textContent/createElement in
// den DOM gebracht, nie über innerHTML (siehe #lib/emoji.ts). Ein Parser, der
// HTML-Strings ausspuckt, bräuchte einen Sanitizer davor — und ein Sanitizer
// ist eine Sperre, die man richtig konfigurieren MUSS. Dieser Renderer kann
// gar kein HTML erzeugen: er baut ausschließlich Knoten, die er selbst anlegt.
// Damit gibt es keine Konfiguration, die man falsch stellen könnte.
//
// Unterstützt bewusst eine feste Teilmenge (CommonMark-nah, kein HTML-Block):
//   Überschriften # ## ###, Absätze, harte Zeilenumbrüche
//   **fett**, *kursiv*, ~~durchgestrichen~~, `Code`
//   ```Codeblöcke```
//   - / * Listen, 1. nummerierte Listen (eine Ebene)
//   > Zitate
//   --- Trennlinie
//   [Text](https://…) sowie nackte http(s)-URLs
//   | Tabellen |
//
// Inline-Text durchläuft danach dieselben Sonderfälle wie bisher: Zeitstempel
// („1:23" → Sprungknopf), #hashtags, @Erwähnungen, Emotes und Twemoji.

import twemoji from '@twemoji/api';
import { getEmoteUrl } from '#lib/emotes.ts';

const TWEMOJI_OPTS = {
  folder: 'svg',
  ext: '.svg',
  className: 'mt-emoji',
} as const;

export interface InlineContext {
  /** Videolänge in Sekunden — Zeitstempel darüber bleiben Klartext */
  duration?: number | null;
  /** Klick auf einen Zeitstempel */
  onSeek?: (seconds: number) => void;
  /** Emotes/Hashtags/Mentions auswerten (in Kanalbeschreibungen unerwünscht?) */
  hashtags?: boolean;
}

/**
 * „mm:ss" oder „hh:mm:ss" → Sekunden. `null`, wenn die Sekunden- (bzw. bei drei
 * Teilen auch die Minuten-)Angabe ≥ 60 ist — dann ist es keine echte Zeitmarke.
 */
function stampToSeconds(stamp: string): number | null {
  const parts = stamp.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  let h = 0;
  let m: number;
  let s: number;
  if (parts.length === 3) [h, m, s] = parts as [number, number, number];
  else [m, s] = parts as [number, number];
  if (s >= 60) return null;
  if (parts.length === 3 && m >= 60) return null;
  return h * 3600 + m * 60 + s;
}

/** Nur http(s) wird je zu einem Link — niemals javascript:, data: oder blob:. */
function isSafeHref(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/**
 * Nackte URL von nachgestellten Satzzeichen trennen: In „… unter
 * https://example.com/a." gehört der Punkt zum Satz, in „(siehe https://…/a)"
 * die Klammer — mit ihnen im Link führte der Klick auf eine falsche Adresse.
 * Eine schließende Klammer bleibt, wenn die URL selbst eine öffnende hat
 * (Wikipedia: `…/Rust_(Programmiersprache)`).
 */
export function splitBareUrl(raw: string): [url: string, tail: string] {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if ('.,!?;:\'"'.includes(ch)) end--;
    else if (ch === ')' && !raw.slice(0, end - 1).includes('(')) end--;
    else if (ch === ']' && !raw.slice(0, end - 1).includes('[')) end--;
    else break;
  }
  return [raw.slice(0, end), raw.slice(end)];
}

function makeLink(href: string, label: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = label;
  a.target = '_blank';
  a.rel = 'noopener noreferrer nofollow';
  a.className = 'mt-rich-inline text-accent-text underline break-all';
  return a;
}

// ── Inline-Ebene ─────────────────────────────────────────────────────

// Reihenfolge zählt: Code zuerst (schluckt alles bis zum nächsten Backtick),
// dann Links (schlucken Doppelpunkte/#Fragmente, bevor sie als Zeitmarke oder
// Tag matchen), dann Auszeichnung, dann die Sonderfälle.
const INLINE_RE = new RegExp(
  [
    '(`+)([^`]+?)\\1', // 1,2  Code
    '\\[([^\\]]+)\\]\\(([^)\\s]+)\\)', // 3,4  [Text](URL)
    '(https?:\\/\\/[^\\s<]+)', // 5    nackte URL
    '\\*\\*([^*]+)\\*\\*', // 6    **fett**
    '__([^_]+)__', // 7    __fett__
    '~~([^~]+)~~', // 8    ~~durchgestrichen~~
    '(?<![\\w*])\\*([^*\\n]+)\\*(?![\\w*])', // 9    *kursiv*
    '(?<![\\w_])_([^_\\n]+)_(?![\\w_])', // 10   _kursiv_
    '(?<=^|\\s)(\\d{1,2}(?::\\d{2}){1,2})(?=$|\\s|[.,!?;)\\]])', // 11 Zeitstempel
    '(?<=^|\\s)#([\\p{L}\\p{N}_]+)', // 12   #hashtag
    '(?<=^|\\s)@([^\\s@:]{1,40})', // 13   @mention
    ':([a-zA-Z0-9_]{2,30}):', // 14   :emote:
  ].join('|'),
  'gu',
);

/** Inline-Auszeichnung eines Textstücks in `target` rendern. */
function renderInline(target: Node, text: string, ctx: InlineContext): void {
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0;
    // Emote nur, wenn der Code bekannt ist — sonst Literaltext (`:-)` u. Ä.)
    const emoteUrl = m[14] ? getEmoteUrl(m[14]) : undefined;
    if (m[14] && !emoteUrl) continue;

    if (idx > last) target.appendChild(document.createTextNode(text.slice(last, idx)));

    if (m[2] !== undefined) {
      const code = document.createElement('code');
      code.textContent = m[2];
      code.className = 'bg-surface-3 rounded px-1 py-0.5 font-mono text-[0.9em]';
      target.appendChild(code);
    } else if (m[3] !== undefined && m[4] !== undefined) {
      // Unsichere Ziele werden zu Klartext — der Linktext allein wäre irreführend
      if (isSafeHref(m[4])) target.appendChild(makeLink(m[4], m[3]));
      else target.appendChild(document.createTextNode(m[0]));
    } else if (m[5] !== undefined) {
      const [url, tail] = splitBareUrl(m[5]);
      target.appendChild(makeLink(url, url));
      if (tail) target.appendChild(document.createTextNode(tail));
    } else if (m[6] !== undefined || m[7] !== undefined) {
      const strong = document.createElement('strong');
      renderInline(strong, (m[6] ?? m[7])!, ctx);
      target.appendChild(strong);
    } else if (m[8] !== undefined) {
      const del = document.createElement('del');
      renderInline(del, m[8], ctx);
      target.appendChild(del);
    } else if (m[9] !== undefined || m[10] !== undefined) {
      const em = document.createElement('em');
      renderInline(em, (m[9] ?? m[10])!, ctx);
      target.appendChild(em);
    } else if (m[11] !== undefined) {
      const seconds = stampToSeconds(m[11]);
      if (seconds !== null && (ctx.duration == null || seconds <= ctx.duration) && ctx.onSeek) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = m[11];
        btn.className = 'mt-rich-inline text-accent-text align-baseline hover:underline';
        const jump = ctx.onSeek;
        btn.addEventListener('click', () => jump(seconds));
        target.appendChild(btn);
      } else {
        target.appendChild(document.createTextNode(m[11]));
      }
    } else if (m[12] !== undefined) {
      const a = document.createElement('a');
      a.href = `/tag/${encodeURIComponent(m[12].toLowerCase())}`;
      a.textContent = `#${m[12]}`;
      a.className = 'mt-rich-inline text-accent-text hover:underline';
      target.appendChild(a);
    } else if (m[13] !== undefined) {
      // Nachgestellte Satzzeichen (z. B. „@user!") gehören nicht zum Namen
      const raw = m[13];
      const trail = raw.match(/[.,!?;:)\]}>"']+$/u)?.[0] ?? '';
      const name = raw.slice(0, raw.length - trail.length);
      if (name) {
        const span = document.createElement('span');
        span.textContent = `@${name}`;
        span.className = 'text-accent-text font-medium';
        target.appendChild(span);
        if (trail) target.appendChild(document.createTextNode(trail));
      } else {
        target.appendChild(document.createTextNode(`@${raw}`));
      }
    } else if (emoteUrl) {
      const img = document.createElement('img');
      img.src = emoteUrl;
      img.alt = `:${m[14]}:`;
      img.title = `:${m[14]}:`;
      img.className = 'mt-emote';
      target.appendChild(img);
    }
    last = idx + m[0].length;
  }
  if (last < text.length) target.appendChild(document.createTextNode(text.slice(last)));
}

/** Mehrzeiliger Inline-Text: einfache Zeilenumbrüche bleiben Umbrüche. */
function renderInlineLines(target: Node, text: string, ctx: InlineContext): void {
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (i > 0) target.appendChild(document.createElement('br'));
    renderInline(target, line, ctx);
  });
}

// ── Block-Ebene ──────────────────────────────────────────────────────

const HEADING_CLASSES = ['text-lg font-bold', 'text-base font-bold', 'text-sm font-bold'];

function renderTable(root: Node, rows: string[], ctx: InlineContext): void {
  const cells = (line: string) =>
    line
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.trim());

  const wrapper = document.createElement('div');
  // Breite Tabellen dürfen die Seite nicht seitlich scrollen lassen
  wrapper.className = 'my-2 overflow-x-auto';
  const table = document.createElement('table');
  table.className = 'border-line w-full border-collapse border text-sm';

  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const cell of cells(rows[0]!)) {
    const th = document.createElement('th');
    th.className = 'border-line bg-surface-3 border px-2 py-1 text-left font-semibold';
    renderInline(th, cell, ctx);
    headRow.appendChild(th);
  }
  head.appendChild(headRow);
  table.appendChild(head);

  const body = document.createElement('tbody');
  // Zeile 1 ist die Trennzeile (---|---) und wird übersprungen
  for (const line of rows.slice(2)) {
    const tr = document.createElement('tr');
    for (const cell of cells(line)) {
      const td = document.createElement('td');
      td.className = 'border-line border px-2 py-1';
      renderInline(td, cell, ctx);
      tr.appendChild(td);
    }
    body.appendChild(tr);
  }
  table.appendChild(body);
  wrapper.appendChild(table);
  root.appendChild(wrapper);
}

/** Markdown-Text in `root` rendern (Inhalt von `root` wird ersetzt). */
export function renderMarkdown(root: HTMLElement, text: string, ctx: InlineContext = {}): void {
  root.replaceChildren();
  // Marke für die Fernseher-Regeln in app.css: Fließtext, in dem einzelne
  // Wörter (Zeitstempel, #hashtags, Links) anwählbar sind. Bewusst ein
  // data-Attribut statt einer Klasse — Svelte schreibt das class-Attribut bei
  // jeder Zustandsänderung neu und fegte eine von hier gesetzte Klasse weg
  // (z. B. beim Aus- und Einklappen der Beschreibung).
  root.dataset.richText = '';
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  // Zusammenhängende Zeilen einsammeln, bis `stop` zutrifft oder es leer wird.
  const takeWhile = (test: (line: string) => boolean): string[] => {
    const out: string[] = [];
    while (i < lines.length && test(lines[i]!)) out.push(lines[i++]!);
    return out;
  };

  while (i < lines.length) {
    const line = lines[i]!;

    // Leerzeile
    if (!line.trim()) {
      i++;
      continue;
    }

    // Codeblock ```
    const fence = line.match(/^\s*```(\w*)\s*$/);
    if (fence) {
      i++;
      const body = takeWhile((l) => !/^\s*```\s*$/.test(l));
      if (i < lines.length) i++; // schließende Zeile
      const pre = document.createElement('pre');
      pre.className = 'bg-surface-3 my-2 overflow-x-auto rounded-lg p-3 text-sm';
      const code = document.createElement('code');
      code.className = 'font-mono';
      code.textContent = body.join('\n');
      pre.appendChild(code);
      root.appendChild(pre);
      continue;
    }

    // Trennlinie
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      const hr = document.createElement('hr');
      hr.className = 'border-line my-3';
      root.appendChild(hr);
      i++;
      continue;
    }

    // Überschrift
    const heading = line.match(/^\s{0,3}(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1]!.length;
      const el = document.createElement(`h${level + 2}`);
      el.className = `${HEADING_CLASSES[level - 1]} mt-3 mb-1 first:mt-0`;
      renderInline(el, heading[2]!, ctx);
      root.appendChild(el);
      i++;
      continue;
    }

    // Tabelle: Kopfzeile + Trennzeile |---|---|
    if (line.includes('|') && /^\s*\|?[\s:-]*-[\s:|-]*$/.test(lines[i + 1] ?? '')) {
      const rows = takeWhile((l) => l.includes('|') && l.trim().length > 0);
      if (rows.length >= 2) {
        renderTable(root, rows, ctx);
        continue;
      }
    }

    // Zitat
    if (/^\s*>\s?/.test(line)) {
      const body = takeWhile((l) => /^\s*>\s?/.test(l)).map((l) => l.replace(/^\s*>\s?/, ''));
      const quote = document.createElement('blockquote');
      quote.className = 'border-line my-2 border-l-4 pl-3 text-zinc-400';
      renderInlineLines(quote, body.join('\n'), ctx);
      root.appendChild(quote);
      continue;
    }

    // Listen (eine Ebene; verschachtelte Punkte landen als Text im Elternpunkt)
    const bullet = /^\s*[-*+]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line) && !bullet.test(line);
      const marker = ordered ? numbered : bullet;
      const items = takeWhile((l) => marker.test(l) || /^\s{2,}\S/.test(l));
      const list = document.createElement(ordered ? 'ol' : 'ul');
      list.className = ordered
        ? 'my-2 list-decimal space-y-1 pl-6'
        : 'my-2 list-disc space-y-1 pl-6';
      let current: HTMLLIElement | null = null;
      for (const item of items) {
        if (marker.test(item)) {
          current = document.createElement('li');
          renderInline(current, item.replace(marker, ''), ctx);
          list.appendChild(current);
        } else if (current) {
          // Fortsetzungszeile eines Punktes
          current.appendChild(document.createTextNode(' '));
          renderInline(current, item.trim(), ctx);
        }
      }
      root.appendChild(list);
      continue;
    }

    // Absatz: bis zur nächsten Leerzeile oder zum nächsten Blockanfang
    const isBlockStart = (l: string) =>
      !l.trim() ||
      /^\s*```/.test(l) ||
      /^\s{0,3}#{1,3}\s/.test(l) ||
      /^\s*>\s?/.test(l) ||
      bullet.test(l) ||
      numbered.test(l) ||
      /^\s*([-*_])\1{2,}\s*$/.test(l);
    const body = takeWhile((l) => !isBlockStart(l));
    const p = document.createElement('p');
    p.className = 'my-2 first:mt-0 last:mb-0';
    renderInlineLines(p, body.join('\n'), ctx);
    root.appendChild(p);
  }

  twemoji.parse(root, TWEMOJI_OPTS);
}

/**
 * Svelte-Action für Beschreibungen — Markdown + Zeitstempel + Hashtags + Emoji.
 *
 * Der Inhalt des Elements gehört der Action (Svelte darf nichts hineinrendern),
 * genau wie bei den Actions in #lib/emoji.ts.
 */
export function markdownText(
  node: HTMLElement,
  params: { text: string; duration?: number | null; onSeek?: (seconds: number) => void },
) {
  let ctx: InlineContext = { duration: params.duration, onSeek: params.onSeek };
  renderMarkdown(node, params.text, ctx);
  return {
    update(next: { text: string; duration?: number | null; onSeek?: (seconds: number) => void }) {
      ctx = { duration: next.duration, onSeek: next.onSeek };
      renderMarkdown(node, next.text, ctx);
    },
  };
}
