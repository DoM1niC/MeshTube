import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { env } from './env.js';

// Binärpfad konfigurierbar (Default = Name im PATH); bei systemd ggf. YTDLP_PATH setzen.
const YTDLP = env.YTDLP_PATH;

// yt-dlp braucht ffmpeg zum Mergen/Recode (bei YouTube sind Video+Audio getrennt).
// Es sucht ffmpeg selbst im PATH — liegt es dort nicht (nur FFMPEG_PATH gesetzt),
// muss der Ort explizit mitgegeben werden, sonst bleibt der Download unvollständig.
// Cookies (Netscape-Format) für Quellen mit Anmeldepflicht — z. B.
// altersbeschränkte YouTube-Videos. Der Pfad kommt pro Job herein, damit
// parallele Worker sich nicht dieselbe Datei teilen.
function cookiesArgs(cookiesPath?: string | null): string[] {
  return cookiesPath ? ['--cookies', cookiesPath] : [];
}

function ffmpegLocationArgs(): string[] {
  return env.FFMPEG_PATH.includes('/') ? ['--ffmpeg-location', path.dirname(env.FFMPEG_PATH)] : [];
}

export interface ImportMetadata {
  title?: string;
  description?: string;
  tags: string[];
}

export function ytDlpAvailable(): string | null {
  const result = spawnSync(YTDLP, ['--version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trim();
}

function runYtDlp(args: string[], collectStdout = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(YTDLP, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderrTail = '';
    child.stdout.on('data', (chunk: Buffer) => {
      if (collectStdout) stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-1500);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`yt-dlp Exit-Code ${code}: …${stderrTail.slice(-500)}`));
    });
  });
}

export async function fetchImportMetadata(
  url: string,
  cookiesPath?: string | null,
): Promise<ImportMetadata> {
  const json = await runYtDlp(
    ['--dump-single-json', '--no-playlist', '--skip-download', ...cookiesArgs(cookiesPath), url],
    true,
  );
  const data = JSON.parse(json) as {
    title?: string;
    description?: string;
    tags?: string[];
    categories?: string[];
  };
  return {
    title: data.title,
    description: data.description,
    tags: [...(data.tags ?? []), ...(data.categories ?? [])].slice(0, 10),
  };
}

export interface ChannelImportInfo {
  name: string;
  description?: string;
  avatarUrl?: string;
  bannerUrl?: string;
  videoUrls: string[];
}

// Unix-ms → YYYYMMDD (für yt-dlp --dateafter, UTC)
function ymd(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

// Welche Inhalte ein Kanal-Import holt.
export type ImportContentKind = 'all' | 'videos' | 'shorts';

// YouTube-Kanalseiten haben eigene Reiter für Videos und Shorts. Wer nur eine
// Sorte will, bekommt sie am zuverlässigsten (und schnellsten) direkt von dort —
// die Dauer-Heuristik weiter unten ist nur der Notnagel für Quellen ohne Reiter.
// Eine URL, die schon auf einen Reiter zeigt, bleibt unangetastet.
function channelTabUrl(url: string, kind: ImportContentKind): string {
  if (kind === 'all') return url;
  const root =
    /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)\/?$/i;
  if (!root.test(url)) return url;
  return `${url.replace(/\/$/, '')}/${kind === 'shorts' ? 'shorts' : 'videos'}`;
}

// Reiter-Playlist → Inhaltsart. YouTube liefert die Reiter als eigene
// Playlists („Videos", „Shorts", „Live"), erkennbar an der URL, notfalls am
// Titel („<Kanal> - Shorts"). Die URL-Regel gilt NUR für youtube.com: Bei
// PeerTube endet die ganz normale Kanalseite auf /videos und enthält beides —
// sie als „Reiter" zu lesen, hätte bei „nur Shorts" alles aussortiert.
function tabKind(entry: {
  url?: string;
  webpage_url?: string;
  title?: string;
}): ImportContentKind | null {
  const href = entry.webpage_url ?? entry.url ?? '';
  if (/^https?:\/\/(?:www\.|m\.)?youtube\.com\//i.test(href)) {
    if (/\/shorts(\/|$|\?)/i.test(href)) return 'shorts';
    if (/\/(videos|streams)(\/|$|\?)/i.test(href)) return 'videos';
  }
  const title = entry.title?.toLowerCase().trim() ?? '';
  if (/\bshorts$/.test(title)) return 'shorts';
  if (/\b(videos|live|streams)$/.test(title)) return 'videos';
  return null;
}

