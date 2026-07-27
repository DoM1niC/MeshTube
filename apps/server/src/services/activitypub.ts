import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { channels, instanceSettings } from '../db/schema.js';
import { env } from '../env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { generateRsaKeyPair, sha256Digest, signRequest } from '../lib/httpSignature.js';
import { mediaUrl } from './media.js';
import type { DbChannel } from './channels.js';
import type { DbVideo } from './videos.js';

export const AP_CONTEXT = [
  'https://www.w3.org/ns/activitystreams',
  'https://w3id.org/security/v1',
  {
    pt: 'https://joinpeertube.org/ns#',
    uuid: 'pt:uuid',
    views: { '@type': 'sc:Number', '@id': 'pt:views' },
    sc: 'http://schema.org/',
    // MeshTube-eigene Terme. `isShort` transportiert die vom Uploader gewählte
    // Video-Art (AP/PeerTube kennen kein Short-Konzept — ohne dieses Feld muss
    // die Gegenstelle nach Dauer raten und macht aus kurzen Videos Shorts).
    // Die *Count-Felder sind die Zahlen der likes/dislikes/comments-Collections
    // direkt im Objekt: PeerTube bekommt weiterhin die Collection-URLs, MeshTube
    // spart sich drei HTTP-Fetches je Video.
    mt: 'https://meshtube.eu/ns#',
    isShort: { '@type': 'sc:Boolean', '@id': 'mt:isShort' },
    likesCount: { '@type': 'sc:Number', '@id': 'mt:likesCount' },
    dislikesCount: { '@type': 'sc:Number', '@id': 'mt:dislikesCount' },
    commentsCount: { '@type': 'sc:Number', '@id': 'mt:commentsCount' },
  },
];

export const PUBLIC_AUDIENCE = 'https://www.w3.org/ns/activitystreams#Public';
export const AP_CONTENT_TYPE = 'application/activity+json';

export function baseUrl(): string {
  return env.PUBLIC_BASE_URL.replace(/\/$/, '');
}

export function localDomain(): string {
  return new URL(env.PUBLIC_BASE_URL).host;
}

export function channelActorUri(handle: string): string {
  return `${baseUrl()}/ap/channels/${handle}`;
}

export function accountActorUri(handle: string): string {
  return `${baseUrl()}/ap/accounts/${handle}`;
}

export function videoObjectUri(videoId: string): string {
  return `${baseUrl()}/ap/videos/${videoId}`;
}

// Engagement-Collections eines lokalen Videos (PeerTube-Namensschema)
export function videoCollectionUri(
  videoId: string,
  kind: 'likes' | 'dislikes' | 'comments' | 'shares',
): string {
  return `${videoObjectUri(videoId)}/${kind}`;
}

// AP-Note eines Kommentars UNTER einem lokalen Video. Bewusst ein anderer Pfad
// als /ap/comments/:id (das sind unsere Kommentare zu FREMDEN Videos) —
// zwei getrennte Tabellen, zwei getrennte ID-Räume.
export function videoCommentNoteUri(commentId: string): string {
  return `${baseUrl()}/ap/video-comments/${commentId}`;
}

export function instanceActorUri(): string {
  return `${baseUrl()}/ap/actor`;
}

// mediaUrl() liefert je nach MEDIA_BASE_URL bereits eine ABSOLUTE URL (separate
// Medien-Domain) oder einen relativen /media/-Pfad. Nur den relativen Fall mit
// der Instanz-Basis präfixen — sonst entstünde bei gesetztem MEDIA_BASE_URL ein
// doppeltes „https://base…https://media…", und PeerTube verwirft icon/HLS-URL.
function absoluteMedia(url: string | null): string | null {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : `${baseUrl()}${url}`;
}

// Nur browser- UND PeerTube-taugliche progressive Container (PeerTubes
// MIMETYPES.AP_VIDEO). mkv/mov/avi fallen bewusst weg — sie wären weder als
// „web-video" abspielbar noch würde PeerTubes isRemoteVideoUrlValid sie annehmen.
const WEB_VIDEO_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
};

