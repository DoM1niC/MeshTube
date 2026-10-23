package eu.threedns.meshtube.ui.notifications

import eu.threedns.meshtube.data.api.Notification
import eu.threedns.meshtube.data.api.NotificationVideo
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.nav.StudioCollabs
import eu.threedns.meshtube.ui.nav.Watch
import org.junit.Assert.assertEquals
import org.junit.Test

class NotificationTargetsTest {
    private fun n(type: String, video: NotificationVideo? = null, commentId: String? = null, channel: String? = null) =
        Notification(id = "n1", type = type, video = video, commentId = commentId, channelHandle = channel)

    private val video = NotificationVideo("v1", "Titel")
    private val short = NotificationVideo("s1", "Short", isShort = true)

    @Test
    fun liveOeffnetDenStream() {
        assertEquals(NotificationAction.Open(LiveWatch("kanal")), notificationAction(n("live", channel = "kanal")))
        assertEquals(NotificationAction.None, notificationAction(n("live")))
    }

    @Test
    fun collabEinladungGehtInsStudio() {
        assertEquals(NotificationAction.Open(StudioCollabs), notificationAction(n("collab-invite", video)))
    }

    @Test
    fun neuesVideoOhneKommentare() {
        assertEquals(NotificationAction.Open(Watch("v1")), notificationAction(n("new-video", video)))
        assertEquals(NotificationAction.Open(Watch("v1")), notificationAction(n("vod-ready", video)))
        assertEquals(NotificationAction.Open(Watch("v1")), notificationAction(n("collab-accepted", video)))
    }

    @Test
    fun kommentareOeffnenDieKommentare() {
        assertEquals(
            NotificationAction.Open(Watch("v1", commentId = "c1", openComments = true)),
            notificationAction(n("comment-reply", video, commentId = "c1")),
        )
        assertEquals(
            NotificationAction.Open(Watch("v1", commentId = "c2", openComments = true)),
            notificationAction(n("comment-mention", video, commentId = "c2")),
        )
        assertEquals(
            NotificationAction.Open(Watch("v1", openComments = true)),
            notificationAction(n("video-comment", video)),
        )
    }

    @Test
    fun shortsImmerImSwipeFeed() {
        assertEquals(NotificationAction.Open(Shorts(startId = "s1")), notificationAction(n("new-video", short)))
        assertEquals(NotificationAction.Open(Shorts(startId = "s1", commentId = "c1")), notificationAction(n("video-comment", short, commentId = "c1")))
    }

    @Test
    fun ohneVideoNichts() {
        assertEquals(NotificationAction.None, notificationAction(n("collab-accepted")))
    }
}
