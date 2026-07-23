import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { env } from '../env.js';
import { ApiError } from '../lib/errors.js';

// Client-Zuschnitt wird NIE blind gespeichert: Re-Encode als WebP in fester
// Zielgröße (entfernt auch EXIF & Co.).
export async function processImage(
  input: Buffer,
  opts: { width: number; height: number; quality?: number; fit?: 'cover' | 'inside' },
): Promise<Buffer> {
  try {
    return await sharp(input)
      .rotate()
      .resize(opts.width, opts.height, {
        fit: opts.fit ?? 'cover',
        // Emotes (fit: 'inside') behalten Seitenverhältnis + Transparenz
        withoutEnlargement: opts.fit === 'inside',
      })
      .webp({ quality: opts.quality ?? 85 })
      .toBuffer();
  } catch {
    throw new ApiError(400, 'INVALID_IMAGE', 'Die Datei ist kein gültiges Bild.');
  }
}

// Speichert unter MEDIA_DIR/<relDir>/<filename> und gibt den relativen Pfad zurück.
export async function saveMediaFile(
  relDir: string,
  filename: string,
  data: Buffer,
): Promise<string> {
  const relPath = path.posix.join(relDir, filename);
  const absPath = path.join(env.MEDIA_DIR, relPath);
  await mkdir(path.dirname(absPath), { recursive: true });
  await writeFile(absPath, data);
  return relPath;
}

export async function deleteMediaFile(relPath: string | null | undefined): Promise<void> {
  if (!relPath) return;
  await rm(path.join(env.MEDIA_DIR, relPath), { force: true }).catch(() => {});
}

export async function deleteMediaDir(relDir: string): Promise<void> {
  await rm(path.join(env.MEDIA_DIR, relDir), { recursive: true, force: true }).catch(() => {});
}

// Basis für öffentliche Medien-URLs: separate Domain (MEDIA_BASE_URL, z. B.
// https://media.example.org) oder — leer — same-origin über /media.
const MEDIA_BASE = env.MEDIA_BASE_URL.replace(/\/$/, '');

export function mediaUrl(relPath: string | null): string | null {
  return relPath ? `${MEDIA_BASE}/media/${relPath}` : null;
}

/**
 * Medien-URL BEWUSST same-origin (ohne MEDIA_BASE_URL) — für zugriffsgeschützte
 * Inhalte (private Videos, eingeschränkte Kanäle).
 *
 * Grund: Das Session-Cookie ist host-only für die Haupt-Domain und erreicht eine
 * separate Medien-Domain nie; der Zugriffsschutz sähe dort immer einen Gast und
 * würde 404 liefern. Same-origin trägt das Cookie mit — und nicht-öffentliche
 * Inhalte gehören ohnehin nicht auf ein CDN.
 */
export function mediaUrlLocal(relPath: string | null): string | null {
  return relPath ? `/media/${relPath}` : null;
}

// Basis für Downloads (API-Pfad). Über MEDIA_BASE_URL läuft auch der Download
// über die Medien-Domain; leer = same-origin.
export function mediaBaseUrl(): string {
  return MEDIA_BASE;
}

// Absoluter Dateipfad unter MEDIA_DIR (z. B. fürs Streamen eines Downloads).
export function mediaFilePath(relPath: string): string {
  return path.join(env.MEDIA_DIR, relPath);
}
