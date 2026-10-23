package eu.threedns.meshtube.ui.channel

import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ChannelLink
import org.junit.Assert.assertEquals
import org.junit.Test

class ChannelLinksTest {
    @Test
    fun httpBleibtWieEsIst() {
        assertEquals("https://example.com/kanal", ChannelLinks.href(ChannelLink("website", "https://example.com/kanal")))
        assertEquals("http://example.com", ChannelLinks.href(ChannelLink("website", " http://example.com ")))
    }

    @Test
    fun ohneSchemaWirdHttps() {
        assertEquals("https://example.com", ChannelLinks.href(ChannelLink("website", "example.com")))
        assertEquals("https://example.com/a", ChannelLinks.href(ChannelLink("other", "//example.com/a")))
    }

    @Test
    fun fremdeSchemataWerdenHarmlos() {
        // Nie ein ausführbares Ziel: javascript:/intent: landen als Pfad unter https://.
        assertEquals("https://javascript:alert(1)", ChannelLinks.href(ChannelLink("website", "javascript:alert(1)")))
        assertEquals("https://intent://x#Intent;end", ChannelLinks.href(ChannelLink("other", "intent://x#Intent;end")))
    }

    @Test
    fun emailUndMatrix() {
        assertEquals("mailto:info@example.com", ChannelLinks.href(ChannelLink("email", "info@example.com")))
        assertEquals("mailto:info@example.com", ChannelLinks.href(ChannelLink("email", "mailto:info@example.com")))
        assertEquals("https://matrix.to/#/@name:matrix.org", ChannelLinks.href(ChannelLink("matrix", "@name:matrix.org")))
        assertEquals("https://matrix.to/#/@name:matrix.org", ChannelLinks.href(ChannelLink("matrix", "https://matrix.to/#/@name:matrix.org")))
    }

    @Test
    fun anzeigeOhneSchema() {
        assertEquals("example.com/kanal", ChannelLinks.display(ChannelLink("website", "https://example.com/kanal/")))
        assertEquals("info@example.com", ChannelLinks.display(ChannelLink("email", "mailto:info@example.com")))
    }

    @Test
    fun plattformnamen() {
        assertEquals(R.string.channel_link_website, ChannelLinks.labelRes("website"))
        assertEquals(R.string.channel_link_peertube, ChannelLinks.labelRes("peertube"))
        assertEquals(R.string.channel_link_other, ChannelLinks.labelRes("unbekannt"))
    }
}
