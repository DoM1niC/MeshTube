// Sprecherwechsel in automatisch erzeugten Untertiteln. Der Erkenner liefert nur
// Text, keine Sprecher — das Sprachmodell setzt deshalb AUS DEM TEXT eine Marke
// vor jeden erkennbaren Wechsel („Und wie lief's?" / „War gut."). Das ist eine
// Schätzung aus dem Gesprächsverlauf, keine Stimmerkennung: Bei Monologen
// passiert nichts, bei Durcheinanderreden liegt sie auch mal daneben.
//
// Der Wortlaut ist dabei unantastbar: Eine Zeile wird nur übernommen, wenn sie
// ohne die Marken exakt der Vorlage entspricht. An einer Marke wird der Cue
// geteilt (jede Person bekommt ihren eigenen Untertitel); sind die Teile zu kurz
// zum Lesen, bleiben sie ein Cue mit je einer Zeile und Gedankenstrich.
import { readFile } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { videoCaptions, videos } from '../db/schema.js';
import { aiBaseUrl, aiChat, type AiTarget } from '../lib/aiClient.js';
import { formatStamp, languageName, parseVtt, wrapTwoLines, type Cue } from './ai.js';
import { upsertCaption } from './captions.js';
import { mediaFilePath } from './media.js';
import { getSettings } from './settings.js';

const MARK = '¶';
const BATCH = 40;
/** Kürzer als das steht ein eigener Cue nicht lange genug, um gelesen zu werden */
const MIN_OWN_CUE_SEC = 1;
/** Kennung in der Datei: Diese Spur ist schon durchgesehen (NOTE-Block, Player ignorieren ihn) */
export const SPEAKER_NOTE = 'NOTE meshtube:speakers';

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Marken in einem Schwung Zeilen setzen lassen; unbrauchbare Antworten ergeben die Vorlage. */
async function markBatch(
  target: AiTarget,
  lines: string[],
  before: string[],
  lang: string,
): Promise<string[]> {
  const system = [
    `These are consecutive subtitle lines of a video in ${languageName(lang)}, transcribed from speech. Several people may be talking.`,
    `Insert the character ${MARK} directly before the first word of every turn where a DIFFERENT person starts speaking than the one who spoke just before — inside a line or at its start.`,
    'Typical signs: a question followed by its answer, a greeting and its reply, an interjection, a reaction to what was just said.',
    'If one person keeps talking, insert nothing. When in doubt, insert nothing.',
    `Do not change, add, remove or reorder any other character. Each input line is "<number>| <text>"; answer with exactly the same line numbers in the same format.`,
  ].join('\n');
  const context =
    before.length > 0
      ? `Lines before (context only, do not return):\n${before.join('\n')}\n\n`
      : '';
  const answer = await aiChat(
    target,
    [
      { role: 'system', content: system },
      {
        role: 'user',
        content: `${context}${lines.map((line, i) => `${i + 1}| ${line}`).join('\n')}`,
      },
    ],
    { maxTokens: 300 + lines.join('').length, temperature: 0, timeoutMs: 180_000 },
  );
  const out = [...lines];
  for (const row of answer.split('\n')) {
    const m = /^\s*(\d+)\s*\|\s*(.+?)\s*$/.exec(row);
    if (!m) continue;
    const index = Number(m[1]) - 1;
    const original = lines[index];
    // Nur übernehmen, wenn außer den Marken NICHTS verändert wurde
    if (original !== undefined && squash(m[2]!.replaceAll(MARK, ' ')) === original) {
      out[index] = squash(m[2]!.replace(new RegExp(`\\s*${MARK}\\s*`, 'g'), ` ${MARK}`));
    }
  }
  return out;
}

/** Einen markierten Cue aufteilen: eigene Cues je Person, oder Zeilen mit Gedankenstrich. */
export function splitMarkedCue(cue: Cue, marked: string): Cue[] {
  const parts = marked
    .split(MARK)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return [{ ...cue, text: wrapTwoLines(squash(cue.text)) }];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const length = cue.end - cue.start;
  if (length >= parts.length * MIN_OWN_CUE_SEC) {
    // Zeit anteilig nach Zeichen — aber jede Person bleibt lange genug stehen,
    // um gelesen zu werden (ein kurzes „Und der?" bekäme sonst eine halbe Sekunde)
    const spare = length - parts.length * MIN_OWN_CUE_SEC;
    const cues: Cue[] = [];
    let at = cue.start;
    for (const [i, part] of parts.entries()) {
      const until =
        i === parts.length - 1 ? cue.end : at + MIN_OWN_CUE_SEC + (spare * part.length) / total;
      cues.push({ start: at, end: until, text: wrapTwoLines(part) });
      at = until;
    }
    return cues;
  }
  // Zu kurz für eigene Cues: zusammen zeigen, je Person eine Zeile (höchstens
  // drei — was darüber hinausgeht, hängt an der letzten)
  const lines = [...parts.slice(0, 2), parts.slice(2).join(' ')].filter(Boolean);
  return [{ ...cue, text: lines.map((line) => `– ${line}`).join('\n') }];
}

