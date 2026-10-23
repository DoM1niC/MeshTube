package eu.threedns.meshtube.ui.library

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

class GroupByDayTest {
    private val zone = ZoneId.of("Europe/Berlin")
    private fun at(y: Int, m: Int, d: Int, h: Int, min: Int = 0) = ZonedDateTime.of(y, m, d, h, min, 0, 0, zone).toInstant().toEpochMilli()

    @Test
    fun gruppiertNachKalendertagInDerZeitzone() {
        val items = listOf(at(2026, 10, 23, 9), at(2026, 10, 23, 0, 30), at(2026, 10, 22, 23, 59), at(2026, 10, 20, 12))
        val groups = groupByDay(items, zone) { it }
        assertEquals(listOf(LocalDate.of(2026, 10, 23), LocalDate.of(2026, 10, 22), LocalDate.of(2026, 10, 20)), groups.map { it.day })
        assertEquals(2, groups[0].items.size)
        assertEquals(1, groups[1].items.size)
    }

    @Test
    fun reihenfolgeBleibtWieGeliefert() {
        val items = listOf(at(2026, 10, 23, 9), at(2026, 10, 23, 18))
        assertEquals(items, groupByDay(items, zone) { it }.single().items)
    }

    @Test
    fun leereListe() {
        assertEquals(emptyList<DayGroup<Long>>(), groupByDay(emptyList<Long>(), zone) { it })
    }
}
