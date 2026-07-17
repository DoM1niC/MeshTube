import { eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import { db } from '../db/index.js';
import { emotes } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { deleteMediaFile, mediaUrl, processImage, saveMediaFile } from './media.js';

export type DbEmote = typeof emotes.$inferSelect;

export interface PublicEmote {
  id: string;
  code: string;
  url: string;
}

// Emote-Code: 2–30 Zeichen, Buchstaben/Ziffern/Unterstrich (im Chat als :code:)
export const emoteCodeSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_]{2,30}$/, 'Code: 2–30 Zeichen, nur Buchstaben, Ziffern, _');

function toPublicEmote(e: DbEmote): PublicEmote {
  return { id: e.id, code: e.code, url: mediaUrl(e.imagePath)! };
}

export async function listEmotes(): Promise<PublicEmote[]> {
  const rows = await db.select().from(emotes).orderBy(emotes.code).all();
  return rows.map(toPublicEmote);
}

// Emote anlegen oder (bei gleichem Code) das Bild ersetzen.
export async function upsertEmote(
  code: string,
  imageData: Buffer,
  createdBy: string,
): Promise<PublicEmote> {
  const parsedCode = emoteCodeSchema.parse(code);
  const processed = await processImage(imageData, {
    width: 128,
    height: 128,
    fit: 'inside',
    quality: 90,
  });
  const existing = await db.select().from(emotes).where(eq(emotes.code, parsedCode)).get();
  const relPath = await saveMediaFile('emotes', `${parsedCode}-${Date.now()}.webp`, processed);

  if (existing) {
    await deleteMediaFile(existing.imagePath);
    await db.update(emotes).set({ imagePath: relPath }).where(eq(emotes.id, existing.id));
    return toPublicEmote({ ...existing, imagePath: relPath });
  }
  const row: typeof emotes.$inferInsert = {
    id: uuidv7(),
    code: parsedCode,
    imagePath: relPath,
    createdBy,
    createdAt: Date.now(),
  };
  await db.insert(emotes).values(row);
  return toPublicEmote(row as DbEmote);
}

export async function deleteEmote(id: string): Promise<void> {
  const emote = await db.select().from(emotes).where(eq(emotes.id, id)).get();
  if (!emote) throw new ApiError(404, 'NOT_FOUND', 'Emote nicht gefunden.');
  await deleteMediaFile(emote.imagePath);
  await db.delete(emotes).where(eq(emotes.id, id));
}
