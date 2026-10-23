// HLS-Playlists geschützter Videos serverseitig umschreiben: an jede relative
// URI den Medien-Token hängen.
//
// Warum serverseitig und nicht per hls.js-xhrSetup: Auf iOS/Safari läuft natives
// HLS (video.src = …) — dort gibt es keinen Hook. Ebenso Player der nativen App,
// die eine URL einfach abspielen. Serverseitig deckt EINE Stelle alle Player ab, inklusive
// der drei Ebenen master.m3u8 → <höhe>/index.m3u8 → seg_XXXX.
//
// Absolute URIs (http://, https://, //) werden NIEMALS angefasst.

const URI_ATTR = /URI="([^"]*)"/g;

function isAbsolute(uri: string): boolean {
  return uri.startsWith('http://') || uri.startsWith('https://') || uri.startsWith('//');
}

function withToken(uri: string, token: string): string {
  if (!uri || isAbsolute(uri)) return uri;
  return `${uri}${uri.includes('?') ? '&' : '?'}t=${token}`;
}

export function rewriteHlsPlaylist(body: string, token: string): string {
  return body
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed === '') return line;
      if (trimmed.startsWith('#')) {
        // #EXT-X-MAP / #EXT-X-MEDIA / #EXT-X-KEY / #EXT-X-I-FRAME-STREAM-INF / …
        if (!trimmed.includes('URI="')) return line;
        return line.replace(URI_ATTR, (_m, uri: string) => `URI="${withToken(uri, token)}"`);
      }
      // Segment- bzw. Varianten-Playlist-Zeile
      return withToken(trimmed, token);
    })
    .join('\n');
}
