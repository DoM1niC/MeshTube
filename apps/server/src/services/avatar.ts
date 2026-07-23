import sharp from 'sharp';
import { deleteMediaFile, saveMediaFile } from './media.js';

const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

// Lädt ein Avatar-Bild (z. B. picture-Claim vom OIDC-Provider), re-encodiert es
// als 256×256-WebP und legt es unter MEDIA_DIR/avatars/ ab. Best effort: bei
// Fehlern wird null zurückgegeben, der Login schlägt deswegen nicht fehl.
//
// WICHTIG: zeitgestempelter Dateiname. Medien werden mit
// `Cache-Control: immutable, max-age=1 Jahr` ausgeliefert (siehe app.ts) — bei
// einem stabilen Namen (userId.webp, in-place überschrieben) bliebe ein
// geänderter Avatar ein Jahr lang unsichtbar. Der Vorgänger wird aufgeräumt.
export async function storeAvatarFromUrl(
  userId: string,
  url: string,
  previousPath?: string | null,
): Promise<string | null> {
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

    const relPath = await saveMediaFile('avatars', `${userId}-${Date.now()}.webp`, webp);
    // Alten Avatar aufräumen (nie den gerade geschriebenen)
    if (previousPath && previousPath !== relPath && previousPath.startsWith('avatars/')) {
      await deleteMediaFile(previousPath);
    }
    return relPath;
  } catch {
    return null;
  }
}
