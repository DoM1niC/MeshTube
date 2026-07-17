import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { env } from '../env.js';

const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

// Lädt ein Avatar-Bild (z. B. picture-Claim vom OIDC-Provider), re-encodiert es
// als 256×256-WebP und legt es unter MEDIA_DIR/avatars/ ab. Best effort: bei
// Fehlern wird null zurückgegeben, der Login schlägt deswegen nicht fehl.
export async function storeAvatarFromUrl(userId: string, url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_DOWNLOAD_BYTES) return null;

    const webp = await sharp(buf)
      .rotate()
      .resize(256, 256, { fit: 'cover' })
      .webp({ quality: 85 })
      .toBuffer();

    const relPath = path.posix.join('avatars', `${userId}.webp`);
    const absPath = path.join(env.MEDIA_DIR, relPath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, webp);
    return relPath;
  } catch {
    return null;
  }
}
