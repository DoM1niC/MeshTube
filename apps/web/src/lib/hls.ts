import type HlsType from 'hls.js';

/**
 * hls.js passend zur Quelle laden.
 *
 * Runner-Ausgabe (`/media/videos/…` — eigene Videos, auch die einer föderierten
 * MeshTube-Instanz): Ton im selben Segment, Untertitel als `<track>`. Dafür
 * reicht die Light-Variante, 113 statt 177 kB gzip bei jedem Abspielen.
 * Alles andere — PeerTube, der eigene Remote-Proxy, Live über MediaMTX — kann
 * den Ton als eigene Spur liefern (`EXT-X-MEDIA:TYPE=AUDIO`); das beherrscht nur
 * die volle Variante, mit der leichten liefe das Bild dort stumm.
 */
export async function loadHls(src: string): Promise<typeof HlsType> {
  return isRunnerHls(src)
    ? (await import('hls.js/light')).default
    : (await import('hls.js')).default;
}

export function isRunnerHls(src: string): boolean {
  try {
    return new URL(src, 'http://relativ.invalid').pathname.startsWith('/media/videos/');
  } catch {
    return false;
  }
}