// Progressive Original-Datei als „web-video"-Eintrag fürs AP-url-Array.
// KRITISCH für die PeerTube-Föderation: PeerTube importiert ein Remote-Video nur,
// wenn es mindestens EINE echte Video-Datei findet (gelesen aus `url`). MeshTubes
// HLS-Eintrag trägt einen leeren `tag`, liefert also 0 Dateien — ohne diesen
// Eintrag baut PeerTube ein Video mit 0 Dateien und verwirft es still.
// Voraussetzung: gespeicherte Maße (width/height), Größe und ein taugliches
// Format; sonst wird KEIN Eintrag erzeugt (null → per .filter(Boolean) entfernt).
function webVideoUrl(video: DbVideo) {
  if (
    !video.originalPath ||
    video.width == null ||
    video.height == null ||
    video.originalSizeBytes == null
  ) {
    return null;
  }
  const ext = video.originalPath.split('.').pop()?.toLowerCase() ?? '';
  const mediaType = WEB_VIDEO_MIME[ext];
  if (!mediaType) return null;
  return {
    type: 'Link',
    mediaType,
    href: absoluteMedia(mediaUrl(video.originalPath)),
    // PeerTube-PFLICHT (isRemoteVideoUrlValid): height + size müssen gültige Ints
    // sein, sonst filtert PeerTube den Eintrag weg.
    width: video.width,
    height: video.height,
    size: video.originalSizeBytes,
    // Explizit als progressives „web-video" markieren (PeerTube defaultet Top-
    // Level-url-Einträge zwar ohnehin darauf — aber versionssicher).
    attachment: [{ type: 'PropertyValue', name: 'peertube_format_flag', value: 'web-video' }],
  };
}

// ── Schlüsselverwaltung ──────────────────────────────────────────────

export async function ensureChannelKeys(
  channel: DbChannel,
): Promise<{ publicKeyPem: string; privateKeyPem: string }> {
  if (channel.apPublicKeyPem && channel.apPrivateKeyPemEnc) {
    return {
      publicKeyPem: channel.apPublicKeyPem,
      privateKeyPem: decryptSecret(channel.apPrivateKeyPemEnc),
    };
  }
  const pair = generateRsaKeyPair();
  await db
    .update(channels)
    .set({
      apPublicKeyPem: pair.publicKeyPem,
      apPrivateKeyPemEnc: encryptSecret(pair.privateKeyPem),
    })
    .where(eq(channels.id, channel.id));
  return pair;
}

// Instanz-Actor (für signierte Fetches und Instanz-Follows)
const INSTANCE_PUB_KEY = 'apInstancePublicKeyPem';
const INSTANCE_PRIV_KEY = 'apInstancePrivateKeyPemEnc';

export async function ensureInstanceKeys(): Promise<{
  publicKeyPem: string;
  privateKeyPem: string;
}> {
  const rows = await db.select().from(instanceSettings).all();
  const pub = rows.find((r) => r.key === INSTANCE_PUB_KEY);
  const priv = rows.find((r) => r.key === INSTANCE_PRIV_KEY);
  if (pub && priv) {
    return {
      publicKeyPem: JSON.parse(pub.value) as string,
      privateKeyPem: decryptSecret(JSON.parse(priv.value) as string),
    };
  }
  const pair = generateRsaKeyPair();
  const now = Date.now();
  await db
    .insert(instanceSettings)
    .values([
      { key: INSTANCE_PUB_KEY, value: JSON.stringify(pair.publicKeyPem), updatedAt: now },
      {
        key: INSTANCE_PRIV_KEY,
        value: JSON.stringify(encryptSecret(pair.privateKeyPem)),
        updatedAt: now,
      },
    ])
    .onConflictDoNothing();
  return pair;
}

// ── Actor-/Objekt-Builder ────────────────────────────────────────────

