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

/**
 * Unsignierte Medien-URL. Signiert NIEMALS — das ist die strukturelle Absicherung
 * für ActivityPub, RSS, oEmbed und Push: Deren URLs landen dauerhaft in fremden
 * Datenbanken bzw. bei Dritt-Gateways, ein ablaufender Token wäre dort fatal.
 * Für Video-Inhalte stattdessen videoMediaUrl() verwenden.
 */
export function mediaUrl(relPath: string | null): string | null {
  return relPath ? `${MEDIA_BASE}/media/${relPath}` : null;
}

/**
 * Medien-URL für Dateien eines VIDEOS (Thumbnail, Preview, HLS, Untertitel).
 *
 * Öffentliche Videos bekommen die normale (cachebare) URL. Zugriffsgeschützte
 * bekommen zusätzlich einen kurzlebigen Token, damit sie auch über eine separate
 * Medien-Domain abrufbar sind — dorthin schickt der Browser das host-only
 * Session-Cookie nicht, und die App hat gar keins.
 *
 * Ob „öffentlich" gilt, entscheidet DER WÄCHTER SELBST (memoisiert). Damit können
 * URL-Erzeugung und Zugriffsprüfung nicht auseinanderlaufen — eine Heuristik hier
 * hätte z. B. Kreis-Freigaben in öffentlichen Kanälen falsch eingestuft.
 *
 * Fail-closed: Ohne Request-Kontext (Hintergrund-Jobs) wird nicht signiert; das
 * ergibt ein sichtbar kaputtes Bild statt eines Leaks.
 */
export async function videoMediaUrl(
  relPath: string | null,
  videoId: string,
): Promise<string | null> {
  if (!relPath) return null;
  // Dynamischer Import: mediaAccess → videos → media wäre sonst ein Zyklus.
  const { canReadVideoMedia } = await import('./mediaAccess.js');
  if (await canReadVideoMedia(videoId, null, { original: false })) return mediaUrl(relPath);

  const { currentViewer } = await import('../lib/requestContext.js');
  const viewer = currentViewer();
  if (!viewer) return mediaUrl(relPath);

  const { signMediaToken } = await import('../lib/mediaToken.js');
  const token = signMediaToken(viewer.id, videoId, 'm', viewer.mediaEpoch);
  return `${mediaUrl(relPath)}?t=${token}`;
}

/**
 * Wie mediaUrl(), aber immer ABSOLUT — für Empfänger ohne Bezug zu unserem
 * Origin (Push-Nachrichten: das Gerät lädt das Bild selbst). Mit
 * MEDIA_BASE_URL ist die URL das schon; der relative /media/-Pfad bekommt die
 * Instanz-Basis davor. Unsigniert wie mediaUrl().
 */
export function absoluteMediaUrl(relPath: string | null): string | null {
  const url = mediaUrl(relPath);
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}${url}`;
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
