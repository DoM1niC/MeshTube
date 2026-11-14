// Upload-Warteschlange: mehrere Videos gleichzeitig hochladen und jedes
// einzeln bearbeiten, während die anderen noch laufen.
//
// Modul- statt Seitenzustand: Ein Wechsel ins Studio oder auf eine andere
// Seite der App bricht nichts ab — die Übertragungen laufen weiter, und die
// Upload-Seite zeigt beim Zurückkommen denselben Stand. Neuladen oder
// Schließen des Tabs beendet sie dagegen; davor warnt `beforeunload`.
//
// Ablauf je Datei: Entwurf anlegen (POST /videos — SOFORT, damit sich jedes
// Video gleich bearbeiten und speichern lässt) → auf einen freien Platz warten
// → tus-Übertragung. Höchstens MAX_PARALLEL_UPLOADS Dateien gleichzeitig: Alle
// auf einmal teilten sich die Leitung, und das erste Video käme erst ganz am
// Ende in die Verarbeitung.
//
// Bewusst ohne t(): Die Fortschrittsleiste im Layout bindet dieses Modul ein,
// und Upload-Texte stehen im Verwaltungs-Wörterbuch (i18n-split.mjs). Fehler
// tragen deshalb nur die Meldung des Servers; den Rest übersetzt die Seite.

import * as tus from 'tus-js-client';
import type { PublicVideo, ShortPreference } from '@meshtube/shared';
import { apiFetch } from '#lib/api.ts';
import { uploadPresence } from '#lib/uploadPresence.svelte.ts';

export const MAX_PARALLEL_UPLOADS = 3;

export type UploadPhase = 'preparing' | 'waiting' | 'uploading' | 'paused' | 'done' | 'failed';

/** Formular je Video — dieselben Felder wie früher das eine Upload-Formular. */
export interface UploadDetails {
  title: string;
  description: string;
  visibility: 'public' | 'unlisted' | 'private';
  shortPreference: ShortPreference;
  /** '' = nicht sensibel (Select kennt kein null) */
  sensitiveType: '' | 'other' | 'violent' | 'sexual';
  tags: string[];
  categoryId: string;
  scheduleEnabled: boolean;
  scheduleValue: string;
}

/** Was „Auf alle übertragen" kopiert — Titel und Beschreibung sind je Video eigen. */
const SHARED_FIELDS = [
  'visibility',
  'shortPreference',
  'sensitiveType',
  'categoryId',
  'tags',
  'scheduleEnabled',
  'scheduleValue',
] as const satisfies readonly (keyof UploadDetails)[];

export interface UploadEntry {
  key: string;
  fileName: string;
  size: number;
  channelId: string;
  videoId: string | null;
  phase: UploadPhase;
  /** 0–100, ganze Prozent */
  progress: number;
  /** Woran es scheiterte: Entwurf anlegen oder Übertragung */
  errorKind: 'draft' | 'transfer' | null;
  /** Meldung des Servers bzw. von tus — null: Die Seite nimmt ihren Standardtext. */
  errorMessage: string | null;
  /** Lohnt ein neuer Versuch? Nicht bei falschem Format, zu großer Datei … */
  retryable: boolean;
  details: UploadDetails;
  /** Angaben beim Anlegen (JSON) — Vergleichsbasis, solange nie gespeichert */
  initialJson: string;
  /** Angaben beim letzten Speichern (JSON) — null: nie gespeichert, das Video bleibt privat. */
  savedJson: string | null;
  saving: boolean;
  saveFailed: boolean;
  saveError: string | null;
  /** „Planen“ angehakt, aber kein Datum bzw. eines in der Vergangenheit — das Formular nennt den Grund. */
  scheduleIssue: 'missing' | 'past' | null;
}

export const uploads = $state({
  entries: [] as UploadEntry[],
  /** Im Formular geöffneter Eintrag */
  selected: null as string | null,
  /**
   * Zählt Ereignisse, die das Kontingent verändern (Übertragung begonnen — der
   * Server merkt die Größe dann vor —, abgeschlossen, abgebrochen). Die Seite
   * lädt daran die Kontingent-Anzeige nach.
   */
  revision: 0,
});

