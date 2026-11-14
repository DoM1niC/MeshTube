package eu.threedns.meshtube.ui.nav

import android.net.Uri
import androidx.navigation3.runtime.NavKey

/**
 * Pfade der Web-Oberfläche → Ziele der App. Gilt für App Links (`https://meshtube.eu/watch/…`), Links der eigenen
 * Instanz, Push-Nachrichten (`url` ist ein relativer Pfad wie `/watch/<id>?comment=<cid>#kommentare`) und geteilte
 * Texte. Unbekannte Pfade → null (dann bleibt die App, wo sie ist, bzw. öffnet den Browser).
 */
object DeepLinks {
    /** [uri] absolut oder relativ („/watch/…“). [instanceHost] = Host der gewählten Instanz (ihre Links sind „innen“). */
    fun parse(uri: Uri, instanceHost: String? = null): NavKey? {
        // Nur Links der GEWÄHLTEN Instanz sind „innen“ (relative Pfade ohnehin). Ein meshtube.eu-Link öffnete sonst bei
        // einer anderen Instanz deren Kanal gleichen Namens bzw. einen 404 – er gehört dann in den Browser.
        val host = uri.host
        if (host != null && host != instanceHost) return null
        val segments = uri.pathSegments.orEmpty()
        val first = segments.firstOrNull() ?: return Home()
        val second = segments.getOrNull(1)
        val commentId = uri.getQueryParameter("comment")?.takeIf { it.isNotBlank() }
        return when (first) {
            "watch" -> second?.let {
                Watch(
                    it,
                    startSeconds = uri.getQueryParameter("t")?.let(::parseTimestamp),
                    playlistId = uri.getQueryParameter("list"),
                    commentId = commentId,
                    openComments = commentId != null || uri.fragment == "kommentare",
                )
            }
            "remote" -> second?.let { Watch(it, remote = true, startSeconds = uri.getQueryParameter("t")?.let(::parseTimestamp)) }
            "shorts" -> Shorts(startId = second ?: uri.getQueryParameter("start"), commentId = commentId)
            "channel" -> second?.let { Channel(it.removePrefix("@")) }
            "live" -> if (second == null) LiveList else LiveWatch(second.removePrefix("@"))
            "playlist" -> second?.let { if (it == "watch-later") WatchLater else PlaylistScreen(it) }
            "tag" -> second?.let { Tag(it) }
            "party" -> second?.let { PartyInvite(it) }
            "search" -> Search(uri.getQueryParameter("q"))
            "tv" -> if (second == null) ConnectDevice(uri.getQueryParameter("code")) else null
            "upload" -> uri.getQueryParameter("import")?.let { Import(it) } ?: Upload()
            // Benachrichtigung eines laufenden Uploads (die App selbst, kein Pfad der Web-Oberfläche).
            "uploads" -> Uploads
            // Offline-Videos (Benachrichtigung „… ist offline verfügbar“ – nur die App selbst).
            "downloads" -> Downloads
            "notifications", "benachrichtigungen" -> Notifications
            "abos", "subscriptions" -> Home(HomeTab.SUBSCRIPTIONS)
            "history", "verlauf" -> History
            // Unterseiten (API-Token …) gibt es nur im Web – die öffnet der Browser.
            "settings" -> if (second == null) Settings else null
            "studio" -> studio(segments.drop(1), uri)
            else -> if (first.startsWith("@")) Channel(first.removePrefix("@")) else null
        }
    }

    /**
     * Studio-Pfade (Push „Einladung zur Zusammenarbeit“, Links in Texten). Schnitt-Editor und „Short aus Video“ gibt es
     * nur im Web → null (bleibt im Browser).
     */
    private fun studio(rest: List<String>, uri: Uri): NavKey? = when (rest.firstOrNull()) {
        null -> StudioHome
        "videos" -> rest.getOrNull(1)?.takeIf { rest.size == 2 }?.let { StudioVideo(it) }
        "channels" -> rest.getOrNull(1)?.let { StudioChannel(it) } ?: StudioChannels
        "subscribers" -> StudioSubscribers(uri.getQueryParameter("channelId"))
        "collabs" -> StudioCollabs
        "analytics" -> StudioAnalytics(uri.getQueryParameter("channelId"))
        "comments" -> StudioComments(uri.getQueryParameter("channelId"))
        "live" -> StudioLive(rest.getOrNull(1))
        else -> null
    }

    fun parse(path: String, instanceHost: String? = null): NavKey? = parse(Uri.parse(path), instanceHost)

    /** „90“, „1m30s“, „1h2m3s“ → Sekunden. */
    fun parseTimestamp(value: String): Long? {
        value.toLongOrNull()?.let { return it }
        val match = Regex("""^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$""").matchEntire(value.trim()) ?: return null
        val (h, m, s) = match.destructured
        val total = (h.toLongOrNull() ?: 0) * 3600 + (m.toLongOrNull() ?: 0) * 60 + (s.toLongOrNull() ?: 0)
        return total.takeIf { it > 0 }
    }

    /** Erste http(s)-Adresse in einem geteilten Text („Schau dir das an: https://youtu.be/… “). */
    fun firstUrl(text: String): String? = Regex("""https?://[^\s<>"']+""").find(text)?.value?.trimEnd('.', ',', ')', ']', '!', '?')
}
