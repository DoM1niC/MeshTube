import { and, desc, eq, isNull, like, lte, or } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { FastifyBaseLogger } from 'fastify';
import { db } from '../db/index.js';
import {
  channelFollowers,
  channels,
  follows,
  remoteActors,
  remoteVideos,
  videos,
} from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import {
  accountActorUri,
  AP_CONTEXT,
  buildChannelActor,
  buildVideoAnnounce,
  buildVideoObject,
  channelActorUri,
  ensureChannelKeys,
  ensureInstanceKeys,
  fetchApObject,
  instanceActorUri,
  PUBLIC_AUDIENCE,
  signedFetch,
  videoObjectUri,
} from './activitypub.js';
import { findChannelByHandle, type DbChannel } from './channels.js';
import { blockedRemoteActorExclusion } from './blocks.js';
import { remoteHlsFields } from './remoteMediaHosts.js';
import { getSettings } from './settings.js';
import type { DbVideo } from './videos.js';

export type DbRemoteActor = typeof remoteActors.$inferSelect;
export type DbRemoteVideo = typeof remoteVideos.$inferSelect;

type ApObject = Record<string, unknown>;

// ── Domain-Sperren ───────────────────────────────────────────────────

export async function isDomainBlocked(domain: string): Promise<boolean> {
  const settings = await getSettings();
  if (!settings.federationEnabled) return true;
  return settings.federationBlockedDomains.some(
    (blocked) => domain === blocked || domain.endsWith(`.${blocked}`),
  );
}

// ── Remote-Actors ────────────────────────────────────────────────────

interface RemoteActorDoc {
  id: string;
  type?: string;
  preferredUsername?: string;
  name?: string;
  // Kanalbeschreibung (PeerTube/Mastodon senden sie als `summary`)
  summary?: string;
  inbox?: string;
  endpoints?: { sharedInbox?: string };
  publicKey?: { publicKeyPem?: string };
  icon?: { url?: string } | Array<{ url?: string }>;
  // Banner des Kanals (PeerTube-Group-Actor); mal Objekt, mal Array mit
  // mehreren Auflösungen.
  image?: { url?: string; width?: number } | Array<{ url?: string; width?: number }>;
}

function actorAvatar(doc: RemoteActorDoc): string | null {
  const icon = Array.isArray(doc.icon) ? doc.icon[0] : doc.icon;
  return icon?.url ?? null;
}

function actorBanner(doc: RemoteActorDoc): string | null {
  // PeerTube liefert `image` als Array mehrerer Auflösungen (z. B. 600×100 und
  // 1920×317) — das breiteste fürs Vollbreiten-Banner wählen.
  const images = Array.isArray(doc.image) ? doc.image : doc.image ? [doc.image] : [];
  if (images.length === 0) return null;
  const best = images.reduce((a, b) => ((b.width ?? 0) > (a.width ?? 0) ? b : a));
  return best.url ?? null;
}

