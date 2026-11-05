package eu.threedns.meshtube.data.api

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

/*
 * Datenklassen der API, Feld für Feld wie packages/shared/src/index.ts bzw. die Serializer im Server. Felder, die der
 * Server bei Abwesenheit weglässt (TS `?`), haben hier Standardwerte. Zeitstempel = Unix-Millisekunden.
 */

// ---------------------------------------------------------------- Videos

@Serializable
data class ChannelRef(
    val id: String,
    val handle: String,
    val name: String,
    val avatarUrl: String? = null,
    val live: Boolean = false,
    val audience: String = "public",
)

@Serializable
data class CategoryRef(val id: String, val slug: String, val name: String)

/**
 * Vorschaubilder beim Spulen: EIN Bild mit Kacheln (zeilenweise, [columns] je Zeile). Kachel i zeigt etwa Sekunde
 * i·[intervalSeconds]. Fehlt bei Shorts, föderierten und noch nicht nachgerüsteten Videos.
 */
@Serializable
data class Storyboard(
    val url: String,
    val tileWidth: Int,
    val tileHeight: Int,
    val columns: Int,
    val rows: Int,
    val count: Int,
    val intervalSeconds: Double,
)

@Serializable
data class PublicVideo(
    val id: String,
    val title: String,
    val description: String = "",
    val visibility: String = "public",
    val status: String = "ready",
    val isShort: Boolean = false,
    val shortPreference: String = "auto",
    /** 'other' | 'violent' | 'sexual' | null – null = nicht sensibel. */
    val sensitiveType: String? = null,
    val durationSeconds: Double? = null,
    val thumbnailUrl: String? = null,
    val previewUrl: String? = null,
    val hlsUrl: String? = null,
    val storyboard: Storyboard? = null,
    /** Nur föderiert: Alternative über den Proxy der eigenen Instanz (bei CORS-/Netzproblemen der Gegenseite). */
    val hlsFallbackUrl: String? = null,
    val views: Long = 0,
    val likes: Long = 0,
    val dislikes: Long = 0,
    val commentsCount: Long = 0,
    val createdAt: Long = 0,
    val publishedAt: Long? = null,
    val tags: List<String> = emptyList(),
    val category: CategoryRef? = null,
    val downloadEnabled: Boolean = false,
    val downloadable: Boolean = false,
    val hasChatReplay: Boolean = false,
    /** true = föderiert (PeerTube o. Ä.): Wiedergabe über /subscriptions/remote-videos/:id. */
    val remote: Boolean = false,
    val channel: ChannelRef,
    val collaborators: List<VideoChannelRef> = emptyList(),
    val processingProgress: Double? = null,
    /** Nur im Feed „weiterschauen“: bis wohin schon gesehen. */
    val watchedSeconds: Double? = null,
) {
    val isReady: Boolean get() = status == "ready"
    val sortTime: Long get() = publishedAt ?: createdAt
}

@Serializable
data class VideoChannelRef(val id: String, val handle: String, val name: String, val avatarUrl: String? = null)

/** Föderiertes Video (RemoteVideoDto) – andere Feldnamen als [PublicVideo] (likesCount statt likes). */
@Serializable
data class RemoteVideo(
    val id: String,
    val uri: String = "",
    val title: String,
    val description: String = "",
    val durationSeconds: Double? = null,
    val isShort: Boolean = false,
    val sensitive: Boolean = false,
    val views: Long = 0,
    val likesCount: Long = 0,
    val dislikesCount: Long = 0,
    val commentsCount: Long = 0,
    val thumbnailUrl: String? = null,
    val hlsUrl: String? = null,
    val hlsFallbackUrl: String? = null,
    val watchUrl: String? = null,
    val publishedAt: Long? = null,
    val channel: RemoteChannelRef,
    val chapters: List<Chapter> = emptyList(),
) {
    /** Als [PublicVideo] für gemeinsame Karten und Listen (föderiert markiert). */
    fun toPublic(): PublicVideo = PublicVideo(
        id = id,
        title = title,
        description = description,
        isShort = isShort,
        sensitiveType = if (sensitive) "other" else null,
        durationSeconds = durationSeconds,
        thumbnailUrl = thumbnailUrl,
        hlsUrl = hlsUrl,
        hlsFallbackUrl = hlsFallbackUrl,
        views = views,
        likes = likesCount,
        dislikes = dislikesCount,
        commentsCount = commentsCount,
        createdAt = publishedAt ?: 0,
        publishedAt = publishedAt,
        remote = true,
        channel = ChannelRef(channel.id, channel.handle, channel.name, channel.avatarUrl),
    )
}