// Nicht reaktiv: Dateien und tus-Objekte gehören in keinen Proxy.
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bewusst ohne Reaktivität
const files = new Map<string, File>();
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bewusst ohne Reaktivität
const transfers = new Map<string, tus.Upload>();
// Entwürfe nacheinander anlegen — in der Reihenfolge der Auswahl (Studio
// sortiert nach Anlagezeit).
let draftChain: Promise<void> = Promise.resolve();
let owner: string | null = null;
let counter = 0;

/** Server-Codes, bei denen ein neuer Versuch mit derselben Datei nichts ändert. */
const PERMANENT_ERRORS = new Set([
  'CONTENT_MISMATCH',
  'UNSUPPORTED_FORMAT',
  'FILE_TOO_LARGE',
  'ALREADY_UPLOADED',
  'NOT_FOUND',
  'FORBIDDEN',
]);

function find(key: string): UploadEntry | undefined {
  return uploads.entries.find((e) => e.key === key);
}

/** Titel aus dem Dateinamen — dieselbe Regel wie beim Server (createVideoDraft). */
export function defaultTitle(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').slice(0, 120) || fileName.slice(0, 120);
}

/** Angaben geändert, seit sie zuletzt gespeichert (bzw. angelegt) wurden? */
export function isDirty(entry: UploadEntry): boolean {
  return JSON.stringify(entry.details) !== (entry.savedJson ?? entry.initialJson);
}

/** Läuft noch etwas (oder wartet darauf)? */
export function isBusy(entry: UploadEntry): boolean {
  return (
    entry.phase === 'preparing' ||
    entry.phase === 'waiting' ||
    entry.phase === 'uploading' ||
    entry.phase === 'paused'
  );
}

/** Muss noch gespeichert werden (nie gespeichert oder seitdem geändert)? */
export function needsSave(entry: UploadEntry): boolean {
  return entry.videoId !== null && (entry.savedJson === null || isDirty(entry));
}

/** Gesamtfortschritt nach Bytes (fehlgeschlagene zählen nicht mit). */
export function overallProgress(): number {
  let total = 0;
  let sent = 0;
  for (const e of uploads.entries) {
    if (e.phase === 'failed') continue;
    total += e.size;
    sent += e.size * e.progress;
  }
  return total > 0 ? Math.floor(sent / total) : 0;
}

/**
 * Warteschlange an ein Konto binden. Wechselt das Konto (Abmelden, anderes
 * Konto im selben Tab), wird alles abgebrochen — die Übertragungen liefen mit
 * der alten Sitzung ohnehin ins Leere.
 */
export function ensureUploadOwner(userId: string | null): void {
  if (owner === userId) return;
  if (owner !== null) {
    for (const transfer of transfers.values()) void transfer.abort();
    transfers.clear();
    files.clear();
    uploads.entries = [];
    uploads.selected = null;
  }
  owner = userId;
}

/** Dateien einreihen (geprüft hat die Seite: Format, Größe, Kontingent). */
export function addUploads(list: File[], channelId: string): void {
  if (list.length === 0) return;
  watch();
  let first: string | null = null;
  for (const file of list) {
    const key = `u${++counter}`;
    first ??= key;
    files.set(key, file);
    const details: UploadDetails = {
      title: defaultTitle(file.name),
      description: '',
      visibility: 'public',
      shortPreference: 'auto',
      sensitiveType: '',
      tags: [],
      categoryId: '',
      scheduleEnabled: false,
      scheduleValue: '',
    };
    uploads.entries.push({
      key,
      fileName: file.name,
      size: file.size,
      channelId,
      videoId: null,
      phase: 'preparing',
      progress: 0,
      errorKind: null,
      errorMessage: null,
      retryable: true,
      details,
      initialJson: JSON.stringify(details),
      savedJson: null,
      saving: false,
      saveFailed: false,
      saveError: null,
      scheduleIssue: null,
    });
    queueDraft(key);
  }
  if (!uploads.selected || !find(uploads.selected)) uploads.selected = first;
}

