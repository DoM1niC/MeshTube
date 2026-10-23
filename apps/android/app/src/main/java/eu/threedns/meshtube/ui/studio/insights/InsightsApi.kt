package eu.threedns.meshtube.ui.studio.insights

import androidx.annotation.StringRes
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.ReactionResult
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import java.net.URLEncoder

/*
 * Endpunkte und Modelle der Studio-Auswertung (Statistik + Kommentare), Feld für Feld wie
 * apps/server/src/services/analytics.ts bzw. listStudioComments in services/engagement.ts. Bewusst hier statt in
 * Models.kt/MeshTubeApi.kt: Die gemeinsamen Dateien gehören dem Grundgerüst, das Studio wird parallel gebaut.
 */

private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

// ---------------------------------------------------------------- Zeiträume

/**
 * Auswählbare Zeiträume (`?range=`). Wie grob die Punkte sind (Tag/Woche/Monat), entscheidet der SERVER und meldet es
 * in [AnalyticsRange.bucket] – 365 Tagespunkte wären im Diagramm unlesbar, darum verdichtet er lange Zeiträume selbst.
 */
enum class AnalyticsRangeKey(val key: String, @StringRes val label: Int) {
    D7("7d", R.string.studio_insights_range_7d),
    D28("28d", R.string.studio_insights_range_28d),
    D90("90d", R.string.studio_insights_range_90d),
    M12("12m", R.string.studio_insights_range_12m),
    ALL("all", R.string.studio_insights_range_all),
    ;

    companion object {
        /** Standard des Servers (ohne `range=` liefert er 28 Tage). */
        val DEFAULT = D28
    }
}

/** Größe eines Punkts der Zeitreihe. */
enum class AnalyticsBucket { DAY, WEEK, MONTH }

fun bucketOf(value: String): AnalyticsBucket = when (value) {
    "week" -> AnalyticsBucket.WEEK
    "month" -> AnalyticsBucket.MONTH
    else -> AnalyticsBucket.DAY
}

// ---------------------------------------------------------------- Statistik

/** Ein Punkt der Zeitreihe: [day] = Beginn des Tages/der Woche/des Monats in UTC (Unix-ms). */
@Serializable
data class ActivityPoint(val day: Long, val views: Long = 0, val watchSeconds: Long = 0)

/** Chat-Nachrichten eines Tages (Livestream, immer tageweise über 28 Tage). */
@Serializable
data class ChatDayPoint(val day: Long, val count: Long = 0)

/**
 * Was in `activity` steckt: Schlüssel, Bucket-Größe, Zeitraum und die Summen NUR über diesen Zeitraum – die `totals`
 * sind dagegen Gesamtwerte seit Kanalbeginn. Beides nicht verwechseln, sonst stimmen Karten und Diagramm nicht überein.
 */
@Serializable
data class AnalyticsRange(
    val key: String = "28d",
    val bucket: String = "day",
    val from: Long = 0,
    val to: Long = 0,
    val views: Long = 0,
    val watchHours: Double = 0.0,
) {
    val bucketKind: AnalyticsBucket get() = bucketOf(bucket)
}

@Serializable
data class ChannelTotals(
    val views: Long = 0,
    val videos: Long = 0,
    val shorts: Long = 0,
    val subscribers: Long = 0,
    val likes: Long = 0,
    val comments: Long = 0,
    /** Grobe Schätzung des Servers aus den zuletzt erreichten Positionen im Verlauf. */
    val watchHours: Double = 0.0,
)

@Serializable
data class TopVideo(
    val id: String,
    val title: String,
    val isShort: Boolean = false,
    val views: Long = 0,
    val thumbnailUrl: String? = null,
)

/** null in [ChannelAnalytics.livestream] = für den Kanal wurde nie Livestreaming eingerichtet. */
@Serializable
data class LivestreamActivity(
    val isLive: Boolean = false,
    val lastStartedAt: Long? = null,
    val lastEndedAt: Long? = null,
    val totalMessages: Long = 0,
    val chatActivity: List<ChatDayPoint> = emptyList(),
)

@Serializable
data class ChannelAnalytics(
    val totals: ChannelTotals = ChannelTotals(),
    val activity: List<ActivityPoint> = emptyList(),
    val range: AnalyticsRange = AnalyticsRange(),
    val topVideos: List<TopVideo> = emptyList(),
    val livestream: LivestreamActivity? = null,
)

@Serializable
data class VideoAnalytics(
    val id: String,
    val title: String = "",
    val isShort: Boolean = false,
    val views: Long = 0,
    val likes: Long = 0,
    val dislikes: Long = 0,
    val comments: Long = 0,
    /** Eindeutige Zuschauer mit Verlaufseintrag (angemeldete). */
    val viewers: Long = 0,
    /** Ø zuletzt erreichte Position in Sekunden. */
    val avgWatchSeconds: Long = 0,
    /** Anteil „fertig geschaut“ (0–1). */
    val completionRate: Double = 0.0,
    val activity: List<ActivityPoint> = emptyList(),
    val range: AnalyticsRange = AnalyticsRange(),
)

