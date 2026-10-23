package eu.threedns.meshtube.ui.components

import eu.threedns.meshtube.ui.components.RichInline.Bold
import eu.threedns.meshtube.ui.components.RichInline.Code
import eu.threedns.meshtube.ui.components.RichInline.Hashtag
import eu.threedns.meshtube.ui.components.RichInline.Italic
import eu.threedns.meshtube.ui.components.RichInline.LineBreak
import eu.threedns.meshtube.ui.components.RichInline.Link
import eu.threedns.meshtube.ui.components.RichInline.Mention
import eu.threedns.meshtube.ui.components.RichInline.Strike
import eu.threedns.meshtube.ui.components.RichInline.Text
import eu.threedns.meshtube.ui.components.RichInline.Timestamp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RichTextParserTest {
    private fun plain(s: String) = RichTextParser.inline(s, markdown = false)
    private fun md(s: String) = RichTextParser.inline(s, markdown = true)

    @Test
    fun zeitstempel() {
        assertEquals(83L, RichTextParser.stampToSeconds("1:23"))
        assertEquals(3723L, RichTextParser.stampToSeconds("1:02:03"))
        assertNull(RichTextParser.stampToSeconds("1:75"))
        assertNull(RichTextParser.stampToSeconds("1:75:00"))
        assertEquals(listOf(Text("ab "), Timestamp("4:05", 245), Text(" geht’s los.")), plain("ab 4:05 geht’s los."))
        // Am Satzende mit Punkt, aber nicht mitten im Wort oder als Uhrzeit mit unmöglichen Sekunden.
        assertEquals(listOf(Text("Ende bei "), Timestamp("10:00", 600), Text(".")), plain("Ende bei 10:00."))
        assertEquals(listOf(Text("x1:23")), plain("x1:23"))
        assertEquals(listOf(Text("um 12:75")), plain("um 12:75"))
    }

    @Test
    fun linksHashtagsErwaehnungen() {
        assertEquals(
            listOf(Text("Siehe "), Link("https://meshtube.eu/watch/abc", "https://meshtube.eu/watch/abc"), Text(".")),
            plain("Siehe https://meshtube.eu/watch/abc."),
        )
        assertEquals(listOf(Hashtag("Musik"), Text(" und "), Hashtag("live_2026")), plain("#Musik und #live_2026"))
        assertEquals(listOf(Text("Danke "), Mention("anna"), Text("!")), plain("Danke @anna!"))
        // Kein Hashtag mitten im Wort, keine Anker-Fragmente in Links.
        assertEquals(listOf(Text("C#")), plain("C#"))
        assertEquals(listOf(Link("https://x.y/a#b", "https://x.y/a#b")), plain("https://x.y/a#b"))
        // Klammern um einen Link gehören zum Satz – außer sie stehen in der Adresse selbst.
        assertEquals(listOf(Text("("), Link("https://x.y/z", "https://x.y/z"), Text(")")), plain("(https://x.y/z)"))
        assertEquals(listOf(Link("https://w.org/Foo_(bar)", "https://w.org/Foo_(bar)")), plain("https://w.org/Foo_(bar)"))
    }

    @Test
    fun ohneMarkdownBleibtAuszeichnungText() {
        assertEquals(listOf(Text("**fett** und _schräg_")), plain("**fett** und _schräg_"))
        assertEquals(listOf(Text("a"), LineBreak, Text("b")), plain("a\nb"))
    }

    @Test
    fun inlineMarkdown() {
        assertEquals(listOf(Bold(listOf(Text("fett"))), Text(" "), Italic(listOf(Text("kursiv")))), md("**fett** *kursiv*"))
        assertEquals(listOf(Strike(listOf(Text("weg")))), md("~~weg~~"))
        assertEquals(listOf(Text("nimm "), Code("a_b_c"), Text(" so")), md("nimm `a_b_c` so"))
        assertEquals(listOf(Link("Seite", "https://example.org")), md("[Seite](https://example.org)"))
        // Unsichere Ziele bleiben Klartext.
        assertEquals(listOf(Text("[klick](javascript:alert(1))")), md("[klick](javascript:alert(1))"))
        // Auszeichnung schachtelt: Zeitstempel in Fett bleibt anklickbar.
        assertEquals(listOf(Bold(listOf(Text("ab "), Timestamp("1:00", 60))))), md("**ab 1:00**"))
        // Unterstriche mitten im Wort sind kein Kursiv.
        assertEquals(listOf(Text("snake_case_name")), md("snake_case_name"))
    }

    @Test
    fun bloecke() {
        val blocks = RichTextParser.blocks(
            """
            # Titel
            Erste Zeile
            zweite Zeile

            - eins
            - zwei
              weiter
            1. erstens
            > Zitat
            ---
            ```
            code *roh*
            ```
            | A | B |
            |---|---|
            | 1 | 2 |
            """.trimIndent(),
        )
        assertEquals(RichBlock.Heading(1, listOf(Text("Titel"))), blocks[0])
        assertEquals(RichBlock.Paragraph(listOf(Text("Erste Zeile"), LineBreak, Text("zweite Zeile"))), blocks[1])
        assertEquals(RichBlock.ListBlock(false, listOf(listOf(Text("eins")), listOf(Text("zwei weiter")))), blocks[2])
        assertEquals(RichBlock.ListBlock(true, listOf(listOf(Text("erstens")))), blocks[3])
        assertEquals(RichBlock.Quote(listOf(Text("Zitat"))), blocks[4])
        assertEquals(RichBlock.Rule, blocks[5])
        assertEquals(RichBlock.CodeBlock("code *roh*"), blocks[6])
        val table = blocks[7] as RichBlock.Table
        assertEquals(listOf(listOf(Text("A")), listOf(Text("B"))), table.header)
        assertEquals(listOf(listOf(listOf(Text("1")), listOf(Text("2")))), table.rows)
        assertEquals(8, blocks.size)
    }

    @Test
    fun leererText() {
        assertTrue(RichTextParser.blocks("").isEmpty())
        assertTrue(RichTextParser.inline("", markdown = true).isEmpty())
    }
}