function queueDraft(key: string): void {
  draftChain = draftChain.then(() => createDraft(key));
}

async function createDraft(key: string): Promise<void> {
  const entry = find(key);
  if (!entry || entry.phase !== 'preparing') return;
  try {
    const res = await apiFetch('/api/v1/videos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: entry.channelId, filename: entry.fileName }),
    });
    if (!res.ok) {
      const { message, code } = await serverError(res);
      fail(key, 'draft', message, code);
      return;
    }
    const video = (await res.json()) as PublicVideo;
    const current = find(key);
    if (!current) {
      // Während des Anlegens entfernt — den Entwurf nicht liegen lassen
      void apiFetch(`/api/v1/videos/${video.id}`, { method: 'DELETE' }).catch(() => {});
      return;
    }
    current.videoId = video.id;
    current.phase = 'waiting';
    pump();
  } catch {
    fail(key, 'draft', null, null);
  }
}

function fail(
  key: string,
  kind: 'draft' | 'transfer',
  message: string | null,
  code: string | null,
): void {
  const entry = find(key);
  if (!entry) return;
  entry.phase = 'failed';
  entry.errorKind = kind;
  entry.errorMessage = message;
  entry.retryable = !(code && PERMANENT_ERRORS.has(code));
}

/** Freie Plätze mit wartenden Dateien füllen (in Listenreihenfolge). */
function pump(): void {
  let running = uploads.entries.filter((e) => e.phase === 'uploading').length;
  for (const entry of uploads.entries) {
    if (running >= MAX_PARALLEL_UPLOADS) break;
    if (entry.phase !== 'waiting') continue;
    startTransfer(entry.key);
    running++;
  }
}

function startTransfer(key: string): void {
  const entry = find(key);
  const file = files.get(key);
  if (!entry || !file || !entry.videoId) return;
  entry.phase = 'uploading';
  entry.errorKind = null;
  entry.errorMessage = null;
  let transfer = transfers.get(key);
  if (!transfer) {
    transfer = new tus.Upload(file, {
      endpoint: '/api/v1/upload',
      metadata: { videoId: entry.videoId, filename: file.name, filetype: file.type },
      retryDelays: [0, 1000, 3000, 5000, 10000],
      // Fortgesetzt wird im selben Tab über das Upload-Objekt — gemerkte
      // Fingerabdrücke im localStorage würden nur liegen bleiben.
      storeFingerprintForResuming: false,
      onUploadUrlAvailable: () => {
        uploads.revision++;
      },
      onProgress: (sent, total) => {
        const current = find(key);
        const percent = total > 0 ? Math.floor((sent / total) * 100) : 0;
        if (current && current.progress !== percent) current.progress = percent;
      },
      onSuccess: () => {
        transfers.delete(key);
        files.delete(key);
        const current = find(key);
        if (current) {
          current.phase = 'done';
          current.progress = 100;
        }
        uploads.revision++;
        pump();
      },
      onError: (err) => {
        // Pausiert/entfernt: tus meldet dann nichts, aber sicher ist sicher
        if (find(key)?.phase === 'uploading') {
          const { message, code } = tusError(err);
          fail(key, 'transfer', message, code);
        }
        uploads.revision++;
        pump();
      },
    });
    transfers.set(key, transfer);
  }
  transfer.start();
}

export function pauseUpload(key: string): void {
  const entry = find(key);
  const transfer = transfers.get(key);
  if (!entry || entry.phase !== 'uploading' || !transfer) return;
  entry.phase = 'paused';
  void transfer.abort();
  pump();
}

/**
 * Fortsetzen bzw. neu versuchen. Bewusst sofort, auch über dem Limit — es ist
 * ein ausdrücklicher Wunsch, kein automatischer Start.
 */
export function resumeUpload(key: string): void {
  const entry = find(key);
  if (!entry) return;
  if (entry.phase === 'failed' && entry.errorKind === 'draft') {
    entry.phase = 'preparing';
    entry.errorKind = null;
    entry.errorMessage = null;
    queueDraft(key);
  } else if (entry.phase === 'paused' || entry.phase === 'failed') {
    startTransfer(key);
  }
}