export function buildChannelActor(channel: DbChannel, publicKeyPem: string) {
  const uri = channelActorUri(channel.handle);
  return {
    '@context': AP_CONTEXT,
    id: uri,
    type: 'Group',
    preferredUsername: channel.handle,
    name: channel.name,
    summary: channel.description || null,
    url: `${baseUrl()}/channel/@${channel.handle}`,
    inbox: `${uri}/inbox`,
    outbox: `${uri}/outbox`,
    followers: `${uri}/followers`,
    following: `${uri}/following`,
    endpoints: { sharedInbox: `${baseUrl()}/ap/inbox` },
    attributedTo: [{ type: 'Person', id: accountActorUri(channel.handle) }],
    icon: channel.avatarPath
      ? {
          type: 'Image',
          mediaType: 'image/webp',
          url: absoluteMedia(mediaUrl(channel.avatarPath)),
        }
      : undefined,
    // Banner (PeerTube-Group-Actor `image`) — damit Remote-Instanzen unser Banner
    // zeigen. Feste Zielgröße 1920×600 (siehe Bild-Pipeline).
    image: channel.bannerPath
      ? {
          type: 'Image',
          mediaType: 'image/webp',
          url: absoluteMedia(mediaUrl(channel.bannerPath)),
          width: 1920,
          height: 600,
        }
      : undefined,
    publicKey: {
      id: `${uri}#main-key`,
      owner: uri,
      publicKeyPem,
    },
  };
}

// Person-Actor des Kanal-Inhabers (PeerTube erwartet Account + Kanal;
// teilt sich das Schlüsselpaar mit dem Kanal).
// ACHTUNG, PeerTube-Kompatibilität: (1) followers/following sind dort
// PFLICHT-Felder der Actor-Validierung — ohne sie wird der Actor (und damit
// jeder föderierte Kommentar/Like) still verworfen. (2) preferredUsername
// muss sich vom Group-Actor unterscheiden: PeerTube speichert Actors
// eindeutig pro (preferredUsername, Host), und den Kanal-Handle belegt
// bereits die Group — deshalb das ».account«-Suffix (PeerTube selbst trennt
// analog »foo« und »foo_channel«).
export function accountPreferredUsername(handle: string): string {
  return `${handle}.account`;
}

export function buildAccountActor(channel: DbChannel, ownerName: string, publicKeyPem: string) {
  const uri = accountActorUri(channel.handle);
  return {
    '@context': AP_CONTEXT,
    id: uri,
    type: 'Person',
    preferredUsername: accountPreferredUsername(channel.handle),
    name: ownerName,
    url: `${baseUrl()}/channel/@${channel.handle}`,
    inbox: `${uri}/inbox`,
    outbox: `${uri}/outbox`,
    followers: `${uri}/followers`,
    following: `${uri}/following`,
    endpoints: { sharedInbox: `${baseUrl()}/ap/inbox` },
    publicKey: {
      id: `${uri}#main-key`,
      owner: uri,
      publicKeyPem,
    },
  };
}

// name = Instanzname aus den Admin-Einstellungen (nicht die Software-Marke:
// so heißt die Instanz im Fediverse genauso wie im eigenen Header).
export function buildInstanceActor(publicKeyPem: string, name: string) {
  const uri = instanceActorUri();
  return {
    '@context': AP_CONTEXT,
    id: uri,
    type: 'Application',
    preferredUsername: localDomain(),
    name,
    inbox: `${baseUrl()}/ap/inbox`,
    outbox: `${uri}/outbox`,
    endpoints: { sharedInbox: `${baseUrl()}/ap/inbox` },
    publicKey: {
      id: `${uri}#main-key`,
      owner: uri,
      publicKeyPem,
    },
  };
}

