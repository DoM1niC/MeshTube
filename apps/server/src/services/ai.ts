// KI-Funktionen über einen OpenAI-kompatiblen Server (Admin → Einstellungen →
// KI-Server): Metadaten-Vorschläge aus dem Transkript und Übersetzung von
// Untertiteln. Die Spracherkennung selbst läuft am Runner (er hat ffmpeg) und
// bekommt die Zugangsdaten mit dem Job (`asrConfigForRunner`).
import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import type { AiVideoSuggestion, AsrConfig } from '@meshtube/shared';
import { db } from '../db/index.js';
import { videoCaptions } from '../db/schema.js';
import {
  aiBaseUrl,
  aiChat,
  aiListModels,
  extractJsonObject,
  type AiTarget,
} from '../lib/aiClient.js';
import { ApiError } from '../lib/errors.js';
import { upsertCaption } from './captions.js';
import { mediaFilePath } from './media.js';
import { getSettings } from './settings.js';
import { normalizeTag } from './videos.js';

// ── Ziel ────────────────────────────────────────────────────────────

/** Sprachmodell der Instanz — wirft, wenn keins eingerichtet ist. */
export async function aiChatTarget(): Promise<AiTarget> {
  const s = await getSettings();
  if (!s.aiEnabled || !s.aiApiUrl || !s.aiChatModel) {
    throw new ApiError(409, 'AI_DISABLED', 'Auf dieser Instanz ist kein KI-Server eingerichtet.');
  }
  return { url: aiBaseUrl(s.aiApiUrl), apiKey: s.aiApiKey, model: s.aiChatModel };
}

/** Spracherkennung für Untertitel-Jobs; null = der Runner nimmt sein eigenes Whisper. */
export async function asrConfigForRunner(): Promise<AsrConfig | null> {
  const s = await getSettings();
  if (!s.aiEnabled || !s.aiApiUrl || !s.aiTranscribeModel) return null;
  return { url: aiBaseUrl(s.aiApiUrl), apiKey: s.aiApiKey, model: s.aiTranscribeModel };
}

/** Verbindung prüfen (Admin): Modelle abfragen, dann eine kurze Antwort holen. */
export async function testAiServer(): Promise<{
  models: string[];
  chatModel: string;
  chatMs: number | null;
}> {
  const s = await getSettings();
  if (!s.aiApiUrl) throw new ApiError(400, 'AI_INCOMPLETE', 'Der KI-Server braucht eine Adresse.');
  const url = aiBaseUrl(s.aiApiUrl);
  const models = await aiListModels({ url, apiKey: s.aiApiKey });
  let chatMs: number | null = null;
  if (s.aiChatModel) {
    const started = Date.now();
    await aiChat(
      { url, apiKey: s.aiApiKey, model: s.aiChatModel },
      [{ role: 'user', content: 'Reply with the single word: ok' }],
      { maxTokens: 20, temperature: 0, timeoutMs: 60_000 },
    );
    chatMs = Date.now() - started;
  }
  return { models, chatModel: s.aiChatModel, chatMs };
}

// ── WebVTT ──────────────────────────────────────────────────────────

export interface Cue {
  start: number;
  end: number;
  text: string;
}

function parseStamp(stamp: string): number {
  const parts = stamp.trim().replace(',', '.').split(':').map(Number);
  return parts.reduce((sum, part) => sum * 60 + part, 0);
}

