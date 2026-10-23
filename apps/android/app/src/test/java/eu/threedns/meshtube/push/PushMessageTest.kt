package eu.threedns.meshtube.push

import eu.threedns.meshtube.push.PushRoute.Via
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PushMessageTest {
    @Test
    fun parsesFullPayload() {
        val m = PushMessage.parse(
            """{"kind":"comment","title":"Anna","body":"Schön!","url":"/watch/v1?comment=c1#kommentare",""" +
                """"image":"https://tube.example/media/t.webp","notificationId":"n1","commentId":"c1"}""",
        )
        assertEquals("comment", m.kind)
        assertEquals("Anna", m.title)
        assertEquals("Schön!", m.body)
        assertEquals("/watch/v1?comment=c1#kommentare", m.url)
        assertEquals("https://tube.example/media/t.webp", m.image)
        assertEquals("n1", m.notificationId)
        assertEquals("c1", m.commentId)
        assertFalse(m.isDismiss)
        assertEquals(PushChannels.COMMENTS, m.channel)
    }

    @Test
    fun oldServerWithoutKindGoesToOther() {
        val m = PushMessage.parse("""{"title":"Neues Video","body":"x","url":"/watch/1"}""")
        assertNull(m.kind)
        assertNull(m.image)
        assertEquals(PushChannels.OTHER, m.channel)
    }

    @Test
    fun plainTextBecomesBody() {
        val m = PushMessage.parse("Hallo Welt")
        assertEquals("Hallo Welt", m.body)
        assertEquals("", m.title)
        assertFalse(m.isDismiss)
    }

    @Test
    fun dismissAllAsBooleanOrString() {
        assertTrue(PushMessage.parse("""{"type":"dismiss","all":true}""").let { it.isDismiss && it.all })
        assertTrue(PushMessage.parse("""{"type":"dismiss","all":"1"}""").all)
        val one = PushMessage.parse("""{"type":"dismiss","notificationId":"n9"}""")
        assertTrue(one.isDismiss)
        assertFalse(one.all)
        assertEquals("n9", one.notificationId)
    }

    @Test
    fun fcmDataMap() {
        val m = PushMessage.fromData(mapOf("kind" to "live", "title" to "Live!", "body" to "", "url" to "/live/@kanal", "image" to ""))
        assertEquals(PushChannels.LIVE, m.channel)
        assertNull(m.image)
        assertTrue(PushMessage.fromData(mapOf("type" to "dismiss", "all" to "1")).all)
    }

    @Test
    fun imageMustBeHttp() {
        assertNull(PushMessage.parse("""{"title":"t","image":"javascript:alert(1)"}""").image)
        assertNull(PushMessage.fromData(mapOf("image" to "content://x")).image)
    }

    @Test
    fun channelsPerKind() {
        assertEquals(PushChannels.VIDEOS, PushChannels.forKind("new-video"))
        assertEquals(PushChannels.VIDEOS, PushChannels.forKind("new-short"))
        assertEquals(PushChannels.LIVE, PushChannels.forKind("live"))
        assertEquals(PushChannels.COMMENTS, PushChannels.forKind("mention"))
        assertEquals(PushChannels.OTHER, PushChannels.forKind("vod-ready"))
        assertEquals(PushChannels.OTHER, PushChannels.forKind("collab"))
        assertEquals(PushChannels.OTHER, PushChannels.forKind(null))
    }

    @Test
    fun routePrefersUnifiedPush() {
        assertEquals(Via.UNIFIED_PUSH, PushRoute.choose(unifiedPush = true, unifiedPushFailed = false, fcmAvailable = true))
        assertEquals(Via.FCM, PushRoute.choose(unifiedPush = true, unifiedPushFailed = true, fcmAvailable = true))
        assertEquals(Via.UNIFIED_PUSH, PushRoute.choose(unifiedPush = true, unifiedPushFailed = true, fcmAvailable = false))
        assertEquals(Via.FCM, PushRoute.choose(unifiedPush = false, unifiedPushFailed = false, fcmAvailable = true))
        assertEquals(Via.NONE, PushRoute.choose(unifiedPush = false, unifiedPushFailed = false, fcmAvailable = false))
    }
}
