package eu.threedns.meshtube.ui.watch

import eu.threedns.meshtube.data.api.ChannelRef
import eu.threedns.meshtube.data.api.PublicVideo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UpNextTest {
    private fun v(id: String, short: Boolean = false, status: String = "ready") =
        PublicVideo(id = id, title = id, isShort = short, status = status, channel = ChannelRef("c", "kanal", "Kanal"))

    @Test
    fun naechsterListeneintragOhneShorts() {
        val list = listOf(v("a"), v("b"), v("s", short = true), v("c"))
        assertEquals("b", UpNext.fromList(list, "a")?.id)
        // Shorts laufen im Swipe-Feed, nie automatisch auf der Watch-Seite.
        assertEquals("c", UpNext.fromList(list, "b")?.id)
        assertNull(UpNext.fromList(list, "c"))
    }

    @Test
    fun nichtImListeHeisstKeinNachfolger() {
        val list = listOf(v("a"), v("b"))
        assertNull(UpNext.fromList(list, "x"))
        // Föderierter Kanal (nur erste Seite geladen): dann das erste andere Video.
        assertEquals("a", UpNext.fromList(list, "x", wrapToFirst = true)?.id)
    }

    @Test
    fun empfehlungNurFertigeVideos() {
        val related = listOf(v("x"), v("p", status = "processing"), v("s", short = true), v("ok"))
        assertEquals("ok", UpNext.fromRelated(related, "x")?.id)
        assertNull(UpNext.fromRelated(listOf(v("x")), "x"))
    }
}