suspend fun MeshTubeApi.channelAnalytics(channelId: String, range: AnalyticsRangeKey): ChannelAnalytics =
    client.get("/channels/${enc(channelId)}/analytics", mapOf("range" to range.key))

suspend fun MeshTubeApi.videoAnalytics(videoId: String, range: AnalyticsRangeKey): VideoAnalytics =
    client.get("/videos/${enc(videoId)}/analytics", mapOf("range" to range.key))

// ---------------------------------------------------------------- Kommentare

@Serializable
data class StudioCommentAuthor(
    /** Nutzer-ID bzw. bei föderierten Autoren die ID des Remote-Actors („remote“ = unbekannt). */
    val id: String,
    val displayName: String,
    val avatarUrl: String? = null,
    /** Instanz eines föderierten Autors (null = von hier). */
    val domain: String? = null,
)

@Serializable
data class StudioCommentVideo(
    val id: String,
    val title: String,
    val thumbnailUrl: String? = null,
    val isShort: Boolean = false,
)

@Serializable
data class StudioComment(
    val id: String,
    val text: String,
    val createdAt: Long = 0,
    val parentId: String? = null,
    val likes: Long = 0,
    val author: StudioCommentAuthor,
    val video: StudioCommentVideo,
    /**
     * Eigene Reaktion – die Studio-Liste liefert sie NICHT mit. Erst eine Antwort von `/comments/:id/reaction` sagt
     * sie verlässlich; bis dahin [reactionKnown] = false, und der erste Klick SETZT nur (toggle:false) statt
     * umzuschalten – sonst nähme er ein schon gesetztes „Gefällt mir“ zurück.
     */
    @Transient val myReaction: String? = null,
    @Transient val reactionKnown: Boolean = false,
) {
    val isRemoteAuthor: Boolean get() = author.domain != null

    /** „Name@instanz“ für föderierte Autoren (wie im Kommentar-Sheet), sonst der Name. */
    val authorLabel: String get() = author.domain?.let { "${author.displayName}@$it" } ?: author.displayName
}

@Serializable
data class StudioCommentList(
    val items: List<StudioComment> = emptyList(),
    /** Offset der nächsten Seite (null = Ende). */
    val nextCursor: Long? = null,
    val total: Long = 0,
)

/** Sortierung der Studio-Kommentare (serverseitig über den ganzen Datensatz, wie die Spaltenköpfe im Web). */
enum class StudioCommentSort(val sort: String, val dir: String, @StringRes val label: Int) {
    NEWEST("createdAt", "desc", R.string.studio_insights_comments_sort_newest),
    OLDEST("createdAt", "asc", R.string.studio_insights_comments_sort_oldest),
    VIDEO("title", "asc", R.string.studio_insights_comments_sort_video),
    AUTHOR("author", "asc", R.string.studio_insights_comments_sort_author),
}

@Serializable
data class PurgeAuthorBody(val authorId: String)

@Serializable
data class PurgeAuthorResult(val deleted: Int = 0)

/** Ohne Standardwerte, damit `toggle: false` sicher mitgeht (der Body-Encoder lässt Standardwerte weg). */
@Serializable
data class CommentReactionToggleBody(val type: String, val toggle: Boolean)

suspend fun MeshTubeApi.studioComments(
    query: String?,
    cursor: Long?,
    sort: StudioCommentSort,
    channelId: String? = null,
): StudioCommentList = client.get(
    "/studio/comments",
    mapOf(
        "channelId" to channelId,
        "q" to query?.trim()?.takeIf { it.isNotEmpty() }?.take(100),
        "cursor" to cursor,
        "sort" to sort.sort,
        "dir" to sort.dir,
    ),
)

/** Alle Kommentare eines Kontos auf den eigenen Videos löschen; Antwort = Anzahl. */
suspend fun MeshTubeApi.purgeAuthorComments(authorId: String): PurgeAuthorResult =
    client.post<PurgeAuthorBody, PurgeAuthorResult>("/studio/comments/purge-author", PurgeAuthorBody(authorId))

/** „Gefällt mir“ auf einem Kommentar: [toggle] = true schaltet um, false setzt nur. */
suspend fun MeshTubeApi.reactStudioComment(commentId: String, type: String, toggle: Boolean): ReactionResult =
    client.post<CommentReactionToggleBody, ReactionResult>("/comments/${enc(commentId)}/reaction", CommentReactionToggleBody(type, toggle))