@Serializable
data class RemoteChannelRef(val id: String, val handle: String, val name: String, val avatarUrl: String? = null)

@Serializable
data class Chapter(val start: Double, val title: String)

@Serializable
data class FeedPage(
    val items: List<PublicVideo> = emptyList(),
    val nextCursor: Long? = null,
    val session: String? = null,
    val channelCursor: Long? = null,
)

@Serializable
data class ItemsVideos(val items: List<PublicVideo> = emptyList())

@Serializable
data class ItemsRemoteVideos(val items: List<RemoteVideo> = emptyList())

@Serializable
data class CursorPage<T>(val items: List<T> = emptyList(), val nextCursor: Long? = null)

@Serializable
data class NextVideo(val item: PublicVideo? = null)

@Serializable
data class VideoStats(val views: Long = 0, val likes: Long = 0, val dislikes: Long = 0, val commentsCount: Long = 0)

@Serializable
data class Caption(val lang: String, val label: String, val url: String, val autoGenerated: Boolean = false)

@Serializable
data class Captions(val items: List<Caption> = emptyList())

@Serializable
data class Progress(val position: Double = 0.0, val duration: Double? = null, val completed: Boolean = false)

@Serializable
data class ProgressBody(val position: Double, val duration: Double? = null)

@Serializable
data class MyReaction(val myReaction: String? = null)

/** POST /videos/:id/reaction – `type: null` nimmt die Reaktion zurück. */
@Serializable
data class ReactionBody(val type: String?)

@Serializable
data class ReactionResult(val likes: Long = 0, val dislikes: Long = 0, val myReaction: String? = null)

@Serializable
data class RemoteReactionResult(val likesCount: Long = 0, val dislikesCount: Long = 0, val myReaction: String? = null)

@Serializable
data class EngagementEvent(
    val videoId: String,
    val remote: Boolean = false,
    val dwellMs: Long,
    val playedMs: Long = 0,
    val loops: Int = 0,
    val durationSeconds: Double? = null,
)

@Serializable
data class EngagementBody(val events: List<EngagementEvent>)

@Serializable
data class Category(val id: String, val slug: String, val name: String, val position: Int = 0, val videoCount: Long? = null)

// ---------------------------------------------------------------- Kanäle

@Serializable
data class ChannelLink(val platform: String = "other", val url: String, val label: String? = null)

@Serializable
data class PublicChannel(
    val id: String,
    val handle: String,
    val name: String,
    val description: String = "",
    val links: List<ChannelLink> = emptyList(),
    val avatarUrl: String? = null,
    val bannerUrl: String? = null,
    val isDefault: Boolean = false,
    val audience: String = "public",
    val live: Boolean = false,
    val createdAt: Long = 0,
    val videoCount: Long? = null,
    val subscriberCount: Long? = null,
    val isOwner: Boolean? = null,
    val synced: Boolean? = null,
)

@Serializable
data class SubscriptionStatus(val subscribed: Boolean = false, val isOwner: Boolean = false, val notifyLevel: String = "personalized")

@Serializable
data class SubscribeResult(val subscribed: Boolean = false, val notifyLevel: String? = null)

@Serializable
data class NotifyLevelBody(val notifyLevel: String)

