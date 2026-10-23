package eu.threedns.meshtube.ui.shorts

import eu.threedns.meshtube.data.api.ChannelRef
import eu.threedns.meshtube.data.api.PublicVideo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShortsLogicTest {
    private fun video(id: String, remote: Boolean = false) =
        PublicVideo(id = id, title = id, isShort = true, remote = remote, channel = ChannelRef("c", "kanal", "Kanal"))

    private fun entries(vararg ids: String) = ids.mapIndexed { i, id -> FeedEntry("$id#$i", video(id)) }

    // ---------------------------------------------------------------- Gäste-Gedächtnis

    @Test
    fun `seen list drops expired entries and keeps order`() {
        val now = 10 * SeenList.TTL_MS
        val raw = SeenList.encode(
            listOf(
                SeenList.Entry("alt", now - SeenList.TTL_MS - 1),
                SeenList.Entry("a", now - 1000),
                SeenList.Entry("b", now - 10),
            ),
        )
        assertEquals(listOf("a", "b"), SeenList.parse(raw, now).map { it.id })
    }

    @Test
    fun `seen list ignores broken lines`() {
        assertEquals(listOf("x"), SeenList.parse("kaputt\nx@100\n@5\ny@abc", 100).map { it.id })
        assertTrue(SeenList.parse(null, 0).isEmpty())
    }

    @Test
    fun `merge appends only new ids and caps the list`() {
        val existing = (1..SeenList.MAX).map { SeenList.Entry("v$it", 1) }
        val merged = SeenList.merge(existing, listOf("v1", "neu"), 2)
        assertEquals(SeenList.MAX, merged.size)
        assertEquals("neu", merged.last().id)
        // Das schon bekannte v1 wird nicht verdoppelt; als ältestes fällt es vorne heraus.
        assertEquals("v2", merged.first().id)
        assertFalse(merged.any { it.id == "v1" })
        assertEquals(merged.size, merged.map { it.id }.toSet().size)
    }

    // ---------------------------------------------------------------- Feed-Regeln

    @Test
    fun `new page drops shorts repeated within the recent window`() {
        val existing = entries("a", "b", "c")
        val next = ShortsFeedRules.newVideos(existing, listOf(video("c"), video("d")))
        assertEquals(listOf("d"), next.map { it.id })
    }

    @Test
    fun `a page of repeats is still appended - the feed never ends`() {
        val existing = entries("a", "b")
        val next = ShortsFeedRules.newVideos(existing, listOf(video("a"), video("b")))
        assertEquals(listOf("a", "b"), next.map { it.id })
    }

    @Test
    fun `repeats older than the window are accepted`() {
        val ids = (0 until ShortsFeedRules.RECENT_WINDOW + 1).map { "v$it" }.toTypedArray()
        val existing = entries(*ids)
        val next = ShortsFeedRules.newVideos(existing, listOf(video("v0"), video("v5")))
        assertEquals(listOf("v0"), next.map { it.id })
    }

    @Test
    fun `loads more three cards before the end`() {
        assertFalse(ShortsFeedRules.needsMore(20, 24))
        assertTrue(ShortsFeedRules.needsMore(21, 24))
        assertTrue(ShortsFeedRules.needsMore(23, 24))
    }

    @Test
    fun `guest exclude merges without duplicates and keeps the newest`() {
        val seen = (1..SeenList.MAX).map { "s$it" }
        val exclude = ShortsFeedRules.guestExclude(seen, listOf("s250", "neu"))
        assertEquals(SeenList.MAX, exclude.size)
        assertEquals("neu", exclude.last())
        assertEquals(exclude.size, exclude.toSet().size)
    }

    @Test
    fun `view threshold is a quarter of the duration but at most ten seconds`() {
        assertEquals(10_000L, ShortsFeedRules.viewThresholdMs(null))
        assertEquals(10_000L, ShortsFeedRules.viewThresholdMs(0.0))
        assertEquals(5_000L, ShortsFeedRules.viewThresholdMs(20.0))
        assertEquals(10_000L, ShortsFeedRules.viewThresholdMs(90.0))
    }

    // ---------------------------------------------------------------- Rückmeldungen

    @Test
    fun `visit counts only foreground time`() {
        val visit = ShortVisit(entries("a").first(), now = 1_000)
        visit.pause(3_000)
        visit.resume(10_000)
        assertEquals(4_000, visit.dwellMs(12_000))
        visit.pause(12_000)
        visit.pause(20_000)
        assertEquals(4_000, visit.dwellMs(30_000))
    }

    @Test
    fun `engagement event is clamped and skipped without dwell time`() {
        assertNull(EngagementBatch.event(video("a"), 0, 0, 0, null))
        val event = EngagementBatch.event(video("a", remote = true), 900_000, -5, 99, 0.0)!!
        assertEquals(600_000, event.dwellMs)
        assertEquals(0, event.playedMs)
        assertEquals(50, event.loops)
        assertNull(event.durationSeconds)
        assertTrue(event.remote)
    }

    @Test
    fun `batch asks to flush at eight events and drains in chunks`() {
        val batch = EngagementBatch()
        repeat(EngagementBatch.FLUSH_AT - 1) { assertFalse(batch.add(EngagementBatch.event(video("v$it"), 1, 0, 0, null)!!)) }
        assertTrue(batch.add(EngagementBatch.event(video("x"), 1, 0, 0, null)!!))
        val chunks = batch.drain()
        assertEquals(1, chunks.size)
        assertEquals(EngagementBatch.FLUSH_AT, chunks.first().size)
        assertTrue(batch.isEmpty)
    }
}
