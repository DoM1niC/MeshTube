// Testdaten für die Browser-Tests: ein Nutzer mit Kanal, sechs Videos, drei
// Shorts (echte HLS-Clips aus ffmpeg, Vorschaubilder in Produktionsgröße 1280 px),
// Tags und eine gemischte Playlist.
//
// Der Server legt Videos per API als Entwurf an; „fertig transkodiert" wird
// direkt in der Datenbank gesetzt — ein Runner wäre für die Tests zu langsam.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Reihenfolge und Tags sind so gewählt, dass Listen-, Kanal- und Tag-Reihenfolge
 * sich unterscheiden (Kanal: neueste zuerst V6…V1; Playlist V4, S2, V2, V6, S1;
 * #berge: V5, V2, V1 + S2, S1).
 */
const SPECS = [
  { key: 'V1', title: 'Video 1', tags: ['berge'] },
  { key: 'V2', title: 'Video 2', tags: ['berge'] },
  { key: 'V3', title: 'Video 3', tags: ['see'] },
  { key: 'V4', title: 'Video 4', tags: ['see'] },
  { key: 'V5', title: 'Video 5', tags: ['berge'] },
  { key: 'V6', title: 'Video 6', tags: ['see'] },
  { key: 'S1', title: 'Short 1', tags: ['berge'], short: true },
  { key: 'S2', title: 'Short 2', tags: ['berge'], short: true },
  { key: 'S3', title: 'Short 3', tags: ['see'], short: true },
];

const PLAYLIST = ['V4', 'S2', 'V2', 'V6', 'S1'];

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);
}

/** 6-s-Clip als HLS (Master + eine Stufe) und ein Vorschaubild wie vom Runner. */
function makeMedia(mediaDir, id, short) {
  const dir = path.join(mediaDir, 'videos', id);
  const stream = path.join(dir, 'hls', 'v0');
  mkdirSync(stream, { recursive: true });
  mkdirSync(path.join(dir, 'thumbs'), { recursive: true });
  const size = short ? '360x640' : '640x360';
  ffmpeg([
    ...['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=25`],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440'],
    ...['-t', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'],
    ...['-c:a', 'aac', '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod'],
    ...['-hls_segment_filename', path.join(stream, 'seg%03d.ts'), path.join(stream, 'index.m3u8')],
  ]);
  writeFileSync(
    path.join(dir, 'hls', 'master.m3u8'),
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=${size},CODECS="avc1.42c01e,mp4a.40.2"`,
      'v0/index.m3u8',
      '',
    ].join('\n'),
  );
  // Vorschaubild in der Größe, die der Runner erzeugt (1280 breit), mit Muster —
  // ein einfarbiges Bild wäre für Größenvergleiche unrealistisch klein
  ffmpeg([
    ...['-f', 'lavfi', '-i', `testsrc2=size=${short ? '1280x2276' : '1280x720'}`],
    ...['-frames:v', '1', path.join(dir, 'thumbs', 'thumb-1.webp')],
  ]);
}

/** libsql-Client des Servers auf die Testdatenbank (keine sqlite3-CLI nötig). */
export function openDb({ dbFile, serverDir }) {
  const require = createRequire(path.join(serverDir, 'package.json'));
  const { createClient } = require('@libsql/client');
  return createClient({ url: `file:${dbFile}`, timeout: 5000 });
}

export async function seed({ apiBase, dbFile, mediaDir, serverDir }) {
  let cookie = '';
  async function api(method, url, body) {
    const res = await fetch(apiBase + url, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }

  const db = openDb({ dbFile, serverDir });

  await api('POST', '/api/v1/auth/register', {
    email: 'e2e@test.invalid',
    password: 'passwort123',
    displayName: 'Tester',
  });
  const [channel] = await api('GET', '/api/v1/channels/mine');

  const ids = {};
  const base = Date.now() - 3600_000;
  for (const [index, spec] of SPECS.entries()) {
    const draft = await api('POST', '/api/v1/videos', {
      channelId: channel.id,
      filename: `${spec.key}.mp4`,
      title: spec.title,
    });
    ids[spec.key] = draft.id;
    makeMedia(mediaDir, draft.id, !!spec.short);
    const at = base + index * 60_000;
    await db.execute({
      sql:
        `UPDATE videos SET status = 'ready', is_short = ?, short_preference = ?, duration_seconds = 6, ` +
        `width = ?, height = ?, hls_path = ?, thumbnail_path = ?, published_at = ?, created_at = ? WHERE id = ?`,
      args: [
        spec.short ? 1 : 0,
        spec.short ? 'short' : 'video',
        spec.short ? 360 : 640,
        spec.short ? 640 : 360,
        `videos/${draft.id}/hls/master.m3u8`,
        `videos/${draft.id}/thumbs/thumb-1.webp`,
        at,
        at,
        draft.id,
      ],
    });
    // Sichtbarkeit + Tags über die API (hält Suche und Tag-Tabellen konsistent)
    await api('PATCH', `/api/v1/videos/${draft.id}`, { visibility: 'public', tags: spec.tags });
  }
  db.close();

  const playlist = await api('POST', '/api/v1/playlists', {
    title: 'Meine Liste',
    visibility: 'public',
  });
  for (const key of PLAYLIST) {
    await api('POST', `/api/v1/playlists/${playlist.id}/videos`, { videoId: ids[key] });
  }

  return { cookie, channel: channel.handle, playlist: playlist.id, ids };
}