/**
 * Aus der Liste nehmen. Was noch nicht fertig ist, wird abgebrochen und der
 * Entwurf gelöscht (er gäbe sonst bis zum Aufräumen nach 24 h reservierten
 * Platz nicht frei); ein fertiges Video bleibt, es verschwindet nur hier.
 */
export async function removeUpload(key: string): Promise<void> {
  const index = uploads.entries.findIndex((e) => e.key === key);
  if (index < 0) return;
  const { phase, videoId } = uploads.entries[index]!;
  const transfer = transfers.get(key);
  transfers.delete(key);
  files.delete(key);
  uploads.entries.splice(index, 1);
  if (uploads.selected === key) {
    uploads.selected = (uploads.entries[index] ?? uploads.entries[index - 1])?.key ?? null;
  }
  pump();
  if (phase === 'done') return;
  // terminate: auch die halbe Datei auf dem Server wegräumen
  if (transfer) await transfer.abort(true).catch(() => {});
  if (videoId) {
    await apiFetch(`/api/v1/videos/${videoId}`, { method: 'DELETE' }).catch(() => {});
  }
  uploads.revision++;
}

/** Fertige, gespeicherte Einträge ausblenden (die Videos bleiben natürlich). */
export function clearFinishedUploads(): void {
  uploads.entries = uploads.entries.filter((e) => e.phase !== 'done' || needsSave(e));
  if (uploads.selected && !find(uploads.selected)) {
    uploads.selected = uploads.entries[0]?.key ?? null;
  }
}

/** Alles Fertige und Gescheiterte vergessen (✕ an der Leiste, nichts läuft mehr). */
export function forgetFinishedUploads(): void {
  for (const entry of uploads.entries) {
    if (isBusy(entry)) continue;
    // Gescheiterte halten Datei und tus-Objekt noch für einen neuen Versuch
    transfers.delete(entry.key);
    files.delete(entry.key);
    if (entry.phase === 'failed' && entry.videoId) {
      void apiFetch(`/api/v1/videos/${entry.videoId}`, { method: 'DELETE' }).catch(() => {});
    }
  }
  uploads.entries = uploads.entries.filter(isBusy);
  if (uploads.selected && !find(uploads.selected)) {
    uploads.selected = uploads.entries[0]?.key ?? null;
  }
}

