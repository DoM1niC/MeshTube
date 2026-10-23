package eu.threedns.meshtube.ui.notifications

import androidx.navigation3.runtime.NavKey
import eu.threedns.meshtube.data.api.Notification
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.nav.StudioCollabs
import eu.threedns.meshtube.ui.nav.Watch

/** Was beim Antippen einer Benachrichtigung passiert. */
sealed interface NotificationAction {
    /** Ziel in der App. */
    data class Open(val key: NavKey) : NotificationAction

    /** Seite der Instanz im Browser (Studio). */
    data class Browser(val path: String) : NotificationAction

    /** Nichts zu öffnen (etwa eine Live-Einladung ohne Kanal). */
    data object None : NotificationAction
}

/** Typen, die zu einem Kommentar gehören: Dort öffnet die Watch-Seite gleich die Kommentare. */
private val COMMENT_TYPES = setOf("video-comment", "comment-reply", "comment-mention")

/**
 * Ziel einer Benachrichtigung – wie `openNotification` in der Topbar des Webs: Live → Livestream des Kanals,
 * Collab-Einladung → Studio (Annehmen), Shorts immer im Swipe-Feed (mit Kommentar), sonst die Watch-Seite; bei
 * Kommentar-Typen mit offenen Kommentaren und hervorgehobenem Kommentar.
 */
fun notificationAction(n: Notification): NotificationAction {
    if (n.type == "live") return n.channelHandle?.takeIf { it.isNotBlank() }?.let { NotificationAction.Open(LiveWatch(it)) } ?: NotificationAction.None
    if (n.type == "collab-invite") return NotificationAction.Open(StudioCollabs)
    val video = n.video ?: return NotificationAction.None
    if (video.isShort) return NotificationAction.Open(Shorts(startId = video.id, commentId = n.commentId))
    return NotificationAction.Open(Watch(video.id, commentId = n.commentId, openComments = n.type in COMMENT_TYPES))
}