// Kanal-/Profilseite auslesen: Metadaten + Videoliste (ohne Downloads).
// maxVideos <= 0 = unbegrenzt (alle). sinceMs (optional) = nur Videos ab diesem
// Datum: dann NICHT flach listen (flat-playlist liefert keine Daten), sondern
// mit --dateafter + --break-on-reject (yt-dlp listet neueste zuerst und stoppt
// beim ersten zu alten Video) — dafür etwas langsamer.
export async function fetchChannelInfo(
  url: string,
  maxVideos: number,
  sinceMs?: number | null,
  // Backfill (>HARD_CAP-Kanäle): ab dieser 1-basierten Listenposition weiterlisten
  rangeStart?: number | null,
  cookiesPath?: string | null,
  // nur Videos / nur Shorts / alles; shortMaxSeconds = Grenze der Instanz
  contentKind: ImportContentKind = 'all',
  shortMaxSeconds = 180,
): Promise<ChannelImportInfo> {
  const unlimited = maxVideos <= 0;
  const HARD_CAP_RANGE = 5000;
  const playlistItems =
    rangeStart != null && rangeStart > 0
      ? ['--playlist-items', `${rangeStart}:${rangeStart + HARD_CAP_RANGE - 1}`]
      : unlimited
        ? []
        : ['--playlist-items', `1:${maxVideos}`];
  const listUrl = channelTabUrl(url, contentKind);
  // Quellen ohne Reiter (PeerTube, TikTok …) verraten in der FLACHEN Liste die
  // Dauer nicht — dort steht nur Titel und URL. Wer dort gezielt Videos oder
  // Shorts will, braucht die ausführliche Liste (ein Metadaten-Abruf je Video,
  // genau wie beim Startdatum-Filter). Bei sehr großen/unbegrenzten Läufen
  // bleibt es bei der flachen Liste: Ein Kanal mit 5000 Videos wäre sonst
  // stundenlang am Auflisten, bevor das erste Video importiert wird.
  const DETAIL_CAP = 500;
  const detailed =
    contentKind !== 'all' &&
    tabKind({ url: listUrl }) === null &&
    maxVideos > 0 &&
    maxVideos <= DETAIL_CAP;
  const dateArgs =
    sinceMs != null
      ? ['--dateafter', ymd(sinceMs), '--break-on-reject']
      : detailed
        ? []
        : ['--flat-playlist'];
  const json = await runYtDlp(
    ['--dump-single-json', ...dateArgs, ...playlistItems, ...cookiesArgs(cookiesPath), listUrl],
    true,
  );
  // Einträge können verschachtelt sein: YouTube-Kanal-Root-URLs (/@handle)
  // liefern eine Playlist von TAB-Playlists („Videos", „Shorts", „Live"),
  // deren entries erst die echten Videos enthalten.
  interface FlatEntry {
    url?: string;
    webpage_url?: string;
    ie_key?: string;
    _type?: string;
    title?: string;
    duration?: number | null;
    entries?: FlatEntry[];
  }
  const data = JSON.parse(json) as {
    title?: string;
    channel?: string;
    uploader?: string;
    description?: string;
    thumbnails?: Array<{ url?: string; id?: string; preference?: number; width?: number }>;
    entries?: FlatEntry[];
  };

  // Avatar: yt-dlp markiert YouTube-Avatare mit id "avatar_uncropped";
  // Banner mit id "banner_uncropped". Fallback: bestes Thumbnail.
  const thumbs = data.thumbnails ?? [];
  const avatar =
    thumbs.find((t) => t.id === 'avatar_uncropped')?.url ??
    thumbs.filter((t) => t.url).sort((a, b) => (b.preference ?? 0) - (a.preference ?? 0))[0]?.url;
  const banner =
    thumbs.find((t) => t.id === 'banner_uncropped')?.url ??
    thumbs.filter((t) => (t.width ?? 0) >= 1500).sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]
      ?.url;

  // Playlist-Einträge (YouTube-Tabs) rekursiv abgehen: erst deren entries
  // enthalten die echten Video-URLs. Dedup, falls ein Video in mehreren
  // Tabs auftaucht (z. B. Live-Aufzeichnungen).
  const videoUrls: string[] = [];
  const seen = new Set<string>();
  // Passt der Eintrag zur gewünschten Art? Reihenfolge der Belege: Reiter der
  // Quelle → Dauer des Eintrags → gar kein Beleg. Ohne jeden Beleg wird NICHT
  // aussortiert: Lieber ein Video zu viel, als dass ein Profil ohne Reiter und
  // ohne Dauerangabe (TikTok, manche PeerTube-Instanzen) leer bliebe.
  const matches = (entry: FlatEntry, tab: ImportContentKind | null): boolean => {
    if (contentKind === 'all') return true;
    if (tab) return tab === contentKind;
    const duration = entry.duration;
    if (typeof duration !== 'number' || duration <= 0) return true;
    return duration <= shortMaxSeconds === (contentKind === 'shorts');
  };
  const collect = (entries: FlatEntry[] | undefined, tab: ImportContentKind | null) => {
    for (const entry of entries ?? []) {
      if (entry._type === 'playlist') {
        collect(entry.entries, tabKind(entry) ?? tab);
        continue;
      }
      const href = entry.webpage_url ?? entry.url;
      if (!href || seen.has(href)) continue;
      seen.add(href);
      if (!matches(entry, tab)) continue;
      videoUrls.push(href);
    }
  };
  collect(data.entries, contentKind === 'all' ? null : tabKind({ url: listUrl }));

  // TikTok & Co.: die flache Profil-Liste enthält weder channel/uploader noch
  // Thumbnails — der echte Anzeigename steckt in den Video-Metadaten. Einmal
  // das erste Video nachladen; schlägt das fehl, bleibt der Playlist-Titel.
  let name = data.channel ?? data.uploader ?? data.title ?? 'Importierter Kanal';
  if (!data.channel && !data.uploader && videoUrls[0]) {
    try {
      const vj = await runYtDlp(
        [
          '--dump-single-json',
          '--no-playlist',
          '--skip-download',
          ...cookiesArgs(cookiesPath),
          videoUrls[0],
        ],
        true,
      );
      const v = JSON.parse(vj) as { channel?: string; uploader?: string };
      name = v.channel ?? v.uploader ?? name;
    } catch {
      // Video nicht lesbar → Playlist-Titel (Handle) reicht
    }
  }

  // Harte Obergrenze pro Lauf — MUSS zum Server-Schema (videoUrls max 5000)
  // passen, sonst lehnt der Complete-Request die ganze Liste ab. Gilt für BEIDE
  // Zweige (auch ein explizit gesetztes maxVideos > 5000 wird gekappt). Beim
  // laufenden Sync liegen neue Videos ohnehin oben; ein initialer Backfill eines
  // Kanals mit > 5000 Videos erfasst allerdings nur die neuesten 5000.
  const HARD_CAP = 5000;
  return {
    name,
    description: data.description,
    avatarUrl: avatar,
    bannerUrl: banner,
    videoUrls: videoUrls.slice(0, unlimited ? HARD_CAP : Math.min(maxVideos, HARD_CAP)),
  };
}

// Lädt das Video als MP4 (max. 1080p) nach destPath.
export async function downloadImport(
  url: string,
  destPath: string,
  cookiesPath?: string | null,
): Promise<void> {
  await runYtDlp([
    ...ffmpegLocationArgs(),
    ...cookiesArgs(cookiesPath),
    '--no-playlist',
    '-f',
    'bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b',
    '--merge-output-format',
    'mp4',
    '--recode-video',
    'mp4',
    '-o',
    destPath,
    url,
  ]);
}
