import { and, desc, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { sqlClamp } from '../lib/sqlClamp.js';
import {
  follows,
  remoteVideos,
  userInterests,
  users,
  videoReactions,
  videoTags,
  videos,
  watchHistory,
} from '../db/schema.js';

// ── Gewichtetes Interessenprofil (Kanal / Kategorie / Tags) ───────────────
//
// Ziel: erkennen, WAS jemand gern schaut, und daraus die Reihenfolge in „Für
// dich" und im Shorts-Swipe-Feed ableiten. Jedes Ereignis schreibt ein Delta in
// Milli-Punkten auf drei Dimensionen fort: den Kanal, die Kategorie und die Tags
// des Videos. Positive wie negative Signale — ein sofort weggewischter Short ist
// eine Aussage über den Geschmack, genau wie ein Like.
//
// Alles ist Ganzzahl-Arithmetik: SQLite und PostgreSQL (Phase 9) rechnen damit
// identisch. Das Abklingen (Decay) passiert LAZY über `updatedAt` — beim
// Schreiben auf der Altlast und beim Lesen im Ranking, mit derselben Formel.
// Deshalb gibt es keinen Cron-Job, der das Profil pflegen müsste.

const DAY_MS = 86_400_000;
/** Ein Signal verliert linear über diese Zeitspanne seine gesamte Wirkung. */
export const INTEREST_FADE_DAYS = 90;
/** Deckel je Profilzeile — ein einzelnes Thema darf den Feed nicht kapern. */
const WEIGHT_MAX = 6000;
const WEIGHT_MIN = -3000;
/** Deckel für die Summe aller Terme eines Videos (siehe interestScoreSql). */
const SCORE_CAP = 4000;
/**
 * Eigener, niedrigerer Deckel für den KANAL-Term.
 *
 * Tragen die Videos einer Instanz weder Kategorie noch Tags — beim yt-dlp-Import
 * ist genau das der Normalfall —, dann ist der Kanal das einzige Signal, das das
 * Profil überhaupt lernen kann. Ohne eigenen Deckel schöpft ein einziger
 * abonnierter/gelikter Kanal den Gesamtdeckel allein aus und steht damit rund 16
 * Rang-Fenster vor allem anderen: Frische (450) und Beliebtheit (300) kommen
 * dagegen nicht an, und der Feed besteht praktisch nur noch aus diesem Kanal.
 *
 * 2500 lässt einen Lieblingskanal deutlich führen, aber Kategorie + Tags
 * (zusammen bis zum Gesamtdeckel) können ihn überholen — und mehrere gleich
 * gewichtete Kanäle landen im selben Rang-Fenster, wo Rotation und Zufall sie
 * mischen dürfen.
 */
const CHANNEL_SCORE_CAP = 2500;

export type InterestSignal =
  | 'like'
  | 'unlike'
  | 'dislike'
  | 'complete'
  | 'watch'
  | 'weak-watch'
  | 'skip';

/** Deltas je Signal: [Kanal, Kategorie, Tag-Basis] in Milli-Punkten. */
const DELTAS: Record<InterestSignal, [number, number, number]> = {
  like: [1200, 900, 600],
  unlike: [-1200, -900, -600], // Like zurückgenommen → Gegenbuchung
  dislike: [-1500, -1000, -800],
  complete: [800, 600, 400], // zu Ende geschaut / Short in der Schleife
  watch: [300, 240, 160], // View-Ping erreicht
  'weak-watch': [120, 90, 60], // kurz reingeschaut, aber nicht weggewischt
  skip: [-250, -200, -150], // sofort weitergewischt
};

/** Abo/Unfollow wirken nur auf den Kanal — kein Kategorie-/Tag-Signal. */
export const SUBSCRIBE_WEIGHT = 2000;
/** „Nicht mehr zeigen" (hiddenFeed) — deutlich negativ, aber nicht endgültig. */
export const HIDDEN_WEIGHT = -3000;

/**
 * Ein Tag ist umso aussagekräftiger, je spezifischer das Video getaggt ist:
 * ein Video mit EINEM Tag liefert das volle Gewicht, eines mit fünf nur ein
 * Drittel je Tag. Ganzzahlig: base * 2 / (anzahl + 1).
 */
function tagDelta(base: number, tagCount: number): number {
  if (tagCount <= 0) return 0;
  return Math.trunc((base * 2) / (tagCount + 1));
}

/**
 * Abgeklungenes Gewicht einer Profilzeile als SQL-Ausdruck.
 * `alias` ist der Tabellen-Alias, unter dem user_interests eingebunden ist.
 * Nur Grundrechenarten und CASE → identisch in SQLite und PostgreSQL.
 */
function decayedWeight(alias: string, now: number): SQL<number> {
  const w = sql.raw(`${alias}.weight`);
  const u = sql.raw(`${alias}.updated_at`);
  return sql<number>`(${w} * (case
      when ${INTEREST_FADE_DAYS} - ((${now} - ${u}) / ${DAY_MS}) < 0 then 0
      else ${INTEREST_FADE_DAYS} - ((${now} - ${u}) / ${DAY_MS}) end) / ${INTEREST_FADE_DAYS})`;
}

/**
 * Interessen-Score eines Videos für diesen Nutzer, als SQL-Fragment fürs
 * Ranking. Liest das Profil über korrelierte Unterabfragen (Punkt-Lookups auf
 * dem Primärschlüssel) — keine IN-Listen, also kein Parameterlimit.
 */
/**
 * Interessen-Score eines FÖDERIERTEN Videos — nur der Actor-Term.
 *
 * ActivityPub liefert weder Kategorie noch Tags, `remote_videos` hat die Spalten
 * gar nicht; der Actor ist also das einzige Profilsignal. Gedeckelt wird mit
 * demselben CHANNEL_SCORE_CAP wie lokal, damit beide Rangfolgen vergleichbar
 * bleiben — sonst könnte eine Seite die andere systematisch verdrängen.
 */
export function remoteInterestScoreSql(userId: string, now: number): SQL<number> {
  const raw = sql`coalesce((
      select ${decayedWeight('ui', now)} from user_interests ui
       where ui.user_id = ${userId} and ui.kind = 'channel'
         and ui.ref_id = ${remoteVideos.remoteActorId}), 0)`;
  return sqlClamp(raw, CHANNEL_SCORE_CAP);
}

export function interestScoreSql(userId: string, now: number): SQL<number> {
  const single = (kind: 'channel' | 'category', ref: SQL) => sql`coalesce((
      select ${decayedWeight('ui', now)} from user_interests ui
       where ui.user_id = ${userId} and ui.kind = ${kind} and ui.ref_id = ${ref}), 0)`;
  // Tag-Summe bewusst als GESCHACHTELTE Punkt-Lookups statt als Join.
  //
  // Als Join (`from video_tags vt join user_interests ui on … where vt.video_id = …`)
  // dreht SQLite die Reihenfolge um und macht user_interests zur äußeren Schleife:
  // pro Video wird dann JEDER Tag des Nutzerprofils durchlaufen, statt der drei
  // Tags des Videos. Das kostet Videos × Profilgröße statt Videos × Tags/Video —
  // und weil das Profil mit der Nutzungsdauer wächst, wird der Feed über die Zeit
  // immer langsamer. Gemessen bei 5000 Shorts und 94 Profil-Tags: 96 ms → 11,6 ms.
  //
  // Diese Form erzwingt die richtige Richtung (siehe EXPLAIN: `SEARCH vt … (video_id=?)`
  // außen, Gewichts-Lookup innen) ohne Dialekt-Trick wie CROSS JOIN — bleibt also
  // für PostgreSQL (Phase 9) gültig. Ergebnis identisch: Tags ohne Profileintrag
  // steuern 0 bei, statt aus dem INNER JOIN zu fallen.
  const tagSum = sql`coalesce((
      select sum(coalesce((
        select ${decayedWeight('ui', now)} from user_interests ui
         where ui.user_id = ${userId} and ui.kind = 'tag' and ui.ref_id = vt.tag_id), 0))
        from ${videoTags} vt
       where vt.video_id = ${videos.id}), 0)`;
  // Kanal-Term separat deckeln, DAMIT er nicht allein den Gesamtdeckel füllt.
  //
  // Gedeckelt wird über sqlClamp und NICHT über `case when x > c … else x end`:
  // Die CASE-Form nennt ihren Ausdruck dreimal, und SQLite wertet die darin
  // steckenden Unterabfragen entsprechend oft aus. Weil hier zwei Deckel
  // ineinander liegen (Kanal-Term im Gesamtdeckel) und das Ergebnis im Rang
  // erneut gedeckelt wird, vervielfachte sich das: EINE Ranking-Query kam auf
  // 45 `user_interests`-Lookups. Siehe lib/sqlClamp.ts.
  const channel = sqlClamp(single('channel', sql`${videos.channelId}`), CHANNEL_SCORE_CAP);
  const raw = sql`(${channel}
      + ${single('category', sql`${videos.categoryId}`)}
      + ${tagSum})`;
  // Gesamtdeckel: verhindert, dass ein einzelnes Mega-Signal den Feed monothematisch macht.
  return sqlClamp(raw, SCORE_CAP);
}

/**
 * Ein Delta auf eine Profilzeile buchen — atomarer Upsert, der die Altlast in
 * derselben Anweisung abklingen lässt und das Ergebnis deckelt. Bewusst kein
 * read-modify-write: der Feed schreibt aus mehreren Pfaden gleichzeitig.
 */
export async function applyRefInterest(
  userId: string,
  kind: 'tag' | 'category' | 'channel',
  refId: string,
  delta: number,
  now = Date.now(),
): Promise<void> {
  if (delta === 0) return;
  // Altlast beim Konflikt: aktuelles Gewicht, abgeklungen bis `now`.
  const decayedOld = sql`(user_interests.weight * (case
      when ${INTEREST_FADE_DAYS} - ((${now} - user_interests.updated_at) / ${DAY_MS}) < 0 then 0
      else ${INTEREST_FADE_DAYS} - ((${now} - user_interests.updated_at) / ${DAY_MS}) end)
      / ${INTEREST_FADE_DAYS})`;
  const summed = sql`(${decayedOld} + ${delta})`;
  await db
    .insert(userInterests)
    .values({ userId, kind, refId, weight: clamp(delta), updatedAt: now })
    .onConflictDoUpdate({
      target: [userInterests.userId, userInterests.kind, userInterests.refId],
      set: {
        weight: sql`(case when ${summed} > ${WEIGHT_MAX} then ${WEIGHT_MAX}
                          when ${summed} < ${WEIGHT_MIN} then ${WEIGHT_MIN}
                          else ${summed} end)`,
        updatedAt: now,
      },
    });
}

function clamp(value: number): number {
  return Math.max(WEIGHT_MIN, Math.min(WEIGHT_MAX, Math.trunc(value)));
}

/** Abo/Unfollow → Kanal-Gewicht (kein Kategorie-/Tag-Signal). */
export async function applyChannelInterest(
  userId: string,
  channelId: string,
  delta: number,
): Promise<void> {
  await applyRefInterest(userId, 'channel', channelId, delta);
}

/**
 * Ein Ereignis auf einem Video ins Profil buchen: Kanal, Kategorie und alle
 * Tags des Videos bekommen ihr Delta. Fehler werden bewusst NICHT geworfen —
 * das Profil ist Beiwerk, kein Grund, einen Like scheitern zu lassen.
 */
export async function applyInterestSignal(
  userId: string,
  videoId: string,
  signal: InterestSignal,
): Promise<void> {
  const [channelDelta, categoryDelta, tagBase] = DELTAS[signal];
  const video = await db
    .select({ channelId: videos.channelId, categoryId: videos.categoryId })
    .from(videos)
    .where(eq(videos.id, videoId))
    .get();
  if (!video) return;
  const now = Date.now();
  await applyRefInterest(userId, 'channel', video.channelId, channelDelta, now);
  if (video.categoryId) {
    await applyRefInterest(userId, 'category', video.categoryId, categoryDelta, now);
  }
  const tagRows = await db
    .select({ tagId: videoTags.tagId })
    .from(videoTags)
    .where(eq(videoTags.videoId, videoId))
    .all();
  const perTag = tagDelta(tagBase, tagRows.length);
  for (const row of tagRows) {
    await applyRefInterest(userId, 'tag', row.tagId, perTag, now);
  }
}

/** Wie oben, aber Fehler werden geschluckt (Aufruf aus Hot Paths). */
export function trackInterest(
  userId: string,
  videoId: string,
  signal: InterestSignal,
): void {
  void applyInterestSignal(userId, videoId, signal).catch(() => {});
}

/**
 * Dasselbe für ein FÖDERIERTES Video. Gebucht wird nur der Actor (als
 * `kind: 'channel'`, die IDs sind UUIDs und kollidieren nicht mit lokalen
 * Kanälen) — Kategorie und Tags liefert ActivityPub nicht mit, `remote_videos`
 * hat die Spalten gar nicht.
 *
 * Ohne diese Buchung wäre das Profil für alles Föderierte blind: Der Feed könnte
 * fremde Inhalte zwar ausspielen, aber nie lernen, welche davon ankommen.
 */
export async function applyRemoteInterestSignal(
  userId: string,
  remoteVideoId: string,
  signal: InterestSignal,
): Promise<void> {
  const [channelDelta] = DELTAS[signal];
  const row = await db
    .select({ actorId: remoteVideos.remoteActorId })
    .from(remoteVideos)
    .where(eq(remoteVideos.id, remoteVideoId))
    .get();
  if (!row) return;
  await applyRefInterest(userId, 'channel', row.actorId, channelDelta);
}

/** Wie oben, Fehler geschluckt (Hot Path). */
export function trackRemoteInterest(
  userId: string,
  remoteVideoId: string,
  signal: InterestSignal,
): void {
  void applyRemoteInterestSignal(userId, remoteVideoId, signal).catch(() => {});
}

/**
 * Bestandsdaten einmalig ins Profil überführen (Likes, letzte 200 Verlauf-
 * Einträge, Abos). Ohne diesen Backfill hätte jemand mit jahrelanger Historie
 * nach dem Deploy einen Feed wie ein frisch registrierter Nutzer.
 * Der Guard wird ZUERST gesetzt: lieber ein unvollständiger Backfill als eine
 * Welle doppelter Läufe, wenn mehrere Requests gleichzeitig hereinkommen.
 */
export async function ensureInterestSeed(userId: string): Promise<void> {
  const row = await db
    .select({ seededAt: users.interestsSeededAt })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  if (!row || row.seededAt !== null) return;
  await db.update(users).set({ interestsSeededAt: Date.now() }).where(eq(users.id, userId));

  const liked = await db
    .select({ videoId: videoReactions.videoId })
    .from(videoReactions)
    .where(and(eq(videoReactions.userId, userId), eq(videoReactions.type, 'like')))
    .limit(200)
    .all();
  for (const like of liked) await applyInterestSignal(userId, like.videoId, 'like');

  const watched = await db
    .select({ videoId: watchHistory.videoId })
    .from(watchHistory)
    .where(eq(watchHistory.userId, userId))
    .orderBy(desc(watchHistory.watchedAt))
    .limit(200)
    .all();
  for (const entry of watched) await applyInterestSignal(userId, entry.videoId, 'watch');

  const subs = await db
    .select({ channelId: follows.channelId })
    .from(follows)
    .where(and(eq(follows.userId, userId), isNotNull(follows.channelId)))
    .all();
  for (const sub of subs) {
    if (sub.channelId) await applyChannelInterest(userId, sub.channelId, SUBSCRIBE_WEIGHT);
  }
}

/** „Empfehlungen zurücksetzen" (Einstellungen) — Profil komplett verwerfen. */
export async function resetInterests(userId: string): Promise<void> {
  await db.delete(userInterests).where(eq(userInterests.userId, userId));
  await db.update(users).set({ interestsSeededAt: Date.now() }).where(eq(users.id, userId));
}

/** Profilzeilen für die Einstellungsseite (stärkste Interessen zuerst). */
export async function topInterests(
  userId: string,
  kind: 'tag' | 'category' | 'channel',
  limit = 10,
): Promise<{ refId: string; weight: number }[]> {
  const now = Date.now();
  const rows = await db
    .select({
      refId: userInterests.refId,
      weight: sql<number>`${decayedWeight('user_interests', now)}`,
    })
    .from(userInterests)
    .where(and(eq(userInterests.userId, userId), eq(userInterests.kind, kind)))
    .all();
  return rows
    .filter((r) => r.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit);
}

/** Nutzer ohne Backfill-Marke (für Tests/Diagnose). */
export async function unseededUserIds(): Promise<string[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(isNull(users.interestsSeededAt))
    .all();
  return rows.map((r) => r.id);
}