export function formatStamp(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(
    Math.floor(ms / 1000) % 60,
  )}.${pad(ms % 1000, 3)}`;
}

/** Cues einer WebVTT-Datei (Kennungen, NOTE/STYLE-Blöcke und Positionsangaben fallen weg). */
export function parseVtt(vtt: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of vtt.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((line) => line.includes('-->'));
    if (at === -1) continue;
    const m = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/.exec(lines[at]!);
    if (!m) continue;
    const text = lines
      .slice(at + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (text) cues.push({ start: parseStamp(m[1]!), end: parseStamp(m[2]!), text });
  }
  return cues;
}

export function formatVtt(cues: Cue[]): string {
  const body = cues
    .map((cue) => `${formatStamp(cue.start)} --> ${formatStamp(cue.end)}\n${cue.text}`)
    .join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

async function loadCues(videoId: string, lang?: string): Promise<{ lang: string; cues: Cue[] }> {
  const rows = await db
    .select()
    .from(videoCaptions)
    .where(eq(videoCaptions.videoId, videoId))
    .all();
  // Ohne Wunsch: die Spur, die NICHT übersetzt wurde — also die älteste
  // (Übersetzungen entstehen immer nach ihrer Vorlage).
  const row = lang
    ? rows.find((r) => r.lang === lang)
    : [...rows].sort((a, b) => a.createdAt - b.createdAt)[0];
  if (!row) {
    throw new ApiError(
      409,
      'NO_TRANSCRIPT',
      'Dafür braucht das Video Untertitel — erst Untertitel erzeugen oder hochladen.',
    );
  }
  const text = await readFile(mediaFilePath(row.path), 'utf8').catch(() => '');
  const cues = parseVtt(text);
  if (cues.length === 0) {
    throw new ApiError(409, 'NO_TRANSCRIPT', 'Die Untertitel dieses Videos sind leer.');
  }
  return { lang: row.lang, cues };
}

// ── Vorschläge für Titel, Beschreibung, Tags, Kapitel ───────────────

const LANGUAGE_NAMES: Record<string, string> = {
  de: 'German',
  en: 'English',
  fr: 'French',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  nl: 'Dutch',
  pl: 'Polish',
  ru: 'Russian',
  tr: 'Turkish',
  uk: 'Ukrainian',
  cs: 'Czech',
  sv: 'Swedish',
  da: 'Danish',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
  ar: 'Arabic',
};

/** Name der Sprache für den Prompt; unbekannte Codes gehen so hinein, wie sie sind. */
export function languageName(lang: string): string {
  return LANGUAGE_NAMES[lang.split('-')[0]!.toLowerCase()] ?? lang;
}

function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h > 0
    ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
    : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

function clockToSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.floor(value));
  if (typeof value !== 'string' || !/^\d{1,2}(:\d{1,2}){1,2}$/.test(value.trim())) return null;
  return value
    .trim()
    .split(':')
    .map(Number)
    .reduce((sum, part) => sum * 60 + part, 0);
}

// Deckel für das Transkript im Prompt: reicht für gut zwei Stunden Sprache und
// bleibt auch bei Servern mit kleinem Kontext (32k Token) im Rahmen.
const TRANSCRIPT_MAX_CHARS = 60_000;

/**
 * Transkript mit Zeitmarken alle ~30 s. Längere Videos werden gleichmäßig
 * ausgedünnt statt abgeschnitten — sonst hörten die Kapitel in der Mitte auf.
 */
export function transcriptForPrompt(cues: Cue[]): string {
  const blocks: { at: number; text: string }[] = [];
  for (const cue of cues) {
    const last = blocks.at(-1);
    const text = cue.text.replace(/\s+/g, ' ');
    if (last && cue.start - last.at < 30) last.text += ` ${text}`;
    else blocks.push({ at: cue.start, text });
  }
  const total = blocks.reduce((sum, block) => sum + block.text.length + 10, 0);
  const share = Math.min(1, TRANSCRIPT_MAX_CHARS / total);
  return blocks
    .map((block) => {
      const keep = Math.max(80, Math.floor(block.text.length * share));
      const text = block.text.length > keep ? `${block.text.slice(0, keep)} …` : block.text;
      return `[${clock(block.at)}] ${text}`;
    })
    .join('\n');
}

/** Antwort des Modells in die feste Form bringen — nichts daraus wird ungeprüft übernommen. */
export function normalizeSuggestion(raw: unknown, durationSeconds: number): AiVideoSuggestion {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const text = (value: unknown, max: number) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';
  const tags = [
    ...new Set(
      (Array.isArray(o.tags) ? o.tags : [])
        .map((tag) => (typeof tag === 'string' ? normalizeTag(tag) : null))
        .filter((tag): tag is string => tag !== null),
    ),
  ].slice(0, 10);

  let chapters: AiVideoSuggestion['chapters'] = [];
  for (const entry of Array.isArray(o.chapters) ? o.chapters : []) {
    const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const seconds = clockToSeconds(item.time);
    const title = text(item.title, 80).replace(/\s+/g, ' ');
    if (seconds === null || !title) continue;
    if (durationSeconds > 0 && seconds >= durationSeconds) continue;
    if (chapters.length > 0 && seconds <= chapters.at(-1)!.seconds) continue;
    chapters.push({ seconds, title });
  }
  // Kapitel zählen im Player nur ab zwei Einträgen, beginnend bei 0:00
  if (chapters.length > 0 && chapters[0]!.seconds !== 0) {
    chapters =
      chapters[0]!.seconds < 20 ? [{ ...chapters[0]!, seconds: 0 }, ...chapters.slice(1)] : [];
  }
  if (chapters.length < 2) chapters = [];

  return {
    title: text(o.title, 120).replace(/\s+/g, ' '),
    description: text(o.description, 3000),
    tags,
    chapters,
  };
}

export async function suggestVideoMetadata(video: {
  id: string;
  title: string;
  durationSeconds: number | null;
  isShort: boolean;
}): Promise<AiVideoSuggestion> {
  const target = await aiChatTarget();
  const { lang, cues } = await loadCues(video.id);
  const duration = video.durationSeconds ?? 0;
  const wantChapters = !video.isShort && duration >= 180;
  const language = languageName(lang);

  const system = [
    'You write metadata for a video on a video platform, based on its transcript.',
    `Write everything in ${language}, the language of the transcript.`,
    'Answer with one JSON object and nothing else:',
    '{"title": string, "description": string, "tags": string[], "chapters": [{"time": "m:ss", "title": string}]}',
    '- title: at most 70 characters, concrete, no clickbait, no quotes, no emoji.',
    '- description: 2 to 4 sentences of plain text saying what the video covers. No timestamps, no hashtags, no markdown.',
    '- tags: 4 to 8 short topical tags, lowercase, without "#".',
    wantChapters
      ? '- chapters: 3 to 10 chapters covering the whole video, the first at 0:00, times taken from the [m:ss] marks in the transcript, strictly ascending, titles of at most 5 words.'
      : '- chapters: an empty array.',
    'Use only what the transcript says. Do not invent names, facts or links.',
  ].join('\n');
  const user = [
    `Current title: ${video.title}`,
    `Length: ${clock(duration)}`,
    '',
    'Transcript:',
    transcriptForPrompt(cues),
  ].join('\n');

  const answer = await aiChat(
    target,
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { maxTokens: 1500, temperature: 0.4, timeoutMs: 180_000 },
  );
  const suggestion = normalizeSuggestion(extractJsonObject(answer), duration);
  if (!suggestion.title && !suggestion.description) {
    throw new ApiError(
      502,
      'AI_BAD_ANSWER',
      'Der KI-Server hat keine brauchbare Antwort geliefert.',
    );
  }
  return suggestion;
}

// ── Untertitel übersetzen ───────────────────────────────────────────

/** Auf zwei etwa gleich lange Zeilen umbrechen (ab 42 Zeichen, nur an Wortgrenzen). */
export function wrapTwoLines(text: string): string {
  if (text.length <= 42) return text;
  const middle = text.length / 2;
  let best = -1;
  for (let i = text.indexOf(' '); i !== -1; i = text.indexOf(' ', i + 1)) {
    if (best === -1 || Math.abs(i - middle) < Math.abs(best - middle)) best = i;
  }
  return best === -1 ? text : `${text.slice(0, best)}\n${text.slice(best + 1)}`;
}

// Zeilen je Anfrage: klein genug, dass das Modell keine auslässt, groß genug
// für Zusammenhang über Satzgrenzen (ein Satz läuft oft über mehrere Cues).
const TRANSLATE_BATCH = 30;

/** Ein Schwung Zeilen; fehlt in der Antwort eine Nummer, bleibt dort `undefined`. */
async function translateBatch(
  target: AiTarget,
  lines: string[],
  from: string,
  to: string,
  title: string,
): Promise<(string | undefined)[]> {
  const system = [
    `You translate video subtitles from ${languageName(from)} to ${languageName(to)}.`,
    'Each input line is "<number>| <text>". Sentences may continue across lines.',
    'Answer with exactly the same line numbers in the same format, one line each, translated.',
    'Keep lines short enough to read as subtitles. Do not merge, split, drop or add lines.',
    'No comments, no explanations.',
  ].join('\n');
  const answer = await aiChat(
    target,
    [
      { role: 'system', content: system },
      {
        role: 'user',
        content: `Video title (context only): ${title}\n\n${lines
          .map((line, i) => `${i + 1}| ${line}`)
          .join('\n')}`,
      },
    ],
    { maxTokens: 200 + lines.join('').length, temperature: 0.2, timeoutMs: 180_000 },
  );
  const out: (string | undefined)[] = lines.map(() => undefined);
  for (const line of answer.split('\n')) {
    const m = /^\s*(\d+)\s*\|\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const index = Number(m[1]) - 1;
    if (index >= 0 && index < out.length && out[index] === undefined) out[index] = m[2];
  }
  return out;
}

export async function translateCues(
  target: AiTarget,
  cues: Cue[],
  from: string,
  to: string,
  title: string,
  onProgress?: (fraction: number) => void,
): Promise<Cue[]> {
  const out: Cue[] = [];
  for (let offset = 0; offset < cues.length; offset += TRANSLATE_BATCH) {
    const batch = cues.slice(offset, offset + TRANSLATE_BATCH);
    const lines = batch.map((cue) => cue.text.replace(/\s*\n\s*/g, ' '));
    let translated = await translateBatch(target, lines, from, to, title);
    // Ausgelassene Zeilen einmal einzeln nachholen; was dann noch fehlt,
    // bleibt im Original stehen (besser als eine Lücke im Bild).
    const missing = translated.flatMap((text, i) => (text === undefined ? [i] : []));
    if (missing.length > 0) {
      const retry = await translateBatch(
        target,
        missing.map((i) => lines[i]!),
        from,
        to,
        title,
      );
      translated = translated.map((text, i) => text ?? retry[missing.indexOf(i)]);
    }
    batch.forEach((cue, i) => out.push({ ...cue, text: wrapTwoLines(translated[i] ?? lines[i]!) }));
    onProgress?.(Math.min(1, (offset + batch.length) / cues.length));
  }
  return out;
}

// Laufende Übersetzungen leben nur im Arbeitsspeicher: Sie dauern Sekunden bis
// wenige Minuten, und nach einem Neustart startet man sie einfach neu — eine
// Tabelle samt Watchdog wäre dafür zu viel. Mit mehreren Server-Instanzen
// sähe nur die ausführende den Fortschritt; das Ergebnis liegt in der DB.
interface TranslationJob {
  videoId: string;
  lang: string;
  status: 'processing' | 'failed';
  progress: number;
  finishedAt?: number;
}
const translationJobs = new Map<string, TranslationJob>();
const FAILED_VISIBLE_MS = 10 * 60_000;

export function listTranslationJobs(
  videoId: string,
): { lang: string; status: string; progress: number; kind: 'translate' }[] {
  const now = Date.now();
  const items: { lang: string; status: string; progress: number; kind: 'translate' }[] = [];
  for (const [key, job] of translationJobs) {
    if (job.finishedAt && now - job.finishedAt > FAILED_VISIBLE_MS) translationJobs.delete(key);
    else if (job.videoId === videoId) {
      items.push({ lang: job.lang, status: job.status, progress: job.progress, kind: 'translate' });
    }
  }
  return items;
}

/** Nur für Tests: wartet, bis keine Übersetzung mehr läuft. */
export async function translationsSettled(): Promise<void> {
  while ([...translationJobs.values()].some((job) => job.status === 'processing')) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * Übersetzung einer Untertitelspur anstoßen. Kehrt sofort zurück; die Spur
 * erscheint als „automatisch erzeugt", sobald sie fertig ist.
 */
export async function startCaptionTranslation(
  video: { id: string; title: string },
  from: string,
  to: string,
): Promise<void> {
  if (from === to) {
    throw new ApiError(400, 'SAME_LANG', 'Quell- und Zielsprache sind gleich.');
  }
  const target = await aiChatTarget();
  const { cues } = await loadCues(video.id, from);
  const key = `${video.id}:${to}`;
  if (translationJobs.get(key)?.status === 'processing') {
    throw new ApiError(409, 'ALREADY_QUEUED', 'Für diese Sprache läuft bereits eine Übersetzung.');
  }
  const job: TranslationJob = { videoId: video.id, lang: to, status: 'processing', progress: 0 };
  translationJobs.set(key, job);
  void translateCues(target, cues, from, to, video.title, (fraction) => {
    job.progress = Math.round(fraction * 100);
  })
    .then(async (translated) => {
      await upsertCaption(video.id, to, formatVtt(translated), true);
      translationJobs.delete(key);
    })
    .catch((err: unknown) => {
      job.status = 'failed';
      job.finishedAt = Date.now();
      console.warn(
        `[ai] Übersetzung ${video.id} ${from}→${to} fehlgeschlagen:`,
        err instanceof Error ? err.message : err,
      );
    });
}
