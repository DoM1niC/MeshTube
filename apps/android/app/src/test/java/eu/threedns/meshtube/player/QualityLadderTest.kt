package eu.threedns.meshtube.player

import org.junit.Assert.assertEquals
import org.junit.Test

class QualityLadderTest {
    @Test
    fun besteZuerstOhneDoppelteUndUnbekannte() {
        val options = QualityLadder.options(listOf(1280 to 720, 0 to 0, 1920 to 1080, 640 to 360, 1280 to 720, 854 to 480))
        assertEquals(listOf(1080, 720, 480, 360), options.map { it.height })
        assertEquals(listOf("1080p", "720p", "480p", "360p"), options.map { it.label })
    }

    @Test
    fun hochkantNachDerKuerzerenSeite() {
        // Shorts (1080×1920) heißen wie bei YouTube „1080p“, gewählt wird aber über die echte Höhe.
        val options = QualityLadder.options(listOf(1080 to 1920, 720 to 1280))
        assertEquals(listOf(1920, 1280), options.map { it.height })
        assertEquals(listOf("1080p", "720p"), options.map { it.label })
    }

    @Test
    fun ohneBreiteZaehltDieHoehe() {
        assertEquals("720p", QualityLadder.label(0, 720))
    }
}