// PeerTube-`summary` ist Klartext, Mastodon liefert HTML (`<p>`, Links). Tags
// entfernen und Basis-Entities dekodieren, damit der „Über"-Text sauber ist.
function actorSummary(doc: RemoteActorDoc): string | null {
  if (!doc.summary) return null;
  const text = doc.summary
    .replace(/<\/(p|div)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => {
      try {
        return String.fromCodePoint(Number(n));
      } catch {
        return '';
      }
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text || null;
}

export async function upsertRemoteActor(
  uri: string,
  opts?: { force?: boolean },
): Promise<DbRemoteActor | null> {
  const domain = new URL(uri).host;
  if (await isDomainBlocked(domain)) return null;

  const existing = await db.select().from(remoteActors).where(eq(remoteActors.uri, uri)).get();
  // Cache: nur alle 24 h neu laden (force überspringt den Cache, z. B. bei einem
  // eingehenden Actor-Update).
  if (
    !opts?.force &&
    existing &&
    existing.lastFetchedAt &&
    Date.now() - existing.lastFetchedAt < 86_400_000
  ) {
    return existing;
  }

  const doc = await fetchApObject<RemoteActorDoc>(uri);
  if (!doc?.id || !doc.inbox) return existing ?? null;

  const values = {
    uri: doc.id,
    type: doc.type ?? 'Group',
    handle: `${doc.preferredUsername ?? 'unbekannt'}@${domain}`,
    domain,
    name: doc.name ?? doc.preferredUsername ?? '',
    inboxUrl: doc.inbox,
    sharedInboxUrl: doc.endpoints?.sharedInbox ?? null,
    publicKeyPem: doc.publicKey?.publicKeyPem ?? null,
    avatarUrl: actorAvatar(doc),
    bannerUrl: actorBanner(doc),
    description: actorSummary(doc),
    lastFetchedAt: Date.now(),
  };

  if (existing) {
    await db.update(remoteActors).set(values).where(eq(remoteActors.id, existing.id));
    return (await db.select().from(remoteActors).where(eq(remoteActors.id, existing.id)).get())!;
  }
  const id = uuidv7();
  await db.insert(remoteActors).values({ id, createdAt: Date.now(), ...values });
  return (await db.select().from(remoteActors).where(eq(remoteActors.id, id)).get())!;
}

// Public Key eines Actors für die Signatur-Prüfung (keyId → Actor-URI)
export async function resolveActorPublicKey(keyId: string): Promise<string | null> {
  const actorUri = keyId.split('#')[0]!;
  const actor = await upsertRemoteActor(actorUri);
  return actor?.publicKeyPem ?? null;
}

// ── Zustellung ───────────────────────────────────────────────────────

export interface DeliveryJob {
  inboxUrl: string;
  activity: ApObject;
  // Signatur: Kanal-Actor, Person-Actor (Konto, teilt Kanal-Keypair) oder Instanz-Actor
  signAs:
    | { type: 'channel'; channelId: string }
    | { type: 'account'; channelId: string }
    | { type: 'instance' };
}

// Direkte Zustellung (vom Queue-Worker oder im Test synchron aufgerufen)
export async function deliverNow(job: DeliveryJob, log?: FastifyBaseLogger): Promise<void> {
  // Fremder Job aus einer geteilten Queue: `new URL(undefined)` wirft sonst ein
  // nacktes „Invalid URL", das nirgends verrät, wessen Job das war. Kann seit
  // dem eigenen BullMQ-Präfix (lib/redisKeys.ts) nicht mehr vorkommen — bleibt
  // als Diagnose stehen, falls doch jemand denselben Namensraum belegt.
  if (typeof job?.inboxUrl !== 'string' || !URL.canParse(job.inboxUrl)) {
    log?.error({ job }, 'AP-Zustellung: fremder oder defekter Job in der Queue — übersprungen');
    return;
  }
  if (await isDomainBlocked(new URL(job.inboxUrl).host)) {
    // Stiller Abbruch war der teuerste Teil dieser Fehlersuche: eine gesperrte
    // Domain (oder federationEnabled=false) sah im Log exakt wie Erfolg aus.
    log?.info({ inbox: job.inboxUrl }, 'AP-Zustellung übersprungen (Domain gesperrt)');
    return;
  }

  let keyId: string;
  let privateKeyPem: string;
  if (job.signAs.type === 'channel' || job.signAs.type === 'account') {
    const channel = await db
      .select()
      .from(channels)
      .where(eq(channels.id, job.signAs.channelId))
      .get();
    if (!channel) return;
    const keys = await ensureChannelKeys(channel);
    // Person-Actor (Konto) teilt das Kanal-Keypair, publiziert den Key aber
    // unter der eigenen Actor-URI — keyId muss zum activity.actor passen.
    keyId =
      job.signAs.type === 'account'
        ? `${accountActorUri(channel.handle)}#main-key`
        : `${channelActorUri(channel.handle)}#main-key`;
    privateKeyPem = keys.privateKeyPem;
  } else {
    const keys = await ensureInstanceKeys();
    keyId = `${instanceActorUri()}#main-key`;
    privateKeyPem = keys.privateKeyPem;
  }

  const res = await signedFetch(job.inboxUrl, {
    method: 'POST',
    body: job.activity,
    keyId,
    privateKeyPem,
  });
  if (!res.ok && res.status !== 202) {
    log?.warn({ inbox: job.inboxUrl, status: res.status }, 'AP-Zustellung fehlgeschlagen');
    throw new Error(`Zustellung an ${job.inboxUrl} → HTTP ${res.status}`);
  }
}

// Über die Queue zustellen (Fallback: direkt), Fehler nie propagieren
type EnqueueDelivery = (job: DeliveryJob) => Promise<void>;
let enqueueDelivery: EnqueueDelivery | null = null;
export function setDeliveryEnqueuer(fn: EnqueueDelivery | null): void {
  enqueueDelivery = fn;
}

export async function deliver(job: DeliveryJob, log?: FastifyBaseLogger): Promise<void> {
  try {
    if (enqueueDelivery) await enqueueDelivery(job);
    else await deliverNow(job, log);
  } catch (err) {
    // Scheitert schon das EINREIHEN (Valkey weg), ist die Activity ohne diesen
    // Notweg endgültig verloren — der Worker sieht sie nie.
    if (enqueueDelivery) {
      log?.warn({ err, inbox: job.inboxUrl }, 'AP-Queue nicht erreichbar — Direktzustellung');
      await deliverNow(job, log).catch((direct) =>
        log?.warn({ err: direct, inbox: job.inboxUrl }, 'AP-Zustellung nicht möglich'),
      );
      return;
    }
    log?.warn({ err, inbox: job.inboxUrl }, 'AP-Zustellung nicht möglich');
  }
}

// ── Follower lokaler Kanäle ─────────────────────────────────────────

export async function addChannelFollower(
  channel: DbChannel,
  remoteActor: DbRemoteActor,
): Promise<void> {
  await db
    .insert(channelFollowers)
    .values({ channelId: channel.id, remoteActorId: remoteActor.id, createdAt: Date.now() })
    .onConflictDoNothing();
}

export async function removeChannelFollower(
  channelId: string,
  remoteActorUri: string,
): Promise<void> {
  const actor = await db
    .select()
    .from(remoteActors)
    .where(eq(remoteActors.uri, remoteActorUri))
    .get();
  if (!actor) return;
  await db
    .delete(channelFollowers)
    .where(
      and(eq(channelFollowers.channelId, channelId), eq(channelFollowers.remoteActorId, actor.id)),
    );
}

async function followerInboxes(channelId: string): Promise<string[]> {
  const rows = await db
    .select({ inbox: remoteActors.inboxUrl, shared: remoteActors.sharedInboxUrl })
    .from(channelFollowers)
    .innerJoin(remoteActors, eq(channelFollowers.remoteActorId, remoteActors.id))
    .where(eq(channelFollowers.channelId, channelId))
    .all();
  // Shared Inbox bevorzugen und deduplizieren
  return [...new Set(rows.map((r) => r.shared ?? r.inbox))];
}

// ── Video-Föderation (ausgehend) ─────────────────────────────────────

export async function federateVideo(
  video: DbVideo,
  channel: DbChannel,
  type: 'Create' | 'Update',
  log?: FastifyBaseLogger,
): Promise<void> {
  const settings = await getSettings();
  if (!settings.federationEnabled) return;
  // Nur öffentliche, fertige Videos werden föderiert
  if (video.visibility !== 'public' || video.status !== 'ready') return;
  if (video.publishedAt !== null && video.publishedAt > Date.now()) return;
  // Gesperrte Kanäle föderieren nicht
  if (channel.bannedAt !== null) return;
  // Nur öffentlich sichtbare Kanäle föderieren (private/registered/circle nicht)
  if (channel.audience !== 'public') return;

  const actorUri = channelActorUri(channel.handle);
  const personUri = accountActorUri(channel.handle);
  const inboxes = await followerInboxes(channel.id);
  if (inboxes.length === 0) return;

  // Erstveröffentlichung: wie PeerTube ZWEI Aktivitäten — das Konto (Person)
  // legt das Video mit `Create` an, der Kanal (Group) kündigt es mit `Announce`
  // an. Der Announce allein reicht PeerTube; Mastodon dagegen braucht den
  // Create, sobald jemand dem Person-Actor folgt (unter föderierten Kommentaren
  // steht genau der als Autor), und Software ohne Announce-Verarbeitung sieht
  // das Video sonst überhaupt nicht.
  // Bearbeitung → Update mit eingebettetem Video-Objekt, damit Remote-Instanzen
  // die Metadaten aktualisieren (ein Announce triggert keinen Refresh).
  const activities: Array<{ activity: ApObject; signAs: 'channel' | 'account' }> = [];
  if (type === 'Create') {
    activities.push({
      activity: {
        '@context': AP_CONTEXT,
        id: `${videoObjectUri(video.id)}/activity`,
        type: 'Create',
        actor: personUri,
        to: [PUBLIC_AUDIENCE],
        cc: [`${actorUri}/followers`, `${personUri}/followers`],
        object: buildVideoObject(video, channel),
      },
      signAs: 'account',
    });
    activities.push({
      activity: {
        '@context': 'https://www.w3.org/ns/activitystreams',
        ...buildVideoAnnounce(video, channel),
      },
      signAs: 'channel',
    });
  } else {
    activities.push({
      activity: {
        '@context': AP_CONTEXT,
        id: `${actorUri}/videos/${video.id}/update/${Date.now()}`,
        type: 'Update',
        actor: actorUri,
        to: [PUBLIC_AUDIENCE],
        cc: [`${actorUri}/followers`],
        object: buildVideoObject(video, channel),
      },
      signAs: 'channel',
    });
  }

  for (const { activity, signAs } of activities) {
    for (const inbox of inboxes) {
      await deliver(
        { inboxUrl: inbox, activity, signAs: { type: signAs, channelId: channel.id } },
        log,
      );
    }
  }
}

export async function federateVideoDelete(
  videoId: string,
  channel: DbChannel,
  log?: FastifyBaseLogger,
): Promise<void> {
  const settings = await getSettings();
  if (!settings.federationEnabled) return;
  const actorUri = channelActorUri(channel.handle);
  const activity: ApObject = {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${actorUri}/videos/${videoId}/delete/${Date.now()}`,
    type: 'Delete',
    actor: actorUri,
    to: [PUBLIC_AUDIENCE],
    object: `${actorUri.replace(/\/ap\/channels\/.*$/, '')}/ap/videos/${videoId}`,
  };
  for (const inbox of await followerInboxes(channel.id)) {
    await deliver(
      { inboxUrl: inbox, activity, signAs: { type: 'channel', channelId: channel.id } },
      log,
    );
  }
}

// Kanal-Metadaten (Name, Beschreibung, Avatar, Banner) an alle Follower pushen —
// damit Remote-Instanzen wie PeerTube nicht auf ihren periodischen Actor-Refresh
// warten müssen. Update trägt den VOLLEN, aktualisierten Group-Actor als Objekt.
export async function federateChannelUpdate(
  channel: DbChannel,
  log?: FastifyBaseLogger,
): Promise<number> {
  const settings = await getSettings();
  if (!settings.federationEnabled) return 0;
  if (channel.bannedAt !== null) return 0;
  if (channel.audience !== 'public') return 0;
  const inboxes = await followerInboxes(channel.id);
  if (inboxes.length === 0) return 0;
  const keys = await ensureChannelKeys(channel);
  const actorUri = channelActorUri(channel.handle);
  const activity: ApObject = {
    '@context': AP_CONTEXT,
    id: `${actorUri}/updates/${Date.now()}`,
    type: 'Update',
    actor: actorUri,
    to: [PUBLIC_AUDIENCE],
    cc: [`${actorUri}/followers`],
    object: buildChannelActor(channel, keys.publicKeyPem),
  };
  for (const inbox of inboxes) {
    await deliver(
      { inboxUrl: inbox, activity, signAs: { type: 'channel', channelId: channel.id } },
      log,
    );
  }
  return inboxes.length;
}

// Neuen Follower mit dem bestehenden Katalog versorgen (Announce je Video).
// PeerTube crawlt die Kanal-Outbox nur bei ERST-Anlage des Actors — ein Server,
// der den Actor schon kennt (z. B. nach einem früheren, fehlgeschlagenen Abo),
// bekommt den Backkatalog sonst nie. Gedeckelt auf die neuesten 50; alles
// Weitere holt PeerTubes eigener Outbox-Crawl bzw. künftige Live-Announces.
async function backfillNewFollower(
  channel: DbChannel,
  remote: DbRemoteActor,
  log: FastifyBaseLogger,
): Promise<void> {
  if (channel.audience !== 'public') return;
  const now = Date.now();
  const vids = await db
    .select()
    .from(videos)
    .where(
      and(
        eq(videos.channelId, channel.id),
        eq(videos.visibility, 'public'),
        eq(videos.status, 'ready'),
        or(isNull(videos.publishedAt), lte(videos.publishedAt, now)),
      ),
    )
    .orderBy(desc(videos.publishedAt))
    .limit(50)
    .all();
  for (const v of vids) {
    await deliver(
      {
        inboxUrl: remote.inboxUrl,
        activity: {
          '@context': 'https://www.w3.org/ns/activitystreams',
          ...buildVideoAnnounce(v, channel),
        },
        signAs: { type: 'channel', channelId: channel.id },
      },
      log,
    ).catch((err) => log.warn({ err, video: v.id }, 'Backfill-Announce fehlgeschlagen'));
  }
  if (vids.length > 0) {
    log.info(
      { channel: channel.handle, follower: remote.handle, count: vids.length },
      'Neuen Follower mit Backkatalog versorgt',
    );
  }
}

// ── Remote-Videos (eingehend) ────────────────────────────────────────

interface RemoteVideoDoc {
  id?: string;
  type?: string;
  name?: string;
  content?: string | null;
  duration?: string;
  published?: string;
  attributedTo?: Array<{ type?: string; id?: string }> | { id?: string };
  icon?: Array<{ url?: string }> | { url?: string };
  url?: Array<{ type?: string; mediaType?: string; href?: string }>;
  // PeerTube: NSFW-Flag + Zuschauerzahl direkt + Engagement als Collections
  sensitive?: boolean;
  views?: number;
  likes?: string | { totalItems?: number };
  dislikes?: string | { totalItems?: number };
  comments?: string | { totalItems?: number };
  // MeshTube-Erweiterungen (mt:-Namespace): Video-Art laut Uploader und die
  // Engagement-Zahlen direkt im Objekt — spart drei Collection-Fetches.
  isShort?: boolean;
  likesCount?: number;
  dislikesCount?: number;
  commentsCount?: number;
  // PeerTube-Kapitel: URL (oder Inline-Objekt) einer Collection mit
  // hasPart: [{ name, startOffset, endOffset }] (Sekunden, schema.org)
  hasParts?: string | { hasPart?: ChapterPart[] };
}

interface ChapterPart {
  name?: string;
  startOffset?: number;
}

// Kapitel der Origin lesen → JSON-Text fürs chapters-Feld (null = keine).
async function fetchChapters(
  field: string | { hasPart?: ChapterPart[] },
  docHost: string,
): Promise<string | null> {
  let parts: ChapterPart[] | undefined;
  if (typeof field === 'string') {
    try {
      if (new URL(field).host !== docHost) return null;
    } catch {
      return null;
    }
    parts = (await fetchApObject<{ hasPart?: ChapterPart[] }>(field))?.hasPart;
  } else {
    parts = field.hasPart;
  }
  if (!Array.isArray(parts)) return null;
  const chapters = parts
    .filter((p) => typeof p.startOffset === 'number' && p.startOffset >= 0 && p.name)
    .map((p) => ({ start: Math.floor(p.startOffset!), title: String(p.name).slice(0, 100) }))
    .sort((a, b) => a.start - b.start);
  return chapters.length > 0 ? JSON.stringify(chapters) : null;
}

// totalItems einer AP-Collection lesen — inline oder per Fetch (nur same-host
// zur doc.id, sonst könnten manipulierte Objekte interne Hosts anfragen lassen).
async function collectionTotal(
  field: string | { totalItems?: number } | undefined,
  docHost: string,
): Promise<number> {
  if (field === undefined) return 0;
  if (typeof field === 'object') return Math.max(0, Math.floor(field.totalItems ?? 0));
  try {
    if (new URL(field).host !== docHost) return 0;
  } catch {
    return 0;
  }
  const col = await fetchApObject<{ totalItems?: number }>(field);
  return Math.max(0, Math.floor(col?.totalItems ?? 0));
}

function parseDuration(value: string | undefined): number | null {
  const match = value?.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

// Rückgabe: true, wenn ein NEUES Video eingefügt wurde (nicht bei Update) —
// so kann der „Aktualisieren"-Button echte Neuzugänge zählen.
export async function upsertRemoteVideo(
  doc: RemoteVideoDoc,
  fromActor: DbRemoteActor,
): Promise<boolean> {
  if (!doc.id || doc.type !== 'Video' || !doc.name) return false;

  const urls = doc.url ?? [];
  // BEWUSST NICHT auf den Host des Actors eingeschränkt: PeerTube-Instanzen
  // liefern HLS und Thumbnails häufig von einer eigenen Objekt-Storage-/CDN-
  // Domain aus. Eine Same-Host-Regel würde die Wiedergabe genau dort brechen.
  // Der Server ruft diese URLs nie selbst ab (kein SSRF-Weg), und der Client
  // schickt niemals Anmeldedaten dorthin — hlsAuthConfig() in
  // apps/web/src/lib/api.ts vergleicht dafür den ORIGIN, nicht ein Präfix.
  const hls = urls.find((u) => u.mediaType === 'application/x-mpegURL')?.href ?? null;
  const watch = urls.find((u) => u.mediaType === 'text/html')?.href ?? doc.id;
  const icons = Array.isArray(doc.icon) ? doc.icon : doc.icon ? [doc.icon] : [];
  const durationSeconds = parseDuration(doc.duration);
  // Story-Erkennung wie lokal: Dauer-Regel (PeerTube kennt kein Short-Konzept)
  const { shortMaxSeconds } = await getSettings();

  // Zähler der Origin (best effort; Collection-Fetches nur same-host)
  let docHost: string;
  try {
    docHost = new URL(doc.id).host;
  } catch {
    return false;
  }
  // Zahl im Objekt (MeshTube) schlägt den Collection-Fetch (PeerTube).
  const inlineCount = (n: number | undefined): number | null =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
  const [likesCount, dislikesCount, commentsCount, chapters] = await Promise.all([
    inlineCount(doc.likesCount) ?? collectionTotal(doc.likes, docHost).catch(() => 0),
    inlineCount(doc.dislikesCount) ?? collectionTotal(doc.dislikes, docHost).catch(() => 0),
    inlineCount(doc.commentsCount) ?? collectionTotal(doc.comments, docHost).catch(() => 0),
    doc.hasParts !== undefined
      ? fetchChapters(doc.hasParts, docHost).catch(() => null)
      : Promise.resolve(null),
  ]);

  const values = {
    remoteActorId: fromActor.id,
    uri: doc.id,
    title: doc.name.slice(0, 200),
    description: (doc.content ?? '').slice(0, 5000),
    durationSeconds,
    // Video-Art: Sagt die Origin sie uns (mt:isShort), gilt IHRE Festlegung —
    // ein bewusst als „Video" markierter 40-Sekünder bleibt sonst hier ein
    // Short. Nur ohne das Feld (PeerTube & Co.) raten wir nach Dauer.
    isShort:
      typeof doc.isShort === 'boolean'
        ? doc.isShort
        : durationSeconds !== null && durationSeconds <= shortMaxSeconds,
    thumbnailUrl: icons[0]?.url ?? null,
    hlsUrl: hls,
    watchUrl: watch,
    publishedAt: doc.published ? Date.parse(doc.published) || null : null,
  };
  // Zähler nur übernehmen, wenn die Origin sie im Objekt mitliefert — sonst
  // würden Activities ohne diese Felder lokal gepflegte Stände nullen.
  const counts = {
    ...(doc.sensitive !== undefined ? { sensitive: doc.sensitive === true } : {}),
    ...(doc.views !== undefined ? { views: Math.max(0, Math.floor(doc.views)) } : {}),
    ...(doc.likes !== undefined || doc.likesCount !== undefined ? { likesCount } : {}),
    ...(doc.dislikes !== undefined || doc.dislikesCount !== undefined ? { dislikesCount } : {}),
    ...(doc.comments !== undefined || doc.commentsCount !== undefined ? { commentsCount } : {}),
    ...(doc.hasParts !== undefined ? { chapters } : {}),
  };

  const existing = await db.select().from(remoteVideos).where(eq(remoteVideos.uri, doc.id)).get();
  if (existing) {
    await db
      .update(remoteVideos)
      .set({ ...values, ...counts })
      .where(eq(remoteVideos.id, existing.id));
    return false;
  }
  await db
    .insert(remoteVideos)
    .values({ id: uuidv7(), createdAt: Date.now(), ...values, ...counts });
  return true;
}

// Ein einzelnes Remote-Video frisch von der Origin holen (Zähler, Titel, …).
// Nötig, weil Likes/Kommentare drüben entstehen, ohne dass uns jemand etwas
// schickt — der 30-Minuten-Scheduler allein wäre für eine offene Video-Seite
// zu träge. Gedrosselt über REMOTE_VIDEO_REFRESH_MS.
const REMOTE_VIDEO_REFRESH_MS = 60_000;
const remoteVideoRefreshAt = new Map<string, number>();

export async function refreshRemoteVideo(
  video: DbRemoteVideo,
  actor: DbRemoteActor,
  opts: { force?: boolean; timeoutMs?: number } = {},
): Promise<void> {
  const now = Date.now();
  if (!opts.force && now - (remoteVideoRefreshAt.get(video.id) ?? 0) < REMOTE_VIDEO_REFRESH_MS) {
    return;
  }
  remoteVideoRefreshAt.set(video.id, now);
  if (await isDomainBlocked(actor.domain)) return;
  // Harter Deckel: eine lahme Gegenstelle darf die Antwortzeit nicht bestimmen.
  const doc = await Promise.race([
    fetchApObject<RemoteVideoDoc>(video.uri),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), opts.timeoutMs ?? 4000)),
  ]);
  if (doc?.type === 'Video' && doc.name) await upsertRemoteVideo(doc, actor);
}

// ── Outbox-Backfill (Pull) ───────────────────────────────────────────
// Föderation per Push (Announce) erreicht uns nur bei öffentlich
// erreichbaren Instanzen (der Remote-Server muss unseren Actor abrufen und
// den Follow akzeptieren können) und liefert danach nur NEUE Videos. Damit
// der Abo-Feed auch die BESTEHENDEN Videos eines gefolgten Kanals zeigt,
// ziehen wir sie aktiv aus der Outbox des Remote-Actors (funktioniert auch
// für Instanzen ohne öffentliche Erreichbarkeit, z. B. lokale Dev-Server).

interface ApCollection {
  first?: string | ApCollectionPage;
  orderedItems?: unknown[];
  items?: unknown[];
  next?: string;
}
interface ApCollectionPage {
  orderedItems?: unknown[];
  items?: unknown[];
  next?: string;
}
interface ApOutboxItem {
  type?: string;
  object?: string | { id?: string; type?: string };
}

export async function backfillRemoteActorVideos(
  actor: DbRemoteActor,
  opts: { maxVideos?: number; maxPages?: number; log?: FastifyBaseLogger } = {},
): Promise<number> {
  if (await isDomainBlocked(actor.domain)) return 0;
  const maxVideos = opts.maxVideos ?? 30;
  const maxPages = opts.maxPages ?? 5;

  // SSRF-Schutz: Outbox-, Pagination- und Video-URLs MÜSSEN denselben Host wie
  // der Actor haben (Kanal + Outbox + Videos liegen bei PeerTube/MeshTube immer
  // auf derselben Instanz). So kann ein bösartiger Actor uns über sein
  // Actor-/Outbox-Dokument nicht auf interne oder fremde URLs zeigen lassen.
  const sameHost = (u: string | undefined): u is string => {
    if (!u) return false;
    try {
      return new URL(u).host === actor.domain;
    } catch {
      return false;
    }
  };

  // Outbox-URL steht im Actor-Dokument (wird nicht in remote_actors gespeichert)
  const actorDoc = await fetchApObject<{ outbox?: string }>(actor.uri);
  if (!sameHost(actorDoc?.outbox)) return 0;
  const outbox = await fetchApObject<ApCollection>(actorDoc.outbox);
  if (!outbox) return 0;

  // Video-URIs aus Announce/Create-Aktivitäten der Outbox-Seiten sammeln
  const uris: string[] = [];
  const collect = (items: unknown[] | undefined): void => {
    for (const raw of items ?? []) {
      if (uris.length >= maxVideos) return;
      const item = raw as ApOutboxItem;
      if (item.type !== 'Announce' && item.type !== 'Create') continue;
      const obj = item.object;
      const uri = typeof obj === 'string' ? obj : obj?.id;
      if (sameHost(uri)) uris.push(uri);
    }
  };

  // Erste Seite bestimmen (first ist URL-String oder eingebettete Seite)
  let pageUrl: string | undefined;
  if (typeof outbox.first === 'string') {
    pageUrl = outbox.first;
  } else if (outbox.first) {
    collect(outbox.first.orderedItems ?? outbox.first.items);
    pageUrl = outbox.first.next;
  } else {
    collect(outbox.orderedItems ?? outbox.items);
    pageUrl = outbox.next;
  }
  for (let page = 0; sameHost(pageUrl) && uris.length < maxVideos && page < maxPages; page++) {
    const doc = await fetchApObject<ApCollectionPage>(pageUrl);
    if (!doc) break;
    collect(doc.orderedItems ?? doc.items);
    pageUrl = doc.next;
  }

  // Video-Objekte laden und speichern (dedupliziert, begrenzte Parallelität).
  // Gezählt werden nur NEU eingefügte Videos (nicht erneut gesyncte).
  const unique = [...new Set(uris)].slice(0, maxVideos);
  let saved = 0;
  const batchSize = 4;
  for (let i = 0; i < unique.length; i += batchSize) {
    const docs = await Promise.all(
      unique.slice(i, i + batchSize).map((u) => fetchApObject<RemoteVideoDoc>(u)),
    );
    for (const doc of docs) {
      if (doc?.type === 'Video' && doc.name && (await upsertRemoteVideo(doc, actor))) {
        saved++;
      }
    }
  }
  if (saved > 0) {
    opts.log?.info(
      { actor: actor.handle, saved },
      'Neue Remote-Videos per Outbox-Backfill geladen',
    );
  }
  return saved;
}

// Höchstzahl Remote-Actors, die ein einzelner Refresh-Aufruf abarbeitet —
// begrenzt die Dauer/Fan-out einer manuellen Aktualisierung.
const MAX_REFRESH_ACTORS = 30;
// Verhindert paralleles Auffrischen desselben Nutzers (Amplification-Schutz)
const refreshingUsers = new Set<string>();
// Verhindert Überlappen von Startup- und Scheduler-Refresh
let allRefreshRunning = false;

// Alle Remote-Abos EINES Nutzers auffrischen (manueller „Aktualisieren"-Button).
// Rückgabe: Anzahl NEUER Videos, oder -1 wenn für diesen Nutzer bereits ein
// Refresh läuft (Route → 429).
export async function refreshUserRemoteVideos(
  userId: string,
  log?: FastifyBaseLogger,
): Promise<number> {
  if (refreshingUsers.has(userId)) return -1;
  refreshingUsers.add(userId);
  try {
    const rows = await db
      .select({ actor: remoteActors })
      .from(follows)
      .innerJoin(remoteActors, eq(follows.remoteActorId, remoteActors.id))
      .where(eq(follows.userId, userId))
      .all();
    const seen = new Set<string>();
    let total = 0;
    for (const { actor } of rows) {
      if (seen.has(actor.id)) continue;
      seen.add(actor.id);
      if (seen.size > MAX_REFRESH_ACTORS) break;
      total += await backfillRemoteActorVideos(actor, { maxVideos: 20, maxPages: 2, log }).catch(
        () => 0,
      );
    }
    return total;
  } finally {
    refreshingUsers.delete(userId);
  }
}

// Periodischer Refresh (Scheduler + beim Serverstart): neue Videos aller
// gefolgten Remote-Kanäle ziehen — ersetzt Push für nicht erreichbare Instanzen.
// Re-Entrancy-Guard: der Boot-Aufruf und der 30-Minuten-Job dürfen sich nicht
// überlappen (sonst doppelter Fan-out auf großen Instanzen).
export async function refreshAllRemoteVideos(log?: FastifyBaseLogger): Promise<void> {
  if (allRefreshRunning) {
    log?.debug('Remote-Video-Refresh läuft bereits — übersprungen');
    return;
  }
  allRefreshRunning = true;
  try {
    const rows = await db
      .select({ actor: remoteActors })
      .from(follows)
      .innerJoin(remoteActors, eq(follows.remoteActorId, remoteActors.id))
      .all();
    const seen = new Set<string>();
    for (const { actor } of rows) {
      if (seen.has(actor.id)) continue;
      seen.add(actor.id);
      await backfillRemoteActorVideos(actor, { maxVideos: 30, log }).catch((err) =>
        log?.warn({ err, actor: actor.handle }, 'Remote-Video-Refresh fehlgeschlagen'),
      );
    }
  } finally {
    allRefreshRunning = false;
  }
}

// ── Inbox-Verarbeitung ───────────────────────────────────────────────

// Aktivitäten, die einem Konto zugerechnet werden (Like, Kommentar), muss der
// Actor SELBST signiert haben — sonst könnte eine Instanz mit gültigem Key im
// Namen beliebiger fremder Konten handeln. `undefined` steht für interne
// Aufrufe ohne HTTP-Schicht; über die Inbox ist der Signer immer gesetzt.
function isSelfSigned(actorUri: string, signerActor?: string): boolean {
  return signerActor === undefined || signerActor === actorUri;
}

// Ziel eines eingehenden Follows: der Kanal-Actor (Group) ODER der Person-Actor
// des Kontos. Mastodon-Nutzer landen oft beim Person-Actor — er steht unter
// jedem föderierten Kommentar als Autor. Beides abonniert denselben Kanal;
// unterschieden wird nur, wer das Accept schickt.
async function followTarget(
  objectUri: unknown,
): Promise<{ channel: DbChannel; kind: 'channel' | 'account' } | null> {
  if (typeof objectUri !== 'string') return null;
  for (const [prefix, kind] of [
    ['/ap/channels/', 'channel'],
    ['/ap/accounts/', 'account'],
  ] as const) {
    const handle = objectUri.split(prefix)[1];
    if (!handle) continue;
    // Nur der Actor selbst, keine Unterpfade (…/followers, …/outbox)
    if (handle.includes('/')) continue;
    const channel = await findChannelByHandle(handle);
    if (channel) return { channel, kind };
  }
  return null;
}

export async function handleInboxActivity(
  activity: ApObject,
  log: FastifyBaseLogger,
  // Der per HTTP-Signatur authentifizierte Absender-Actor (keyId ohne #-Fragment).
  // Sicherheitsrelevant: nur damit darf ein Actor sich selbst force-refreshen.
  signerActor?: string,
): Promise<void> {
  const type = activity.type as string;
  const actorUri =
    typeof activity.actor === 'string'
      ? activity.actor
      : ((activity.actor as ApObject | undefined)?.id as string | undefined);
  if (!actorUri) return;

  switch (type) {
    case 'Follow': {
      const target = await followTarget(activity.object);
      if (!target) return;
      const { channel, kind } = target;
      const remote = await upsertRemoteActor(actorUri);
      if (!remote) return;
      await addChannelFollower(channel, remote);
      // Accept MUSS vom gefolgten Actor kommen (und mit dessen keyId signiert
      // sein) — Mastodon verwirft ein Accept, dessen Actor nicht das Follow-Ziel
      // ist, und der Nutzer bliebe ewig im Status „Anfrage gesendet".
      const targetActorUri =
        kind === 'account' ? accountActorUri(channel.handle) : channelActorUri(channel.handle);
      const accept: ApObject = {
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: `${targetActorUri}/accepts/${Date.now()}`,
        type: 'Accept',
        actor: targetActorUri,
        object: activity,
      };
      await deliver(
        {
          inboxUrl: remote.inboxUrl,
          activity: accept,
          signAs: { type: kind, channelId: channel.id },
        },
        log,
      );
      log.info(
        { follower: remote.handle, channel: channel.handle, actor: kind },
        'Neuer Remote-Follower',
      );
      // Backkatalog nachliefern (nicht awaiten → Accept nicht verzögern). So
      // bekommt auch ein (erneut) folgender Server ohne Outbox-Crawl die Videos.
      void backfillNewFollower(channel, remote, log);
      break;
    }

    case 'Undo': {
      const object = activity.object as ApObject | undefined;
      if (object?.type === 'Follow') {
        const target = await followTarget(object.object);
        if (target) await removeChannelFollower(target.channel.id, actorUri);
        break;
      }
      // Zurückgenommener Like/Dislike auf ein lokales Video
      if (object?.type === 'Like' || object?.type === 'Dislike') {
        if (!isSelfSigned(actorUri, signerActor)) return;
        const { applyRemoteVideoReaction } = await import('./federatedEngagement.js');
        await applyRemoteVideoReaction(
          actorUri,
          object.object,
          object.type === 'Like' ? 'like' : 'dislike',
          { undo: true },
          log,
        );
      }
      break;
    }

    // Engagement fremder Instanzen auf UNSEREN Videos. Anders als bei Videos
    // gibt es hier keine Follow-Bedingung — es kommentiert/liket, wer das
    // Video sieht. Bindung an die geprüfte Signatur ist deshalb Pflicht.
    case 'Like':
    case 'Dislike': {
      if (!isSelfSigned(actorUri, signerActor)) return;
      const { applyRemoteVideoReaction } = await import('./federatedEngagement.js');
      await applyRemoteVideoReaction(
        actorUri,
        activity.object,
        type === 'Like' ? 'like' : 'dislike',
        {},
        log,
      );
      break;
    }

    case 'View': {
      const { applyRemoteVideoView } = await import('./federatedEngagement.js');
      await applyRemoteVideoView(
        typeof activity.object === 'string'
          ? activity.object
          : (activity.object as ApObject | undefined)?.id,
      );
      break;
    }

    case 'Accept': {
      // Bestätigung eines ausgehenden Follows (Instanz-Actor)
      const object = activity.object as ApObject | undefined;
      if (object?.type === 'Follow') {
        const remote = await db
          .select()
          .from(remoteActors)
          .where(eq(remoteActors.uri, actorUri))
          .get();
        if (remote) {
          await db
            .update(follows)
            .set({ accepted: true })
            .where(eq(follows.remoteActorId, remote.id));
        }
      }
      break;
    }

    case 'Create':
    case 'Update':
    case 'Announce': {
      // Kommentar-Note auf einem LOKALEN Video (Create) bzw. deren Bearbeitung
      // (Update). Kommt von Zuschauern fremder Instanzen — die folgen unserem
      // Kanal nicht zwingend, deshalb vor der Follow-Prüfung. Nur inline: für
      // eine bloße URI würden wir sonst ungeprüft fremde Hosts abrufen.
      const inlineObject =
        typeof activity.object === 'object' && activity.object !== null
          ? (activity.object as ApObject)
          : undefined;
      if (inlineObject?.type === 'Note') {
        if (!isSelfSigned(actorUri, signerActor)) return;
        const { applyRemoteVideoComment } = await import('./federatedEngagement.js');
        await applyRemoteVideoComment(actorUri, inlineObject, log);
        return;
      }

      const remote = await upsertRemoteActor(actorUri);
      if (!remote) return;
      // Nur Inhalte von Actors verarbeiten, denen hier jemand folgt
      const followed = await db
        .select({ id: follows.id })
        .from(follows)
        .where(eq(follows.remoteActorId, remote.id))
        .get();
      if (!followed) return;

      let object = activity.object as ApObject | string | undefined;
      if (typeof object === 'string') {
        object = (await fetchApObject(object)) ?? undefined;
      }
      // Selbst-Update des Actors (Name/Avatar/Banner/Beschreibung) → den Actor
      // frisch nachladen, statt auf den 24-h-Refresh zu warten. NUR wenn der
      // signierende Absender auch der Actor selbst ist — sonst könnte ein Fremder
      // mit gültigem Key uns zu ungedrosselten Fetches beliebiger gefolgter
      // Actors zwingen (24-h-Throttle-Bypass / Reflektor).
      if (
        type === 'Update' &&
        object &&
        (object as ApObject).id === actorUri &&
        signerActor === actorUri
      ) {
        await upsertRemoteActor(actorUri, { force: true });
        break;
      }
      if (object && (object as RemoteVideoDoc).type === 'Video') {
        await upsertRemoteVideo(object as RemoteVideoDoc, remote);
      }
      break;
    }

    case 'Delete': {
      const object = activity.object;
      const uri = typeof object === 'string' ? object : ((object as ApObject)?.id as string);
      if (!uri) break;
      // Erst als Kommentar unter einem lokalen Video versuchen (nur der Autor
      // darf löschen), sonst als gelöschtes Remote-Video behandeln.
      const { applyRemoteCommentDelete } = await import('./federatedEngagement.js');
      if (await applyRemoteCommentDelete(actorUri, uri)) break;
      await db.delete(remoteVideos).where(eq(remoteVideos.uri, uri));
      break;
    }

    default:
      log.debug({ type }, 'Unbehandelte AP-Aktivität');
  }
}

// ── Remote-Kanälen folgen (ausgehend, via Instanz-Actor) ─────────────

// "name@domain" über WebFinger zur Actor-URI auflösen
export async function resolveRemoteHandle(handle: string): Promise<string | null> {
  const cleaned = handle.replace(/^@/, '');
  const [name, domain] = cleaned.split('@');
  if (!name || !domain) return null;
  if (await isDomainBlocked(domain)) return null;
  try {
    const res = await fetch(
      `https://${domain}/.well-known/webfinger?resource=acct:${encodeURIComponent(`${name}@${domain}`)}`,
      {
        headers: { accept: 'application/jrd+json, application/json' },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) return null;
    const jrd = (await res.json()) as {
      links?: Array<{ rel?: string; type?: string; href?: string }>;
    };
    return (
      jrd.links?.find((l) => l.rel === 'self' && l.type?.includes('activity+json'))?.href ?? null
    );
  } catch {
    return null;
  }
}

export async function followRemoteActor(
  userId: string,
  actorUri: string,
  log?: FastifyBaseLogger,
): Promise<DbRemoteActor> {
  const remote = await upsertRemoteActor(actorUri);
  if (!remote) throw new ApiError(404, 'REMOTE_NOT_FOUND', 'Remote-Kanal nicht erreichbar.');

  const existing = await db
    .select()
    .from(follows)
    .where(and(eq(follows.userId, userId), eq(follows.remoteActorId, remote.id)))
    .get();
  if (existing) return remote;

  // Erster lokaler Follower dieses Remote-Actors → Follow der Instanz senden
  const anyFollow = await db
    .select({ id: follows.id })
    .from(follows)
    .where(eq(follows.remoteActorId, remote.id))
    .get();

  await db.insert(follows).values({
    id: uuidv7(),
    userId,
    remoteActorId: remote.id,
    accepted: false,
    createdAt: Date.now(),
  });

  if (!anyFollow) {
    const followActivity: ApObject = {
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${instanceActorUri()}/follows/${remote.id}`,
      type: 'Follow',
      actor: instanceActorUri(),
      object: remote.uri,
    };
    await deliver(
      { inboxUrl: remote.inboxUrl, activity: followActivity, signAs: { type: 'instance' } },
      log,
    );
  }

  // Bestehende Videos aus der Outbox ziehen, damit der Abo-Feed Inhalte zeigt —
  // Push (Announce) käme nur bei öffentlich erreichbaren Instanzen und nur für
  // künftige Videos. Fire-and-forget: der Follow ist bereits persistiert, ein
  // langsamer/hostiler Remote darf die Abonnieren-Antwort nicht blockieren.
  void backfillRemoteActorVideos(remote, { maxVideos: 12, maxPages: 1, log }).catch((err) =>
    log?.warn({ err }, 'Outbox-Backfill nach Follow fehlgeschlagen'),
  );
  return remote;
}

export async function unfollowRemoteActor(
  userId: string,
  remoteActorId: string,
  log?: FastifyBaseLogger,
): Promise<void> {
  await db
    .delete(follows)
    .where(and(eq(follows.userId, userId), eq(follows.remoteActorId, remoteActorId)));

  const stillFollowed = await db
    .select({ id: follows.id })
    .from(follows)
    .where(eq(follows.remoteActorId, remoteActorId))
    .get();
  if (stillFollowed) return;

  const remote = await db
    .select()
    .from(remoteActors)
    .where(eq(remoteActors.id, remoteActorId))
    .get();
  if (!remote) return;
  const undo: ApObject = {
    '@context': 'https://www.w3.org/ns/activitystreams',
    id: `${instanceActorUri()}/follows/${remote.id}/undo`,
    type: 'Undo',
    actor: instanceActorUri(),
    object: {
      id: `${instanceActorUri()}/follows/${remote.id}`,
      type: 'Follow',
      actor: instanceActorUri(),
      object: remote.uri,
    },
  };
  await deliver({ inboxUrl: remote.inboxUrl, activity: undo, signAs: { type: 'instance' } }, log);
  // Videos des Actors aufräumen, wenn niemand mehr folgt
  await db.delete(remoteVideos).where(eq(remoteVideos.remoteActorId, remoteActorId));
}

// Alte Remote-Videos gelegentlich aufräumen (Watchdog)
export async function listChannelFollowerCount(channelId: string): Promise<number> {
  const rows = await db
    .select({ id: channelFollowers.remoteActorId })
    .from(channelFollowers)
    .where(eq(channelFollowers.channelId, channelId))
    .all();
  const local = await db
    .select({ id: follows.id })
    .from(follows)
    .where(eq(follows.channelId, channelId))
    .all();
  return rows.length + local.length;
}

// Föderierte Shorts als PublicVideo-kompatible Items (remote:true) für den
// Shorts-Swipe-Feed (Admin-Setting remoteShortsInFeed). hlsUrl/thumbnailUrl
// sind absolute Origin-URLs; Aktionen behandelt der Client remote-spezifisch.
export async function latestRemoteShortsAsPublic(
  limit = 12,
  opts: { hideSensitive?: boolean; blockedActorIds?: string[] } = {},
): Promise<import('@meshtube/shared').PublicVideo[]> {
  const conditions = [eq(remoteVideos.isShort, true)];
  if (opts.hideSensitive) conditions.push(eq(remoteVideos.sensitive, false));
  conditions.push(...blockedRemoteActorExclusion(opts.blockedActorIds ?? []));
  const rows = await db
    .select({ video: remoteVideos, actor: remoteActors })
    .from(remoteVideos)
    .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
    .where(and(...conditions))
    .orderBy(desc(remoteVideos.publishedAt))
    .limit(limit)
    .all();
  return rows
    .filter(({ video }) => video.hlsUrl !== null)
    .map(({ video, actor }) => ({
      id: video.id,
      title: video.title,
      description: video.description,
      visibility: 'public' as const,
      status: 'ready' as const,
      isShort: true,
      shortPreference: 'auto' as const,
      sensitiveType: video.sensitive ? ('other' as const) : null,
      durationSeconds: video.durationSeconds,
      thumbnailUrl: video.thumbnailUrl,
      previewUrl: null,
      ...remoteHlsFields(video.hlsUrl),
      views: video.views,
      likes: video.likesCount,
      dislikes: video.dislikesCount,
      commentsCount: video.commentsCount,
      createdAt: video.createdAt,
      publishedAt: video.publishedAt,
      tags: [],
      category: null,
      downloadEnabled: false,
      downloadable: false,
      hasChatReplay: false,
      remote: true,
      channel: {
        id: actor.id,
        handle: actor.handle,
        name: actor.name || actor.handle,
        avatarUrl: actor.avatarUrl,
        live: false,
        // Föderierte Inhalte sind per Definition öffentlich (sie kamen über AP)
        audience: 'public' as const,
      },
      collaborators: [],
    }));
}

export async function latestRemoteVideos(
  limit = 50,
  opts: { hideSensitive?: boolean; blockedActorIds?: string[] } = {},
): Promise<Array<{ video: DbRemoteVideo; actor: DbRemoteActor }>> {
  const conditions = [];
  // AP kennt keine Kategorien — sensible Remote-Videos zählen als „Sonstiges"
  if (opts.hideSensitive) conditions.push(eq(remoteVideos.sensitive, false));
  conditions.push(...blockedRemoteActorExclusion(opts.blockedActorIds ?? []));
  const rows = await db
    .select({ video: remoteVideos, actor: remoteActors })
    .from(remoteVideos)
    .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(remoteVideos.publishedAt))
    .limit(limit)
    .all();
  return rows;
}

// Suche über föderierte Videos (aus abonnierten Remote-Kanälen). remote_videos
// liegen NICHT im FTS5-Index — daher LIKE auf Titel + Beschreibung. type filtert
// wie lokal auf lange Videos bzw. Stories; hideSensitive blendet AP-sensitive aus.
export async function searchRemoteVideos(
  query: string,
  opts: { type?: 'video' | 'short'; limit?: number; hideSensitive?: boolean } = {},
): Promise<Array<{ video: DbRemoteVideo; actor: DbRemoteActor }>> {
  // Wie die lokale Suche: Jedes Wort muss vorkommen (in Titel oder
  // Beschreibung), die Reihenfolge ist egal. Vorher galt der ganze Text als EINE
  // Phrase — „video musik" fand hier nichts, lokal dagegen alles Passende.
  const words = query
    .split(/\s+/)
    .map((word) => word.replace(/[%_]/g, ''))
    .filter(Boolean)
    .slice(0, 8);
  if (words.length === 0) return [];
  const conds = words.map((word) =>
    or(like(remoteVideos.title, `%${word}%`), like(remoteVideos.description, `%${word}%`))!,
  );
  if (opts.type === 'video') conds.push(eq(remoteVideos.isShort, false));
  if (opts.type === 'short') conds.push(eq(remoteVideos.isShort, true));
  if (opts.hideSensitive) conds.push(eq(remoteVideos.sensitive, false));
  return db
    .select({ video: remoteVideos, actor: remoteActors })
    .from(remoteVideos)
    .innerJoin(remoteActors, eq(remoteVideos.remoteActorId, remoteActors.id))
    .where(and(...conds))
    .orderBy(desc(remoteVideos.publishedAt))
    .limit(opts.limit ?? 24)
    .all();
}
