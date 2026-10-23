package eu.threedns.meshtube.ui.home

import eu.threedns.meshtube.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FeedLayoutTest {
    @Test
    fun handyHatEineSpalte() {
        assertEquals(1, videoColumns(380f, wide = false))
        assertEquals(1, videoColumns(2000f, wide = false))
    }

    @Test
    fun breitWieGridCellsAdaptive() {
        // 320 + 16 Abstand je Spalte: 655 dp reichen nur für eine, 656 für zwei.
        assertEquals(1, videoColumns(655f, wide = true))
        assertEquals(2, videoColumns(656f, wide = true))
        assertEquals(3, videoColumns(1000f, wide = true))
        assertEquals(1, videoColumns(100f, wide = true))
    }

    @Test
    fun shortsRasterHatAufDemHandyDreiSpalten() {
        assertEquals(3, videoColumns(336f, wide = false, minWidth = 160f, spacing = 8f, phoneColumns = 3))
        // Breit nie weniger als auf dem Handy.
        assertEquals(3, videoColumns(400f, wide = true, minWidth = 160f, phoneColumns = 3))
        assertEquals(5, videoColumns(900f, wide = true, minWidth = 160f, phoneColumns = 3))
    }

    @Test
    fun reihenStehenAnZeilenenden() {
        assertEquals(4 to 12, rowBreaks(columns = 1, size = 40))
        assertEquals(4 to 12, rowBreaks(columns = 2, size = 40))
        assertEquals(6 to 15, rowBreaks(columns = 3, size = 40))
        assertEquals(4 to 12, rowBreaks(columns = 4, size = 40))
    }

    @Test
    fun kurzeListenBekommenDieReihenDahinter() {
        assertEquals(2 to 2, rowBreaks(columns = 1, size = 2))
        assertEquals(4 to 7, rowBreaks(columns = 1, size = 7))
        assertEquals(0 to 0, rowBreaks(columns = 3, size = 0))
    }

    @Test
    fun standardkategorienWerdenUebersetzt() {
        assertEquals(R.string.home_category_music, CategoryNames.resource("musik", "Musik"))
        assertEquals(R.string.home_category_film, CategoryNames.resource("film-und-animation", "Film & Animation"))
    }

    @Test
    fun umbenannteOderEigeneKategorienBehaltenIhrenNamen() {
        assertNull(CategoryNames.resource("musik", "Musik & Podcasts"))
        assertNull(CategoryNames.resource("hoerspiele", "Hörspiele"))
    }
}
