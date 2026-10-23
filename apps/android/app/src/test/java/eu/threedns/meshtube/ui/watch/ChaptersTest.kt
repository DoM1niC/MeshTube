package eu.threedns.meshtube.ui.watch

import eu.threedns.meshtube.data.api.Chapter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ChaptersTest {
    @Test
    fun kapitelAusDerBeschreibung() {
        val text = "Mein Video\n\n0:00 Intro\n1:30 - Hauptteil\n(12:05) Ende\nDanke fürs Zuschauen!"
        assertEquals(
            listOf(Chapter(0.0, "Intro"), Chapter(90.0, "Hauptteil"), Chapter(725.0, "Ende")),
            Chapters.parse(text),
        )
    }

    @Test
    fun stundenUndDauer() {
        val text = "0:00 A\n59:00 B\n1:02:03 C"
        assertEquals(listOf(0.0, 3540.0, 3723.0), Chapters.parse(text).map { it.start })
        // Kapitel hinter dem Ende fallen weg.
        assertEquals(listOf(0.0, 3540.0), Chapters.parse(text, durationSeconds = 3600.0).map { it.start })
    }

    @Test
    fun nurEchteKapitellisten() {
        // Ohne 0:00 am Anfang, nur eine Zeile oder nicht aufsteigend: keine Kapitel.
        assertTrue(Chapters.parse("1:00 A\n2:00 B").isEmpty())
        assertTrue(Chapters.parse("0:00 A").isEmpty())
        assertTrue(Chapters.parse("0:00 A\n3:00 B\n2:00 C").isEmpty())
        assertTrue(Chapters.parse(null).isEmpty())
    }
}
