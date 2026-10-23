import { and, desc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import {
  notificationPrefsSchema,
  type NotificationPrefKey,
  type NotificationPrefs,
} from '@meshtube/shared';
import { db } from '../db/index.js';
import {
  channels,
  comments,
  follows,
  notifications,
  remoteActors,
  users,
  videos,
} from '../db/schema.js';
import { mediaUrl, videoMediaUrl } from './media.js';
import { sendPushToUser, videoPushImage } from './push.js';
import { msg, tr, type Msg, type MsgParam } from '../lib/i18n.js';
import type { DbUser } from './users.js';

export type NotificationType =
  | 'new-video'
  | 'comment-reply'
  | 'video-comment'
  | 'comment-mention'
  | 'live'
  | 'vod-ready'
  | 'collab-invite'
  | 'collab-accepted';

export interface PublicNotification {
  id: string;
  type: NotificationType;
  createdAt: number;
  readAt: number | null;
  video: { id: string; title: string; thumbnailUrl: string | null; isShort: boolean } | null;
  actor: { name: string; avatarUrl: string | null } | null;
  /** Kommentartext (gekürzt) bei Kommentar-Benachrichtigungen, sonst null */
  excerpt: string | null;
  /** ID des betroffenen Kommentars — Ziel zum Aufklappen/Hervorheben, sonst null */
  commentId: string | null;
  /** Kanal-Handle bei Live-Benachrichtigungen (Link → /live/@handle), sonst null */
  channelHandle: string | null;
}

const EXCERPT_MAX = 120;

function toExcerpt(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > EXCERPT_MAX ? `${trimmed.slice(0, EXCERPT_MAX - 1)}…` : trimmed;
}

// ── Benachrichtigungs-Einstellungen (pro Nutzer, Gruppen-Toggles) ────
// Gespeichert als JSON in users.notificationPrefs; fehlende Keys/null = an.
// Ein deaktivierter Typ unterdrückt die Benachrichtigung KOMPLETT (In-App + Push).

const PREF_DEFAULTS: NotificationPrefs = {
  'new-video': true,
  live: true,
  comments: true,
  mentions: true,
  'vod-ready': true,
  collab: true,
};

export function prefKeyForType(type: NotificationType): NotificationPrefKey {
  switch (type) {
    case 'new-video':
      return 'new-video';
    case 'live':
      return 'live';
    case 'video-comment':
    case 'comment-reply':
      return 'comments';
    case 'comment-mention':
      return 'mentions';
    case 'vod-ready':
      return 'vod-ready';
    case 'collab-invite':
    case 'collab-accepted':
      return 'collab';
  }
}

function parsePrefs(raw: string | null): NotificationPrefs {
  if (!raw) return PREF_DEFAULTS;
  try {
    return { ...PREF_DEFAULTS, ...notificationPrefsSchema.partial().parse(JSON.parse(raw)) };
  } catch {
    return PREF_DEFAULTS;
  }
}

export async function getNotificationPrefs(user: DbUser): Promise<NotificationPrefs> {
  return parsePrefs(user.notificationPrefs);
}

export async function updateNotificationPrefs(
  user: DbUser,
  patch: Partial<NotificationPrefs>,
): Promise<NotificationPrefs> {
  const next = { ...parsePrefs(user.notificationPrefs), ...patch };
  await db
    .update(users)
    .set({ notificationPrefs: JSON.stringify(next) })
    .where(eq(users.id, user.id));
  return next;
}

/** Empfänger auf jene filtern, die diesen Benachrichtigungstyp erlauben. */
export async function filterUsersByPref(
  userIds: string[],
  type: NotificationType,
  executor: Pick<typeof db, 'select'> = db,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const key = prefKeyForType(type);
  const rows = await executor
    .select({ id: users.id, prefs: users.notificationPrefs })
    .from(users)
    .where(inArray(users.id, userIds))
    .all();
  return new Set(rows.filter((r) => parsePrefs(r.prefs)[key]).map((r) => r.id));
}

/** Einzel-Check: erlaubt dieser Nutzer den Benachrichtigungstyp? */
export async function userAllowsNotification(
  userId: string,
  type: NotificationType,
): Promise<boolean> {
  const allowed = await filterUsersByPref([userId], type);
  return allowed.has(userId);
}

// ── Neues Video → Abonnenten benachrichtigen ─────────────────────────
// Idempotent über videos.followersNotifiedAt: läuft nur, solange die Marke
// null ist, und setzt sie am Ende (alles in einer Transaktion — Trigger aus
// Runner-complete, updateVideo und Watchdog können sich nicht doppeln).
interface FollowerPushTargets {
  userIds: string[];
  kind: 'new-video' | 'new-short';
  title: Msg;
  body: string;
  url: string;
}

/** Name des Auslösers — fehlt er (gelöschtes Konto), „Jemand" in der Sprache des Empfängers */
function actorParam(actorName: string | null | undefined): MsgParam {
  return actorName ?? ((locale) => tr('Jemand', locale));
}

export async function notifyFollowersOfVideo(videoId: string): Promise<void> {
  const now = Date.now();
  const pushTargets = await db.transaction(async (tx): Promise<FollowerPushTargets | null> => {
    const video = await tx.select().from(videos).where(eq(videos.id, videoId)).get();
    if (
      !video ||
      video.status !== 'ready' ||
      video.visibility !== 'public' ||
      video.followersNotifiedAt !== null ||
      (video.publishedAt !== null && video.publishedAt > now)
    ) {
      return null;
    }
    const channel = await tx.select().from(channels).where(eq(channels.id, video.channelId)).get();
    if (!channel) return null;
    // Nicht-öffentlich/registriert (private/circle) → keine Broadcast-Benachrichtigung
    // (Abonnenten könnten nicht berechtigt sein, das Video zu sehen).
    if (channel.audience === 'private' || channel.audience === 'circle') return null;

    const subscribers = await tx
      .select({ userId: follows.userId, notifyLevel: follows.notifyLevel })
      .from(follows)
      .where(eq(follows.channelId, channel.id))
      .all();

    const candidates = subscribers.filter(
      (s) => s.notifyLevel !== 'none' && s.userId !== channel.userId,
    );
    const allowed = await filterUsersByPref(
      candidates.map((s) => s.userId),
      'new-video',
      tx,
    );
    const rows = candidates
      .filter((s) => allowed.has(s.userId))
      .map((s) => ({
        id: uuidv7(),
        userId: s.userId,
        type: 'new-video' as const,
        videoId: video.id,
        actorChannelId: channel.id,
        createdAt: now,
      }));
    let targets: FollowerPushTargets | null = null;
    if (rows.length > 0) {
      await tx.insert(notifications).values(rows);
      targets = {
        userIds: rows.map((r) => r.userId),
        kind: video.isShort ? 'new-short' : 'new-video',
        title: video.isShort
          ? msg('Neues Short von {channel}', { channel: channel.name })
          : msg('Neues Video von {channel}', { channel: channel.name }),
        body: video.title,
        url: video.isShort ? `/shorts/${video.id}` : `/watch/${video.id}`,
      };
    }
    await tx.update(videos).set({ followersNotifiedAt: now }).where(eq(videos.id, video.id));
    return targets;
  });

  // Push nach der Transaktion (fire-and-forget, App-Geräte via UnifiedPush/FCM).
  // Auch das Vorschaubild erst hier: Seine Prüfung liest über `db`, und in
  // der Transaktion wartete jede Anweisung außerhalb von `tx` auf deren Ende.
  if (pushTargets !== null) {
    const { userIds, ...payload } = pushTargets;
    const image = await videoPushImage(videoId).catch(() => undefined);
    void Promise.all(userIds.map((id) => sendPushToUser(id, { ...payload, image }))).catch(
      () => {},
    );
  }
}

// ── Kanal geht live → Abonnenten benachrichtigen ────────────────────
// In-memory-Cooldown pro Kanal, damit ein flackernder Stream (offline→live→…)
// nicht mehrfach benachrichtigt. Wird von setStreamLive(true) getriggert.
const liveNotifyCooldown = new Map<string, number>();
const LIVE_NOTIFY_COOLDOWN_MS = 30 * 60_000;

export async function notifyFollowersOfLive(channelId: string, streamTitle: string): Promise<void> {
  const now = Date.now();
  if (now - (liveNotifyCooldown.get(channelId) ?? 0) < LIVE_NOTIFY_COOLDOWN_MS) return;
  const channel = await db.select().from(channels).where(eq(channels.id, channelId)).get();
  if (!channel || channel.bannedAt !== null) return;
  liveNotifyCooldown.set(channelId, now);

  const subscribers = await db
    .select({ userId: follows.userId, notifyLevel: follows.notifyLevel })
    .from(follows)
    .where(eq(follows.channelId, channelId))
    .all();
  const candidates = subscribers.filter(
    (s) => s.notifyLevel !== 'none' && s.userId !== channel.userId,
  );
  const allowed = await filterUsersByPref(
    candidates.map((s) => s.userId),
    'live',
  );
  const targets = candidates.filter((s) => allowed.has(s.userId));
  if (targets.length === 0) return;

  const rows = targets.map((s) => ({
    id: uuidv7(),
    userId: s.userId,
    type: 'live' as const,
    actorChannelId: channel.id,
    createdAt: now,
  }));
  await db.insert(notifications).values(rows);

  // Ohne Bild: Das Live-Standbild hängt am Zugriffsschutz des Streams, und
  // ein Push-Gateway ist kein Zuschauer
  const payload = {
    kind: 'live' as const,
    title: msg('{channel} ist jetzt live!', { channel: channel.name }),
    body: streamTitle || msg('Schau vorbei'),
    url: `/live/@${channel.handle}`,
  };
  void Promise.all(rows.map((r) => sendPushToUser(r.userId, payload))).catch(() => {});
}

// ── Aufnahme (VOD) fertig → Kanal-Inhaber benachrichtigen ────────────
export async function notifyOwnerVodReady(videoId: string): Promise<void> {
  const video = await db.select().from(videos).where(eq(videos.id, videoId)).get();
  if (!video) return;
  const channel = await db.select().from(channels).where(eq(channels.id, video.channelId)).get();
  if (!channel) return;
  if (!(await userAllowsNotification(channel.userId, 'vod-ready'))) return;
  await db.insert(notifications).values({
    id: uuidv7(),
    userId: channel.userId,
    type: 'vod-ready',
    videoId: video.id,
    actorChannelId: channel.id,
    createdAt: Date.now(),
  });
  await sendPushToUser(channel.userId, {
    kind: 'vod-ready',
    title: msg('Deine Stream-Aufnahme ist bereit'),
    body: video.title,
    url: `/watch/${video.id}`,
    image: await videoPushImage(video.id).catch(() => undefined),
  });
}

// Watchdog-Sweep: fängt geplante Veröffentlichungen (publishedAt in der
// Zukunft beim Transcode-Abschluss) und liegengebliebene Fälle ein.
export async function notifyPendingPublishedVideos(): Promise<void> {
  const now = Date.now();
  const pending = await db
    .select({ id: videos.id })
    .from(videos)
    .where(
      and(
        eq(videos.status, 'ready'),
        eq(videos.visibility, 'public'),
        isNull(videos.followersNotifiedAt),
        or(isNull(videos.publishedAt), lte(videos.publishedAt, now))!,
      ),
    )
    .all();
  for (const video of pending) {
    await notifyFollowersOfVideo(video.id);
  }
}

// ── Kommentar-Benachrichtigungen ─────────────────────────────────────
// Antwort → 'comment-reply' an den Autor des Parent-Kommentars,
// Top-Level → 'video-comment' an den Inhaber des Video-Kanals,
// @handle-Erwähnungen → 'comment-mention' an die Inhaber der genannten
// Kanäle. Nie an den Verursacher selbst; pro Empfänger höchstens EINE
// Benachrichtigung je Kommentar (Reply/Video-Kommentar hat Vorrang).
export async function notifyCommentCreated(commentId: string): Promise<void> {
  const comment = await db.select().from(comments).where(eq(comments.id, commentId)).get();
  if (!comment) return;

  // Video vorab laden — für die Ziel-URL (Short → Swipe-Feed, sonst Watch) und
  // für den Kanal-Inhaber bei Top-Level-Kommentaren.
  const video = await db.select().from(videos).where(eq(videos.id, comment.videoId)).get();

  let recipientId: string | null;
  let type: NotificationType;
  if (comment.parentId) {
    type = 'comment-reply';
    const parent = await db.select().from(comments).where(eq(comments.id, comment.parentId)).get();
    recipientId = parent?.userId ?? null;
  } else {
    type = 'video-comment';
    const channel = video
      ? await db.select().from(channels).where(eq(channels.id, video.channelId)).get()
      : undefined;
    recipientId = channel?.userId ?? null;
  }

  // Autor: lokaler Nutzer oder — bei föderierten Kommentaren — der Remote-Actor
  const actor = comment.userId
    ? await db.select().from(users).where(eq(users.id, comment.userId)).get()
    : undefined;
  const remoteAuthor = comment.remoteActorId
    ? await db.select().from(remoteActors).where(eq(remoteActors.id, comment.remoteActorId)).get()
    : undefined;
  const actorName =
    actor?.displayName ?? remoteAuthor?.name ?? comment.authorName ?? remoteAuthor?.handle ?? null;
  const excerpt = comment.text.length > 120 ? `${comment.text.slice(0, 119)}…` : comment.text;
  // Shorts haben keine Watch-Seite — Kommentar-/Erwähnungs-Push öffnet den Short.
  // ?comment=<id> lässt die Zielseite (auch beim Android-Push-Tap) das Kommentar-
  // Panel aufklappen und den Kommentar hervorheben.
  const url = video?.isShort
    ? `/shorts/${comment.videoId}?comment=${comment.id}`
    : `/watch/${comment.videoId}?comment=${comment.id}#kommentare`;
  // Vorschaubild des Videos, um das es geht — nur geladen, wenn es überhaupt
  // einen Empfänger gibt (einmal je Kommentar, nicht je Empfänger)
  let image: Promise<string | undefined> | undefined;
  const pushImage = () => (image ??= videoPushImage(comment.videoId).catch(() => undefined));

  if (
    recipientId &&
    recipientId !== comment.userId &&
    (await userAllowsNotification(recipientId, type))
  ) {
    const notificationId = uuidv7();
    await db.insert(notifications).values({
      id: notificationId,
      userId: recipientId,
      type,
      videoId: comment.videoId,
      commentId: comment.id,
      actorUserId: comment.userId,
      createdAt: Date.now(),
    });
    await sendPushToUser(recipientId, {
      kind: 'comment',
      image: await pushImage(),
      title:
        type === 'comment-reply'
          ? msg('{actor} hat auf deinen Kommentar geantwortet', { actor: actorParam(actorName) })
          : msg('{actor} hat dein Video kommentiert', { actor: actorParam(actorName) }),
      body: excerpt,
      url,
      // Aktions-Buttons in der Notification (Gelesen / Liken)
      notificationId,
      commentId: comment.id,
    });
  }

  // @handle-Erwähnungen (lokale Kanäle; @handle@domain ist remote → keine)
  const mentioned = new Set<string>();
  for (const match of comment.text.matchAll(/@([a-z0-9._-]+)(@[a-z0-9.-]+)?/gi)) {
    if (!match[2]) mentioned.add(match[1]!.toLowerCase());
  }
  if (mentioned.size === 0) return;
  const notified = new Set<string>([
    ...(comment.userId ? [comment.userId] : []),
    ...(recipientId ? [recipientId] : []),
  ]);
  for (const handle of mentioned) {
    const channel = await db
      .select()
      .from(channels)
      .where(and(eq(channels.handle, handle), isNull(channels.bannedAt)))
      .get();
    if (!channel || notified.has(channel.userId)) continue;
    notified.add(channel.userId);
    if (!(await userAllowsNotification(channel.userId, 'comment-mention'))) continue;
    const mentionNotificationId = uuidv7();
    await db.insert(notifications).values({
      id: mentionNotificationId,
      userId: channel.userId,
      type: 'comment-mention',
      videoId: comment.videoId,
      commentId: comment.id,
      actorUserId: comment.userId,
      createdAt: Date.now(),
    });
    await sendPushToUser(channel.userId, {
      kind: 'mention',
      image: await pushImage(),
      title: msg('{actor} hat dich in einem Kommentar erwähnt', { actor: actorParam(actorName) }),
      body: excerpt,
      url,
      notificationId: mentionNotificationId,
      commentId: comment.id,
    });
  }
}

// ── Abfragen ─────────────────────────────────────────────────────────

export async function listNotifications(
  user: DbUser,
  opts: { cursor?: number; limit?: number } = {},
): Promise<{ items: PublicNotification[]; nextCursor: number | null }> {
  const limit = Math.min(opts.limit ?? 20, 50);
  const conditions = [eq(notifications.userId, user.id)];
  if (opts.cursor) conditions.push(lt(notifications.createdAt, opts.cursor));

  const rows = await db
    .select()
    .from(notifications)
    .where(and(...conditions))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit);

  // Referenzen in einem Rutsch nachladen (Video, Kommentar, Actor-User/-Kanal)
  const pick = <T>(values: (T | null)[]): T[] => [
    ...new Set(values.filter((v): v is T => v !== null)),
  ];
  const videoIds = pick(page.map((n) => n.videoId));
  const commentIds = pick(page.map((n) => n.commentId));
  const userIds = pick(page.map((n) => n.actorUserId));
  const channelIds = pick(page.map((n) => n.actorChannelId));

  const videoRows =
    videoIds.length > 0
      ? await db.select().from(videos).where(inArray(videos.id, videoIds)).all()
      : [];
  const commentRows =
    commentIds.length > 0
      ? await db.select().from(comments).where(inArray(comments.id, commentIds)).all()
      : [];
  const userRows =
    userIds.length > 0 ? await db.select().from(users).where(inArray(users.id, userIds)).all() : [];
  const channelRows =
    channelIds.length > 0
      ? await db.select().from(channels).where(inArray(channels.id, channelIds)).all()
      : [];
  // Autoren föderierter Kommentare (kein users-Eintrag) für Name + Avatar
  const remoteAuthorIds = pick(commentRows.map((c) => c.remoteActorId));
  const remoteActorRows =
    remoteAuthorIds.length > 0
      ? await db.select().from(remoteActors).where(inArray(remoteActors.id, remoteAuthorIds)).all()
      : [];
  const remoteActorMap = new Map(remoteActorRows.map((a) => [a.id, a]));
  const videoMap = new Map(videoRows.map((v) => [v.id, v]));
  const commentMap = new Map(commentRows.map((c) => [c.id, c]));
  const userMap = new Map(userRows.map((u) => [u.id, u]));
  const channelMap = new Map(channelRows.map((c) => [c.id, c]));

  const items: PublicNotification[] = [];
  for (const n of page) {
    // Video inzwischen gelöscht → Benachrichtigung überspringen (führt ins Leere)
    const video = n.videoId ? videoMap.get(n.videoId) : undefined;
    if (n.videoId && !video) continue;

    let actor: PublicNotification['actor'] = null;
    let channelHandle: string | null = null;
    if (
      n.type === 'new-video' ||
      n.type === 'live' ||
      n.type === 'vod-ready' ||
      n.type === 'collab-invite' ||
      n.type === 'collab-accepted'
    ) {
      // Collab: actorChannel = einladender bzw. annehmender Kanal
      const channel = n.actorChannelId ? channelMap.get(n.actorChannelId) : undefined;
      // Live-Benachrichtigung ohne (noch) existierenden Kanal → überspringen
      if (n.type === 'live' && !channel) continue;
      if (channel) {
        actor = { name: channel.name, avatarUrl: mediaUrl(channel.avatarPath) };
        if (n.type === 'live') channelHandle = channel.handle;
      }
    } else {
      const actorUser = n.actorUserId ? userMap.get(n.actorUserId) : undefined;
      if (actorUser) {
        actor = { name: actorUser.displayName, avatarUrl: mediaUrl(actorUser.avatarPath) };
      } else {
        // Föderierter Kommentar-Autor: kein lokales Konto, Name/Avatar kommen
        // vom Remote-Actor (Avatar ist eine absolute URL der fremden Instanz).
        const source = n.commentId ? commentMap.get(n.commentId) : undefined;
        const remote = source?.remoteActorId ? remoteActorMap.get(source.remoteActorId) : undefined;
        if (remote) {
          actor = { name: remote.name || remote.handle, avatarUrl: remote.avatarUrl };
        } else if (source?.authorName) {
          actor = { name: source.authorName, avatarUrl: null };
        }
      }
    }

    const comment = n.commentId ? commentMap.get(n.commentId) : undefined;
    items.push({
      id: n.id,
      type: n.type,
      createdAt: n.createdAt,
      readAt: n.readAt,
      video: video
        ? {
            id: video.id,
            title: video.title,
            thumbnailUrl: await videoMediaUrl(video.thumbnailPath, video.id),
            isShort: video.isShort,
          }
        : null,
      actor,
      excerpt: comment ? toExcerpt(comment.text) : null,
      commentId: comment ? n.commentId : null,
      channelHandle,
    });
  }

  return {
    items,
    nextCursor: rows.length > limit ? (page[page.length - 1]?.createdAt ?? null) : null,
  };
}

export async function unreadCount(user: DbUser): Promise<number> {
  const row = await db
    .select({ c: sql<number>`count(*)` })
    .from(notifications)
    .where(and(eq(notifications.userId, user.id), isNull(notifications.readAt)))
    .get();
  return row?.c ?? 0;
}

export async function markAllRead(user: DbUser): Promise<void> {
  await db
    .update(notifications)
    .set({ readAt: Date.now() })
    .where(and(eq(notifications.userId, user.id), isNull(notifications.readAt)));
}

// Einzelne Benachrichtigung als gelesen markieren (Aktions-Button in der Push-Notification).
export async function markRead(user: DbUser, id: string): Promise<void> {
  await db
    .update(notifications)
    .set({ readAt: Date.now() })
    .where(and(eq(notifications.id, id), eq(notifications.userId, user.id)));
}

// Einzelne Benachrichtigung löschen (nur eigene).
export async function deleteNotification(user: DbUser, id: string): Promise<void> {
  await db
    .delete(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.userId, user.id)));
}

// Alle Benachrichtigungen des Nutzers löschen.
export async function deleteAllNotifications(user: DbUser): Promise<void> {
  await db.delete(notifications).where(eq(notifications.userId, user.id));
}