export async function splitCuesBySpeaker(
  target: AiTarget,
  cues: Cue[],
  lang: string,
): Promise<Cue[]> {
  const out: Cue[] = [];
  for (let offset = 0; offset < cues.length; offset += BATCH) {
    const batch = cues.slice(offset, offset + BATCH);
    const lines = batch.map((cue) => squash(cue.text));
    const before = cues.slice(Math.max(0, offset - 4), offset).map((cue) => squash(cue.text));
    // Ein gescheiterter Schwung lässt nur diese Zeilen unmarkiert
    const marked = await markBatch(target, lines, before, lang).catch(() => lines);
    batch.forEach((cue, i) => out.push(...splitMarkedCue(cue, marked[i]!)));
  }
  return out;
}

export function formatSpeakerVtt(cues: Cue[]): string {
  const body = cues
    .map((cue) => `${formatStamp(cue.start)} --> ${formatStamp(cue.end)}\n${cue.text}`)
    .join('\n\n');
  return `WEBVTT\n\n${SPEAKER_NOTE}\n\n${body}\n`;
}

// ── Anstoßen ────────────────────────────────────────────────────────
// Eine Spur nach der anderen: Das Nachrüsten liefert Dutzende Spuren kurz
// hintereinander, und der KI-Server soll daneben für anderes frei bleiben.
let chain: Promise<void> = Promise.resolve();
const queued = new Set<string>();

async function speakerTarget(): Promise<AiTarget | null> {
  const s = await getSettings();
  if (!s.aiEnabled || !s.aiApiUrl || !s.aiChatModel || !s.aiSpeakerSplit) return null;
  return { url: aiBaseUrl(s.aiApiUrl), apiKey: s.aiApiKey, model: s.aiChatModel };
}

async function processCaption(videoId: string, lang: string): Promise<void> {
  const target = await speakerTarget();
  if (!target) return;
  const where = and(eq(videoCaptions.videoId, videoId), eq(videoCaptions.lang, lang));
  const row = await db.select().from(videoCaptions).where(where).get();
  if (!row?.autoGenerated) return;
  const text = await readFile(mediaFilePath(row.path), 'utf8').catch(() => '');
  if (!text || text.includes(SPEAKER_NOTE)) return;
  const cues = parseVtt(text);
  if (cues.length === 0) return;
  const split = await splitCuesBySpeaker(target, cues, lang);
  // Inzwischen neu erzeugt, ersetzt oder gelöscht? Dann gilt der neue Stand.
  const now = await db.select().from(videoCaptions).where(where).get();
  if (!now || now.path !== row.path) return;
  await upsertCaption(videoId, lang, formatSpeakerVtt(split), true);
}

/** Sprecherwechsel einer automatisch erzeugten Spur im Hintergrund nachtragen. */
export function queueSpeakerSplit(videoId: string, lang: string): void {
  const key = `${videoId}:${lang}`;
  if (queued.has(key)) return;
  queued.add(key);
  chain = chain
    .then(() => processCaption(videoId, lang))
    .catch((err: unknown) => {
      console.warn(
        `[ai] Sprecherwechsel ${key} fehlgeschlagen:`,
        err instanceof Error ? err.message : err,
      );
    })
    .finally(() => {
      queued.delete(key);
    });
}

/** Nur für Tests: wartet, bis die Schlange leer ist. */
export async function speakerSplitsSettled(): Promise<void> {
  while (queued.size > 0) await chain;
}

/**
 * Automatisch erzeugte Spuren, die noch nicht durchgesehen sind, einreihen —
 * beim Start und wenn der Admin die Funktion einschaltet. Die Kennung steht in
 * der Datei selbst; gelesen werden nur die ersten Bytes.
 */
export async function queueMissingSpeakerSplits(): Promise<number> {
  if (!(await speakerTarget())) return 0;
  const rows = await db
    .select({ videoId: videoCaptions.videoId, lang: videoCaptions.lang, path: videoCaptions.path })
    .from(videoCaptions)
    .innerJoin(videos, eq(videos.id, videoCaptions.videoId))
    .where(eq(videoCaptions.autoGenerated, true))
    .all();
  let count = 0;
  for (const row of rows) {
    const head = await readFile(mediaFilePath(row.path), 'utf8')
      .then((text) => text.slice(0, 200))
      .catch(() => SPEAKER_NOTE);
    if (head.includes(SPEAKER_NOTE)) continue;
    queueSpeakerSplit(row.videoId, row.lang);
    count++;
  }
  return count;
}
