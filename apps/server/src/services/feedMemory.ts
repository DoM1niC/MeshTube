import { and, desc, eq, gt, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { feedImpressions, videos } from '../db/schema.js';
import { trackInterest, trackRemoteInterest, type InterestSignal } from './interests.js';

// ── Auslieferungs-Gedächtnis ──────────────────────────────────────────────
//
// Der Server merkt sich, was er wem wann gezeigt hat. Das löst zwei Probleme
// auf einen Schlag:
//
//  1. Duplikate beim Nachladen. Bisher wurde mit OFFSET über eine Sortierung
//     paginiert, die `random()` enthielt und sich zwischen zwei Requests
//     komplett neu würfelte — „ab Position 24" war dann kein Weiterblättern,
//     sondern ein Zufallsschnitt. Jetzt ist Seite k+1 definiert als „die besten
//     Kandidaten, die in DIESER Sitzung noch nicht ausgeliefert wurden".
//     Die Seiten einer Sitzung sind damit per Konstruktion disjunkt, ganz
//     unabhängig davon, wie sortiert wird.
//  2. Wiedergänger. Ein gerade weggewischter Short bleibt über die Sitzung
//     hinaus für Stunden gesperrt bzw. stark abgewertet.

export type FeedSurface = 'shorts' | 'home';
export type ImpressionOutcome = 'none' | 'skip' | 'watch' | 'complete';

/** Ohne ausdrückliche Sitzungs-ID gilt dieses Zeitfenster als eine Sitzung. */
const SESSION_BUCKET_MS = 2 * 60 * 60_000;
/** Shorts zusätzlich: was laut Verlauf gerade geschaut wurde, bleibt draußen. */
export const RECENT_WATCH_MS = 12 * 60 * 60_000;
/** Ältere Impressionen sind bedeutungslos und werden beim Einstieg entsorgt. */
export const IMPRESSION_TTL_MS = 30 * 24 * 60 * 60_000;

/**
 * **Die Wiedervorlage-Leiter.** Wie lange ein Item pausiert, hängt davon ab,
 * WAS damit passiert ist — nicht davon, ob es mal in einer Antwort stand:
 *
 * | Was passiert ist            | Pause  | Begründung                                   |
 * |-----------------------------|--------|----------------------------------------------|
 * | nur ausgeliefert, nie gesehen | keine | war nie auf dem Schirm — darf sofort wieder  |
 * | angesehen, Player lief nie  |  2 h   | Warnschirm/blockiertes Autoplay, keine Aussage|
 * | sofort weggewischt (`skip`) |  6 h   | klares Desinteresse → später nochmal, nicht nie|
 * | kurz angeschaut (`watch`)   | 24 h   | gesehen, aber nicht zu Ende                  |
 * | durchgelaufen (`complete`)  |  7 d   | vollständig konsumiert                       |
 *
 * „Später nochmal" ist Absicht: Ein weggewischter Short ist nicht für immer
 * verbrannt, er steht nur hinten an. Wenn nichts anderes mehr da ist, kommt er
 * wieder — lieber eine Wiederholung als ein leerer Feed.
 */
const SEEN_COOLDOWN_MS: Record<ImpressionOutcome, number> = {
  none: 2 * 60 * 60_000,
  skip: 6 * 60 * 60_000,
  watch: 24 * 60 * 60_000,
  complete: 7 * 24 * 60 * 60_000,
};

/** Das Cooldown-Fenster als SQL-CASE über `fi.outcome`. */
const cooldownWindowSql = sql`(case fi.outcome
    when 'complete' then ${SEEN_COOLDOWN_MS.complete}
    when 'watch' then ${SEEN_COOLDOWN_MS.watch}
    when 'skip' then ${SEEN_COOLDOWN_MS.skip}
    else ${SEEN_COOLDOWN_MS.none} end)`;

/**
 * Sitzungs-ID bestimmen. Schickt der Client keine mit (alte App-Builds, erster
 * Aufruf) und gibt es keine laufende fortzusetzen (`resumeFeedSession`), wird
 * eine aus Fläche + Zeitfenster abgeleitet — dann funktioniert die
 * mengenbasierte Paginierung auch ohne Client-Änderung.
 */
export function feedSessionId(
  surface: FeedSurface,
  explicit: string | undefined,
  now = Date.now(),
): string {
  if (explicit) return explicit.slice(0, 64);
  return `b:${surface}:${Math.floor(now / SESSION_BUCKET_MS)}`;
}

/**
 * Welche Sitzung setzt ein Aufruf OHNE Sitzungs-ID fort? (Einstieg auf Seite 1,
 * Pull-to-Refresh, alte App-Builds.) Die, in der dieser Nutzer auf dieser
 * Fläche zuletzt etwas dieser Art bekommen hat — sofern das innerhalb eines
 * Sitzungsfensters war. Sonst `null`, dann beginnt eine frische Sitzung.
 *
 * Vorher galt hier stur das Zeitfenster aus `feedSessionId`. Das brach, sobald
 * Pass 3 rotiert hatte: Die rotierte Seite läuft unter einer neuen Sitzungs-ID,
 * und weil es je Item nur EINE Zeile gibt, überschreibt `recordImpressions` die
 * alte. Der nächste Aufruf fiel trotzdem auf die Fenster-Sitzung zurück — deren
 * Ausschlussmenge war damit „alles außer der letzten Seite", und Pass 1 lieferte
 * exakt diese Seite noch einmal. Pull-to-Refresh brachte so nur jedes zweite
 * Mal etwas Neues.
 *
 * Getrennt nach Art: Das Video-Grid und die Shorts-Reihe der Startseite laufen
 * beide auf der Fläche 'home', erschöpfen und rotieren aber unabhängig
 * voneinander. Beacon-Zeilen (`sessionPage` 0) sind keine Auslieferung.
 */
export async function resumeFeedSession(
  userId: string,
  surface: FeedSurface,
  kind: 'video' | 'short',
  now = Date.now(),
): Promise<string | null> {
  const row = await db
    .select({ sessionId: feedImpressions.sessionId })
    .from(feedImpressions)
    .innerJoin(videos, eq(videos.id, feedImpressions.itemId))
    .where(
      and(
        eq(feedImpressions.userId, userId),
        eq(feedImpressions.surface, surface),
        gt(feedImpressions.sessionPage, 0),
        gt(feedImpressions.lastServedAt, now - SESSION_BUCKET_MS),
        eq(videos.isShort, kind === 'short'),
      ),
    )
    .orderBy(desc(feedImpressions.lastServedAt))
    .limit(1)
    .get();
  return row?.sessionId ?? null;
}

/** Frische Sitzung erzwingen (Feed erschöpft → Rotation statt „Ende"). */
export function rotatedSessionId(surface: FeedSurface, now = Date.now()): string {
  return `r:${surface}:${now.toString(36)}:${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/**
 * Beginn einer Sitzung, abgelesen aus ihrer ID (`b:` = Zeitfenster, `r:` =
 * Rotationszeitpunkt). `null` für IDs ohne Zeitstempel — dann greift nur der
 * Abgleich über `session_id`.
 */
export function sessionStartedAt(sessionId: string, now = Date.now()): number | null {
  const [kind, , stamp = ''] = sessionId.split(':');
  const start =
    kind === 'b' && /^\d+$/.test(stamp)
      ? Number(stamp) * SESSION_BUCKET_MS
      : kind === 'r' && /^[0-9a-z]+$/.test(stamp)
        ? parseInt(stamp, 36)
        : NaN;
  return Number.isSafeInteger(start) && start <= now ? start : null;
}

/**
 * In dieser Sitzung bereits ausgeliefert? (harter Ausschluss)
 *
 * Neben dem Abgleich über `session_id` zählt alles, was seit Beginn der Sitzung
 * IRGENDWO ausgeliefert wurde. Der Abgleich allein reicht nicht: Es gibt je
 * Item nur EINE Zeile, und die nächste Auslieferung auf der anderen Fläche
 * überschreibt ihre Sitzung. Genau so kam die Shorts-Reihe der Startseite nach
 * jedem Aufruf des Swipe-Feeds wieder mit denselben Shorts — und umgekehrt
 * hätte die Reihe dem Swipe-Feed Duplikate beschert. `last_served_at` wird bei
 * JEDER Auslieferung fortgeschrieben, egal auf welcher Fläche.
 */
export function sessionExclusionSql(userId: string, sessionId: string, now = Date.now()): SQL {
  const since = sessionStartedAt(sessionId, now);
  return sql`not exists (select 1 from feed_impressions fi
      where fi.user_id = ${userId} and fi.item_id = ${videos.id}
        and (fi.session_id = ${sessionId}${since === null ? sql`` : sql` or fi.last_served_at >= ${since}`}))`;
}

/**
 * Steckt dieses Item noch in seiner Wiedervorlage-Pause? (harter Ausschluss in
 * Pass 1). Maßgeblich ist `last_seen_at` — also ob der Nutzer es TATSÄCHLICH
 * vor Augen hatte. Etwas, das nur in einer Antwort stand und nie erreicht
 * wurde, ist hier nie gesperrt.
 */
export function hardCooldownExclusionSql(userId: string, now: number): SQL {
  return sql`not exists (select 1 from feed_impressions fi
      where fi.user_id = ${userId} and fi.item_id = ${videos.id}
        and fi.last_seen_at is not null
        and ${now} - fi.last_seen_at < ${cooldownWindowSql})`;
}

/**
 * Abklingender Malus fürs Ranking. Er greift auch nach Ablauf der harten Pause
 * (Pass 2 lässt Gesperrtes wieder zu) und sorgt dafür, dass Wiederholungen
 * hinter allem Neuen stehen. Nach rund einer Woche ist er weg.
 *
 * Bloße Auslieferung zählt hier nur schwach mit (60 statt 150 je Zustellung) —
 * sie sagt nichts über das Interesse aus, verhindert aber, dass dasselbe Item
 * über Sitzungen hinweg immer wieder oben landet.
 */
export function impressionPenaltySql(userId: string, now: number): SQL<number> {
  return sql<number>`coalesce((select
      (case when fi.last_seen_at is null then 0
            when ${now} - fi.last_seen_at < ${6 * 3_600_000} then 1500
            when ${now} - fi.last_seen_at < ${24 * 3_600_000} then 800
            when ${now} - fi.last_seen_at < ${3 * 86_400_000} then 400
            when ${now} - fi.last_seen_at < ${7 * 86_400_000} then 150
            else 0 end)
    + (case when fi.outcome = 'skip' then 600
            when fi.outcome = 'complete' then 400 else 0 end)
    + (case when fi.seen_count > 5 then 5 else fi.seen_count end) * 150
    + (case when fi.served_count > 5 then 5 else fi.served_count end) * 60
     from feed_impressions fi
    where fi.user_id = ${userId} and fi.item_id = ${videos.id}), 0)`;
}

/**
 * Rotationsschlüssel: wann war dieses Item zuletzt wirklich vor Augen?
 * 0 = noch nie. Innerhalb gleichwertiger Rang-Fenster kommt damit das am
 * längsten nicht Gesehene zuerst — das ist die Reihenfolge, in der
 * Wiederholungen zurückkommen, wenn nichts Neues mehr da ist.
 */
export function lastSeenSql(userId: string): SQL<number> {
  return sql<number>`coalesce((select fi.last_seen_at from feed_impressions fi
      where fi.user_id = ${userId} and fi.item_id = ${videos.id}), 0)`;
}

/** Malus für bereits Geschautes (aus dem Wiedergabeverlauf). */
export function watchedPenaltySql(userId: string, now: number): SQL<number> {
  return sql<number>`coalesce((select
      (case when ${now} - wh.watched_at < ${24 * 3_600_000} then 1500
            when ${now} - wh.watched_at < ${7 * 86_400_000} then 800
            else 400 end)
     from watch_history wh
    where wh.user_id = ${userId} and wh.video_id = ${videos.id}), 0)`;
}

/** Shorts: was gerade erst geschaut wurde, bleibt in Pass 1 komplett draußen. */
export function recentlyWatchedExclusionSql(userId: string, now: number): SQL {
  return sql`not exists (select 1 from watch_history wh
      where wh.user_id = ${userId} and wh.video_id = ${videos.id}
        and wh.watched_at > ${now - RECENT_WATCH_MS})`;
}

/**
 * Ausgelieferte Items protokollieren. MUSS abgewartet werden, BEVOR die
 * Antwort rausgeht — darauf beruht die Disjunktheit der Folgeseiten.
 */
export async function recordImpressions(
  userId: string,
  itemIds: string[],
  ctx: { surface: FeedSurface; sessionId: string; page: number; now?: number },
): Promise<void> {
  if (itemIds.length === 0) return;
  const now = ctx.now ?? Date.now();
  const rows = itemIds.map((itemId) => ({
    userId,
    itemId,
    surface: ctx.surface,
    sessionId: ctx.sessionId,
    sessionPage: ctx.page,
    firstServedAt: now,
    lastServedAt: now,
    servedCount: 1,
    // lastSeenAt/seenCount bleiben unangetastet: ausgeliefert ist nicht gesehen.
    dwellMs: 0,
    outcome: 'none' as const,
  }));
  await db
    .insert(feedImpressions)
    .values(rows)
    .onConflictDoUpdate({
      target: [feedImpressions.userId, feedImpressions.itemId],
      set: {
        surface: sql`excluded.surface`,
        sessionId: sql`excluded.session_id`,
        sessionPage: sql`excluded.session_page`,
        lastServedAt: sql`excluded.last_served_at`,
        servedCount: sql`${feedImpressions.servedCount} + 1`,
      },
    });
}

/**
 * Dieselbe Seite noch einmal (Retry nach Netzfehler): liefert exakt die IDs
 * zurück, die zu (Sitzung, Seite) protokolliert sind — die Antwort ist damit
 * idempotent, statt die Items der Sitzung stillschweigend zu verbrennen.
 */
export async function servedPageIds(
  userId: string,
  sessionId: string,
  page: number,
): Promise<string[]> {
  const rows = await db
    .select({ itemId: feedImpressions.itemId })
    .from(feedImpressions)
    .where(
      and(
        eq(feedImpressions.userId, userId),
        eq(feedImpressions.sessionId, sessionId),
        eq(feedImpressions.sessionPage, page),
      ),
    )
    .all();
  return rows.map((r) => r.itemId);
}

/** Rangstufe eines Ergebnisses — höherwertige Rückmeldungen gewinnen. */
const OUTCOME_RANK: Record<ImpressionOutcome, number> = {
  none: 0,
  skip: 1,
  watch: 2,
  complete: 3,
};

export type EngagementEvent = {
  itemId: string;
  /** Anzeigedauer in ms (Zeit zwischen zwei Wischern) */
  dwellMs: number;
  /** tatsächlich abgespielte ms — 0, wenn Autoplay blockiert war */
  playedMs?: number;
  /** Wie oft die Endlosschleife neu begonnen hat */
  loops?: number;
  /** Laufzeit des Shorts in Sekunden (für die Vollständigkeits-Schwelle) */
  durationSeconds?: number | null;
  /** false = Remote-Item, kein lokales Video → kein Interessen-Signal */
  local?: boolean;
};

/** Unter dieser Verweildauer war das Item nur ein Durchflug beim Scrollen. */
const GLANCE_MS = 400;
/** Darunter ist es ein klares „interessiert mich nicht". */
const SKIP_MS = 2000;

type Verdict = {
  outcome: ImpressionOutcome;
  /** War das Item wirklich vor Augen? Nur dann startet die Wiedervorlage-Pause. */
  seen: boolean;
  /** Signal fürs Interessenprofil — null, wenn die Datenlage zu dünn ist. */
  signal: InterestSignal | null;
};

/**
 * Aus den Rohwerten des Clients wird das Ergebnis abgeleitet. Die Leiter:
 *
 *  < 0,4 s               → Durchflug beim Scrollen. Zählt NICHT als gesehen,
 *                          keine Sperre, kein Signal.
 *  < 2 s                 → weggewischt. 6-h-Pause. Profil-Malus aber nur, wenn
 *                          der Player wirklich lief — bei blockiertem Autoplay
 *                          hat der Nutzer nichts beurteilen können.
 *  Player lief nie       → 2-h-Pause, kein Signal (Warnschirm, Kommentar-Sheet).
 *  ≥ 2 s, < 90 %         → angeschaut. 24-h-Pause, schwaches Plus.
 *  Schleife oder ≥ 90 %  → durchgelaufen. 7-Tage-Pause, starkes Plus.
 */
function verdictOf(event: EngagementEvent): Verdict {
  const played = event.playedMs ?? 0;
  const loops = event.loops ?? 0;
  const durationMs = (event.durationSeconds ?? 0) * 1000;
  if (event.dwellMs < GLANCE_MS) return { outcome: 'none', seen: false, signal: null };
  if (loops >= 1 || (durationMs > 0 && played >= durationMs * 0.9)) {
    return { outcome: 'complete', seen: true, signal: 'complete' };
  }
  if (event.dwellMs < SKIP_MS) {
    return { outcome: 'skip', seen: true, signal: played > 0 ? 'skip' : null };
  }
  if (played <= 0) return { outcome: 'none', seen: true, signal: null };
  return { outcome: 'watch', seen: true, signal: 'weak-watch' };
}

/**
 * Rückmeldungen des Shorts-Feeds verarbeiten: Verweildauer/Schleifen je Item
 * festhalten und daraus das Interessenprofil fortschreiben. Ein einmal
 * erreichtes Ergebnis wird nie herabgestuft — sonst würde ein Zurückwischen
 * ein „vollständig geschaut" in ein „weggewischt" verwandeln.
 */
export async function recordEngagement(userId: string, events: EngagementEvent[]): Promise<void> {
  if (events.length === 0) return;
  const now = Date.now();
  const ids = [...new Set(events.map((e) => e.itemId))];
  const existing = await db
    .select({
      itemId: feedImpressions.itemId,
      outcome: feedImpressions.outcome,
      dwellMs: feedImpressions.dwellMs,
    })
    .from(feedImpressions)
    .where(and(eq(feedImpressions.userId, userId), inArray(feedImpressions.itemId, ids)))
    .all();
  const before = new Map(existing.map((r) => [r.itemId, r]));

  for (const event of events) {
    const verdict = verdictOf(event);
    // Durchflug beim Scrollen: nichts anfassen, das Item bleibt voll verfügbar.
    if (!verdict.seen) continue;
    const row = before.get(event.itemId);
    const dwellMs = Math.max(row?.dwellMs ?? 0, Math.min(event.dwellMs, 600_000));
    const prev = (row?.outcome ?? 'none') as ImpressionOutcome;
    const next = OUTCOME_RANK[verdict.outcome] > OUTCOME_RANK[prev] ? verdict.outcome : prev;
    await db
      .insert(feedImpressions)
      .values({
        userId,
        itemId: event.itemId,
        surface: 'shorts',
        sessionId: `e:${now}`,
        sessionPage: 0,
        firstServedAt: now,
        lastServedAt: now,
        servedCount: 1,
        lastSeenAt: now,
        seenCount: 1,
        dwellMs,
        outcome: next,
      })
      .onConflictDoUpdate({
        target: [feedImpressions.userId, feedImpressions.itemId],
        // Nur die Rückmeldung aktualisieren — lastServedAt/servedCount gehören
        // der Auslieferung und dürfen von einem Beacon nicht verfälscht werden.
        // HIER wird aus „ausgeliefert" ein „gesehen": erst jetzt startet die
        // Wiedervorlage-Pause.
        set: {
          dwellMs,
          outcome: next,
          lastSeenAt: now,
          seenCount: sql`${feedImpressions.seenCount} + 1`,
        },
      });
    // Profil nur beim ECHTEN Aufstieg fortschreiben (kein Dauerfeuer bei Loops).
    // Föderierte Items buchen nur den Actor — Kategorie und Tags liefert
    // ActivityPub nicht mit. Ganz zu überspringen wäre falsch, seit der
    // Swipe-Feed sie mitrankt: Der Feed könnte fremde Kanäle dann ausspielen,
    // aber nie lernen, welche davon ankommen.
    const signal = next !== prev ? verdict.signal : null;
    if (signal) {
      if (event.local !== false) trackInterest(userId, event.itemId, signal);
      else trackRemoteInterest(userId, event.itemId, signal);
    }
  }
}

/**
 * Welche dieser Items wurden diesem Nutzer kürzlich schon gezeigt? Für Items,
 * die nicht aus der Ranking-Query kommen (föderierte Shorts werden in der Route
 * eingestreut) — sonst tauchen dieselben acht Remote-Shorts bei jedem Neuladen
 * wieder an denselben Stellen auf.
 */
export async function recentlyServedItemIds(
  userId: string,
  itemIds: string[],
  now = Date.now(),
): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const rows = await db
    .select({ itemId: feedImpressions.itemId })
    .from(feedImpressions)
    .where(
      and(
        eq(feedImpressions.userId, userId),
        inArray(feedImpressions.itemId, itemIds),
        gt(feedImpressions.lastServedAt, now - SESSION_BUCKET_MS),
      ),
    )
    .all();
  return new Set(rows.map((r) => r.itemId));
}

/**
 * Gedächtnis vergessen — beim Löschen des Wiedergabeverlaufs. Sonst löscht
 * jemand den Verlauf und bekommt die Videos wegen des Cooldowns trotzdem nicht
 * wieder zu sehen.
 */
export async function forgetImpressions(userId: string, itemId?: string): Promise<void> {
  await db
    .delete(feedImpressions)
    .where(
      itemId
        ? and(eq(feedImpressions.userId, userId), eq(feedImpressions.itemId, itemId))
        : eq(feedImpressions.userId, userId),
    );
}

/**
 * Alte Impressionen dieses Nutzers entsorgen. Läuft beim Feed-Einstieg
 * (Seite 1) mit — so bleibt die Tabelle auch ohne Wartungs-Job klein.
 */
export async function pruneImpressions(userId: string, now = Date.now()): Promise<void> {
  await db
    .delete(feedImpressions)
    .where(
      and(
        eq(feedImpressions.userId, userId),
        lt(feedImpressions.lastServedAt, now - IMPRESSION_TTL_MS),
      ),
    );
}