// PeerTube validiert das Video-`uuid`-Feld strikt als UUID *Version 4*
// (isUUIDValid → validator.isUUID(x, 4)). MeshTube-IDs sind UUIDv7, das
// Versions-Nibble (Index 14) ist also '7' → sanitizeAndCheckVideoTorrentObject
// verwirft SONST das ganze Video-Objekt still (DEBUG) und PeerTube listet nichts.
// Nur das gesendete uuid-Feld wird v4-förmig; id/url/DB bleiben die echte
// UUIDv7. Deterministisch & kollisionsfrei (nur das Versions-Nibble ändert sich,
// die restlichen 31 bleiben erhalten; das Varianten-Nibble ist bei v7 schon 8–b).
export function peertubeUuid(id: string): string {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/i.test(id)
    ? `${id.slice(0, 14)}4${id.slice(15)}`
    : id;
}

export function buildVideoObject(video: DbVideo, channel: DbChannel) {
  const uri = videoObjectUri(video.id);
  const followersUri = `${channelActorUri(channel.handle)}/followers`;
  const published = new Date(video.publishedAt ?? video.createdAt).toISOString();
  // `updated` MUSS die letzte Änderung tragen, nicht das Veröffentlichungsdatum:
  // Remote-Instanzen erkennen nur daran, dass ihre Kopie veraltet ist. Solange
  // hier ein statischer Wert stand, blieb drüben alles auf dem Stand des
  // Erstimports — inklusive fehlender commentsPolicy.
  const updated = new Date(
    video.updatedAt ?? video.publishedAt ?? video.createdAt,
  ).toISOString();
  return {
    '@context': AP_CONTEXT,
    id: uri,
    type: 'Video',
    // PeerTube lehnt Titel > 120 Zeichen ab (isVideoNameValid) → abschneiden,
    // sonst würde das ganze Video verworfen.
    name: video.title.slice(0, 120),
    content: video.description || null,
    mediaType: 'text/markdown',
    uuid: peertubeUuid(video.id),
    views: video.views ?? 0,
    duration: `PT${video.durationSeconds ?? 0}S`,
    published,
    // PeerTube-PFLICHTFELD: fehlt `updated`, verwirft der Validator
    // (sanitizeAndCheckVideoTorrentObject) das Video komplett → nicht gelistet.
    updated,
    // 1 = VideoState.PUBLISHED.
    state: 1,
    waitTranscoding: false,
    downloadEnabled: video.downloadEnabled,
    // Kommentare: PeerTube 6+ liest NUR `commentsPolicy` (1 = ENABLED,
    // 2 = DISABLED, 3 = REQUIRES_APPROVAL) und übernimmt den Wert ungeprüft —
    // fehlt das Feld, stand unter jedem föderierten Video „Kommentare sind
    // deaktiviert", und eingehende Kommentare lehnte PeerTube ab. Das boolesche
    // `commentsEnabled` bleibt für ältere Versionen daneben stehen.
    commentsEnabled: true,
    commentsPolicy: 1,
    isLiveBroadcast: false,
    sensitive: video.sensitiveType !== null,
    // Video-Art, wie der Uploader sie festgelegt hat (mt:isShort). Ohne dieses
    // Feld rät die Gegenstelle nach Dauer — ein bewusst als „Video" markierter
    // 40-Sekünder landete drüben sonst im Shorts-Feed.
    isShort: video.isShort,
    // Engagement: Collections (PeerTube crawlt die URLs) + die Zahlen direkt
    // im Objekt (MeshTube liest sie ohne Zusatz-Fetch).
    likes: videoCollectionUri(video.id, 'likes'),
    dislikes: videoCollectionUri(video.id, 'dislikes'),
    shares: videoCollectionUri(video.id, 'shares'),
    comments: videoCollectionUri(video.id, 'comments'),
    likesCount: video.likesCount,
    dislikesCount: video.dislikesCount,
    commentsCount: video.commentsCount,
    attributedTo: [
      { type: 'Group', id: channelActorUri(channel.handle) },
      { type: 'Person', id: accountActorUri(channel.handle) },
    ],
    icon: video.thumbnailPath
      ? [
          {
            type: 'Image',
            mediaType: 'image/webp',
            url: absoluteMedia(mediaUrl(video.thumbnailPath)),
            width: 1280,
            height: 720,
          },
        ]
      : undefined,
    url: [
      {
        type: 'Link',
        mediaType: 'text/html',
        href: `${baseUrl()}/watch/${video.id}`,
      },
      // Progressive Original-Datei (mp4/webm/ogg) — ohne diese echte Video-Datei
      // importiert PeerTube das HLS-only-Video nicht (leerer HLS-`tag` = 0 Dateien).
      webVideoUrl(video),
      video.hlsPath
        ? {
            type: 'Link',
            mediaType: 'application/x-mpegURL',
            href: absoluteMedia(mediaUrl(video.hlsPath)),
            // PeerTubes isRemoteVideoUrlValid verlangt für den HLS-Eintrag ein
            // Array `tag`. Leer erlaubt (fileless HLS-Playlist bleibt abspielbar
            // über die master.m3u8) — MeshTube hat keine Pro-Auflösung-MP4-Dateien.
            tag: [],
          }
        : undefined,
    ].filter(Boolean),
    to: [PUBLIC_AUDIENCE],
    cc: [followersUri],
  };
}