/** Angaben eines Videos speichern (PATCH). */
export async function saveUploadDetails(key: string): Promise<boolean> {
  const entry = find(key);
  if (!entry || !entry.videoId || entry.saving) return false;
  const details = $state.snapshot(entry.details);
  entry.saveFailed = false;
  entry.saveError = null;
  entry.scheduleIssue = null;
  // Der Haken steht nur bei „öffentlich“ im Formular — nur dann zählt er
  const scheduling = details.scheduleEnabled && details.visibility === 'public';
  const publishedAt = scheduling ? Date.parse(details.scheduleValue) : null;
  // „Planen“ ohne (lesbares) Datum: null hieße SOFORT veröffentlichen — genau
  // das Gegenteil dessen, was der Haken sagt. Nicht speichern, Grund nennen.
  // Ein Zeitpunkt in der Vergangenheit veröffentlichte ebenfalls sofort — und
  // datierte das Video zurück (die App lehnt beides genauso ab).
  if (publishedAt !== null && (!Number.isFinite(publishedAt) || publishedAt <= Date.now())) {
    entry.saveFailed = true;
    entry.scheduleIssue = Number.isFinite(publishedAt) ? 'past' : 'missing';
    return false;
  }
  entry.saving = true;
  let ok = false;
  try {
    const res = await apiFetch(`/api/v1/videos/${entry.videoId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: details.title,
        description: details.description,
        visibility: details.visibility,
        shortPreference: details.shortPreference,
        sensitiveType: details.sensitiveType === '' ? null : details.sensitiveType,
        tags: details.tags,
        categoryId: details.categoryId || null,
        publishedAt,
      }),
    });
    ok = res.ok;
    const current = find(key);
    if (current && ok) current.savedJson = JSON.stringify(details);
    else if (current) {
      current.saveFailed = true;
      current.saveError = (await serverError(res)).message;
    }
  } catch {
    const current = find(key);
    if (current) current.saveFailed = true;
  } finally {
    const current = find(key);
    if (current) current.saving = false;
  }
  return ok;
}

/** Alle Videos speichern, die es noch brauchen — nacheinander. */
export async function saveAllUploads(): Promise<{ saved: number; failed: number }> {
  let saved = 0;
  let failed = 0;
  for (const key of uploads.entries.filter(needsSave).map((e) => e.key)) {
    if (await saveUploadDetails(key)) saved++;
    else failed++;
  }
  return { saved, failed };
}

/** Einstellungen (nicht Titel/Beschreibung) eines Videos auf alle anderen übertragen. */
export function applyToOtherUploads(key: string): number {
  const source = find(key);
  if (!source) return 0;
  const details = $state.snapshot(source.details);
  let count = 0;
  for (const entry of uploads.entries) {
    if (entry.key === key || (entry.phase === 'failed' && !entry.videoId)) continue;
    for (const field of SHARED_FIELDS) copyField(entry.details, details, field);
    count++;
  }
  return count;
}

function copyField<K extends keyof UploadDetails>(
  target: UploadDetails,
  source: UploadDetails,
  field: K,
): void {
  const value = source[field];
  // Listen kopieren — sonst teilten sich zwei Formulare dieselben Tags
  target[field] = (Array.isArray(value) ? [...value] : value) as UploadDetails[K];
}

// ── Leiste im Layout + Warnung beim Schließen ──────────────────────────────

let watching = false;
let guarded = false;

function onBeforeUnload(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

function setUnloadGuard(on: boolean): void {
  if (on === guarded) return;
  guarded = on;
  // Nur solange nötig: ein dauerhafter beforeunload-Listener nähme der Seite
  // den Back-Forward-Cache.
  if (on) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
}

function watch(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  $effect.root(() => {
    $effect(() => {
      const busy = uploads.entries.some(isBusy);
      uploadPresence.active = busy || uploads.entries.some(needsSave);
      // Gewarnt wird nur, wenn wirklich etwas verloren ginge: laufende
      // Übertragungen oder getippte, nicht gespeicherte Angaben. Ein nie
      // angefasstes Formular bleibt einfach ein privater Entwurf.
      setUnloadGuard(busy || uploads.entries.some((e) => e.videoId !== null && isDirty(e)));
    });
  });
}

// ── Fehlermeldungen ────────────────────────────────────────────────────────

async function serverError(
  res: Response,
): Promise<{ message: string | null; code: string | null }> {
  const body = (await res.json().catch(() => null)) as {
    error?: { message?: unknown; code?: unknown };
  } | null;
  return {
    message: typeof body?.error?.message === 'string' ? body.error.message : null,
    code: typeof body?.error?.code === 'string' ? body.error.code : null,
  };
}

/**
 * Meldung des Servers aus der tus-Antwort (`{ error: { code, message } }`,
 * z. B. „Die Datei ist kein MP4-Video“) — tus-js-client hängt sonst nur den
 * rohen Antworttext an seine eigene, englische Fehlermeldung.
 */
function tusError(err: Error): { message: string | null; code: string | null } {
  const body = (
    err as { originalResponse?: { getBody?: () => string } | null }
  ).originalResponse?.getBody?.();
  if (body) {
    try {
      const parsed = (JSON.parse(body) as { error?: { message?: unknown; code?: unknown } }).error;
      if (typeof parsed?.message === 'string' && parsed.message) {
        return {
          message: parsed.message,
          code: typeof parsed.code === 'string' ? parsed.code : null,
        };
      }
    } catch {
      /* kein JSON (Proxy-Fehlerseite o. Ä.) */
    }
  }
  return { message: err.message || null, code: null };
}