@Serializable
data class RemoteChannelSummary(
    val id: String,
    val handle: String,
    val name: String,
    val avatarUrl: String? = null,
    val domain: String? = null,
)

@Serializable
data class Subscription(
    val id: String,
    val createdAt: Long = 0,
    val channel: PublicChannel? = null,
    val remote: RemoteChannelSummary? = null,
)

/** Eintrag im Abo-Feed: lokal oder föderiert. */
@Serializable
data class SubscriptionFeedItem(
    val remote: Boolean = false,
    val publishedAt: Long? = null,
    /** Je nach [remote] ein PublicVideo oder ein RemoteVideo – als JSON belassen und gezielt gelesen. */
    val video: kotlinx.serialization.json.JsonObject,
)

@Serializable
data class SubscriptionFeed(val items: List<SubscriptionFeedItem> = emptyList())

@Serializable
data class RemoteSubscribeBody(val handle: String)

@Serializable
data class RemoteChannel(
    val id: String,
    val handle: String,
    val name: String,
    val domain: String? = null,
    val avatarUrl: String? = null,
    val bannerUrl: String? = null,
    val description: String = "",
    val uri: String = "",
    val type: String? = null,
    val videoCount: Long? = null,
    val isFollowing: Boolean = false,
)

// ---------------------------------------------------------------- Kommentare

@Serializable
data class CommentAuthor(val id: String, val displayName: String, val avatarUrl: String? = null, val domain: String? = null)

@Serializable
data class Comment(
    val id: String,
    val text: String,
    val createdAt: Long = 0,
    val editedAt: Long? = null,
    val parentId: String? = null,
    val likes: Long = 0,
    val dislikes: Long = 0,
    val myReaction: String? = null,
    val author: CommentAuthor,
    val replyCount: Int? = null,
    val replies: List<Comment> = emptyList(),
    /** Nur föderierte Kommentare: von hier geschrieben (darf gelöscht werden). */
    val local: Boolean? = null,
)

@Serializable
data class CommentPage(val items: List<Comment> = emptyList(), val nextCursor: Long? = null, val total: Long = 0)

@Serializable
data class CommentBody(val text: String, val parentId: String? = null)

@Serializable
data class CommentEditBody(val text: String)

@Serializable
data class CommentReactionBody(val type: String)

// ---------------------------------------------------------------- Suche, Tags

@Serializable
data class SearchResult(
    val items: List<PublicVideo> = emptyList(),
    val channels: List<PublicChannel> = emptyList(),
    val remoteItems: List<RemoteVideo> = emptyList(),
)

@Serializable
data class SuggestChannel(val id: String, val name: String, val handle: String, val avatarUrl: String? = null)

@Serializable
data class SearchSuggest(
    val queries: List<String> = emptyList(),
    val channels: List<SuggestChannel> = emptyList(),
    val tags: List<String> = emptyList(),
)

// ---------------------------------------------------------------- Bibliothek

@Serializable
data class HistoryEntry(val watchedAt: Long, val video: PublicVideo)

@Serializable
data class History(val items: List<HistoryEntry> = emptyList())

@Serializable
data class PlaylistOwner(val id: String, val displayName: String, val avatarUrl: String? = null)

@Serializable
data class Playlist(
    val id: String,
    val title: String,
    val description: String = "",
    val visibility: String = "private",
    val itemCount: Int = 0,
    val coverUrl: String? = null,
    val owner: PlaylistOwner? = null,
    val isOwner: Boolean = false,
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
    /** Nur bei /playlists/mine?videoId=: enthält das Video schon. */
    val containsVideo: Boolean? = null,
)

/** Eintrag einer Playlist: lokales oder föderiertes Video (Diskriminator `kind`). */
@Serializable
@JsonClassDiscriminator("kind")
sealed interface PlaylistEntry {
    val asVideo: PublicVideo

    @Serializable
    @SerialName("local")
    data class Local(val video: PublicVideo) : PlaylistEntry {
        override val asVideo: PublicVideo get() = video
    }