// Announce-Aktivität für ein Video (Outbox-Eintrag UND Live-Push an Follower).
// Objekt = Video-URI (PeerTube dereferenziert es signiert via GET /ap/videos/:id).
// Stabile id → dieselbe logische Announce bei Backfill und Push, damit Remote-
// Server sie idempotent behandeln.
export function buildVideoAnnounce(video: DbVideo, channel: DbChannel) {
  const actor = channelActorUri(channel.handle);
  return {
    type: 'Announce',
    id: `${actor}/videos/${video.id}/announce`,
    actor,
    to: [PUBLIC_AUDIENCE],
    cc: [`${actor}/followers`],
    object: videoObjectUri(video.id),
  };
}

// ── Signierte HTTP-Kommunikation ─────────────────────────────────────

export async function signedFetch(
  url: string,
  opts: {
    method?: 'GET' | 'POST';
    body?: unknown;
    keyId: string;
    privateKeyPem: string;
  },
): Promise<Response> {
  const method = opts.method ?? 'GET';
  const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const headers = signRequest({
    keyId: opts.keyId,
    privateKeyPem: opts.privateKeyPem,
    method,
    url,
    body,
  });
  return fetch(url, {
    method,
    headers: {
      ...headers,
      accept: `${AP_CONTENT_TYPE}, application/ld+json`,
      ...(body !== undefined ? { 'content-type': AP_CONTENT_TYPE } : {}),
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
}

// AP-Dokumente (Actor, Video, Outbox-Seite) sind klein. Antworten werden hart
// begrenzt, damit ein bösartiger Remote uns nicht per Multi-GB-Body ins OOM
// treibt (die 15-s-Timeout begrenzt nur die Zeit, nicht die Größe).
const MAX_AP_BODY_BYTES = 2 * 1024 * 1024;

async function readCappedJson<T>(res: Response, max: number): Promise<T | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return null;
  const reader = res.body?.getReader();
  if (!reader) {
    const text = await res.text();
    if (text.length > max) return null;
    return JSON.parse(text) as T;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
}

// Remote-Objekt (Actor, Video, …) mit dem Instanz-Schlüssel laden
export async function fetchApObject<T = Record<string, unknown>>(uri: string): Promise<T | null> {
  const keys = await ensureInstanceKeys();
  try {
    const res = await signedFetch(uri, {
      keyId: `${instanceActorUri()}#main-key`,
      privateKeyPem: keys.privateKeyPem,
    });
    if (!res.ok) return null;
    return await readCappedJson<T>(res, MAX_AP_BODY_BYTES);
  } catch {
    return null;
  }
}

export { sha256Digest };