    @Serializable
    @SerialName("remote")
    data class Remote(val video: RemoteVideo) : PlaylistEntry {
        override val asVideo: PublicVideo get() = video.toPublic()
    }
}

@Serializable
data class PlaylistEntries(val items: List<PlaylistEntry> = emptyList())

@Serializable
data class PlaylistDetail(val playlist: Playlist, val items: List<PlaylistEntry> = emptyList())

@Serializable
data class PlaylistCreateBody(val title: String, val description: String? = null, val visibility: String? = null)

@Serializable
data class PlaylistPatchBody(val title: String? = null, val description: String? = null, val visibility: String? = null)

@Serializable
data class PlaylistAddBody(val videoId: String, val kind: String = "local")

// ---------------------------------------------------------------- Benachrichtigungen

@Serializable
data class NotificationVideo(val id: String, val title: String, val thumbnailUrl: String? = null, val isShort: Boolean = false)

@Serializable
data class NotificationActor(val name: String, val avatarUrl: String? = null)

@Serializable
data class Notification(
    val id: String,
    val type: String,
    val createdAt: Long = 0,
    val readAt: Long? = null,
    val video: NotificationVideo? = null,
    val actor: NotificationActor? = null,
    val excerpt: String? = null,
    val commentId: String? = null,
    val channelHandle: String? = null,
)

@Serializable
data class NotificationPage(val items: List<Notification> = emptyList(), val nextCursor: Long? = null, val unread: Int = 0)

@Serializable
data class UnreadCount(val unread: Int = 0)

/**
 * Benachrichtigungsarten. Jedes Feld wird IMMER gesendet ([EncodeDefault]): Der Körper wird ohne Standardwerte kodiert,
 * „wieder einschalten“ (= true = Standard) fiel sonst weg, und der Server übernahm einen leeren Patch.
 */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class NotificationPrefs(
    @EncodeDefault @SerialName("new-video") val newVideo: Boolean = true,
    @EncodeDefault val live: Boolean = true,
    @EncodeDefault val comments: Boolean = true,
    @EncodeDefault val mentions: Boolean = true,
    @EncodeDefault @SerialName("vod-ready") val vodReady: Boolean = true,
    @EncodeDefault val collab: Boolean = true,
)

@Serializable
data class PushSubscriptionBody(val kind: String, val endpoint: String)

// ---------------------------------------------------------------- Live

@Serializable
data class LiveStream(
    val id: String,
    val status: String = "offline",
    val title: String = "",
    val description: String = "",
    val category: String = "",
    val tags: List<String> = emptyList(),
    val viewers: Long = 0,
    val startedAt: Long? = null,
    val thumbnailUrl: String? = null,
    val channel: VideoChannelRef,
    val collaborators: List<VideoChannelRef> = emptyList(),
    val whepUrl: String? = null,
    val hlsUrl: String? = null,
    val moqUrl: String? = null,
    /** Wiedergabe-Ticket: als `Authorization: Bearer` an JEDE MediaMTX-Anfrage (Playlist und Segmente). */
    val playbackToken: String? = null,
    val access: String = "inherit",
    val locked: Boolean = false,
    val lockReason: String? = null,
    val embeddable: Boolean = false,
    /**
     * Der Streamer ist kurz weg (Netzwechsel, Encoder verbindet neu), der Stream gilt aber noch als laufend – die
     * Gnadenfrist des Servers. Der Player zeigt „wird gleich fortgesetzt“ und verbindet selbst neu, statt einen Fehler
     * zu melden. Ältere Server: false.
     */
    val reconnecting: Boolean = false,
) {
    val isLive: Boolean get() = status == "live"
}

@Serializable
data class LiveFeed(val items: List<LiveStream> = emptyList())

/** Meldung (`createReportSchema`): [reason] wie `reportReasons` in packages/shared; [detail] fällt weg, wenn leer. */
@Serializable
data class ReportBody(val reason: String, val detail: String? = null)
