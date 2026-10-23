package eu.threedns.meshtube.ui.live

import eu.threedns.meshtube.data.api.ChatMessage
import eu.threedns.meshtube.data.api.ChatWhisper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatModelTest {
    private fun msg(id: String, user: String = "u1", at: Long = 0) =
        ChatMessage(id = id, userId = user, displayName = "Name $user", text = "Text $id", createdAt = at)

    // ---------------------------------------------------------------- Ereignisse lesen

    @Test
    fun `parses welcome and history`() {
        val welcome = ChatEvent.parse("""{"type":"welcome","role":"moderator","canModerate":true,"slowMode":10,"userId":"u9","anonymousChat":true}""")
        assertEquals(ChatEvent.Welcome("moderator", true, 10, "u9", true), welcome)
        val history = ChatEvent.parse(
            """{"type":"history","messages":[{"id":"m1","userId":"u1","displayName":"A","color":"#ff0000","role":"streamer","text":"hi","createdAt":5,"reactions":{"🔥":2}}]}""",
        ) as ChatEvent.History
        assertEquals("streamer", history.messages.single().role)
        assertEquals(mapOf("🔥" to 2), history.messages.single().reactions)
    }

    @Test
    fun `parses moderation events and ignores unknown ones`() {
        assertEquals(ChatEvent.Deleted("m1"), ChatEvent.parse("""{"type":"message_deleted","id":"m1"}"""))
        assertEquals(ChatEvent.Purge("u1"), ChatEvent.parse("""{"type":"purge","userId":"u1"}"""))
        assertEquals(ChatEvent.Cleared, ChatEvent.parse("""{"type":"cleared"}"""))
        assertEquals(ChatEvent.Pinned(null), ChatEvent.parse("""{"type":"pinned","message":null}"""))
        assertEquals(
            ChatEvent.System("timeout", "Bob", "Alice", 10, "x"),
            ChatEvent.parse("""{"type":"system","kind":"timeout","target":"Bob","actor":"Alice","minutes":10,"text":"x"}"""),
        )
        assertEquals(ChatEvent.Reactions("m1", mapOf("❤️" to 3)), ChatEvent.parse("""{"type":"reactions","messageId":"m1","reactions":{"❤️":3}}"""))
        assertNull(ChatEvent.parse("""{"type":"members","members":[]}"""))
        assertNull(ChatEvent.parse("kein json"))
    }

    @Test
    fun `guest event keeps a missing token as null`() {
        assertEquals(ChatEvent.Guest("guest:1", "Gast", null), ChatEvent.parse("""{"type":"guest","userId":"guest:1","name":"Gast"}"""))
    }

    // ---------------------------------------------------------------- Verlauf

    @Test
    fun `history keeps messages that arrived before it`() {
        val timeline = ChatTimeline()
        timeline.beginConnection()
        timeline.push(ChatItem.Msg(msg("live", at = 9)))
        timeline.history(listOf(msg("a", at = 1), msg("b", at = 2)))
        assertEquals(listOf("ma", "mb", "mlive"), timeline.items.map { it.key })
    }

    @Test
    fun `history replaces old items after a reconnect`() {
        val timeline = ChatTimeline()
        timeline.beginConnection()
        timeline.history(listOf(msg("a")))
        timeline.push(ChatItem.Msg(msg("b")))
        timeline.beginConnection()
        timeline.history(listOf(msg("a"), msg("b"), msg("c")))
        assertEquals(listOf("ma", "mb", "mc"), timeline.items.map { it.key })
    }

    @Test
    fun `clear keeps whispers, purge removes a user`() {
        val timeline = ChatTimeline()
        timeline.push(ChatItem.Msg(msg("a", user = "u1")))
        timeline.push(ChatItem.Msg(msg("b", user = "u2")))
        timeline.push(ChatItem.Whisper(ChatWhisper("w1", "u2", "B", toUserId = "u1", toDisplayName = "A", text = "psst")))
        timeline.purge("u1")
        assertEquals(listOf("mb", "ww1"), timeline.items.map { it.key })
        timeline.clear()
        assertEquals(listOf("ww1"), timeline.items.map { it.key })
    }

    @Test
    fun `reactions take the server count, the own mark toggles`() {
        val timeline = ChatTimeline()
        timeline.push(ChatItem.Msg(msg("a")))
        timeline.toggleMyReaction("a", "🔥")
        timeline.reactions("a", mapOf("🔥" to 4))
        val m = (timeline.items.single() as ChatItem.Msg).message
        assertEquals("🔥", m.myReaction)
        assertEquals(mapOf("🔥" to 4), m.reactions)
        timeline.toggleMyReaction("a", "🔥")
        assertNull((timeline.items.single() as ChatItem.Msg).message.myReaction)
    }

    @Test
    fun `timeline is capped`() {
        val timeline = ChatTimeline()
        repeat(ChatTimeline.MAX_ITEMS + 10) { timeline.push(ChatItem.Msg(msg("m$it"))) }
        assertEquals(ChatTimeline.MAX_ITEMS, timeline.items.size)
        assertEquals("mm10", timeline.items.first().key)
    }

    @Test
    fun `whisper history is sorted in by time without duplicates`() {
        val timeline = ChatTimeline()
        timeline.push(ChatItem.Msg(msg("a", at = 10)))
        val w = ChatWhisper("w1", "u2", "B", toUserId = "u1", toDisplayName = "A", text = "psst", createdAt = 5)
        timeline.push(ChatItem.Whisper(w))
        timeline.restoreWhispers(listOf(w, w.copy(id = "w0", createdAt = 1)))
        assertEquals(listOf("ww0", "ww1", "ma"), timeline.items.map { it.key })
    }

    // ---------------------------------------------------------------- Text zerlegen

    @Test
    fun `splits links, mentions and known emotes`() {
        val tokens = ChatTextParser.parse("Hallo @Anna! Schau https://example.org/a. :pog: :unbekannt:", setOf("pog"))
        assertEquals(
            listOf(
                ChatToken.Plain("Hallo "),
                ChatToken.Mention("Anna"),
                ChatToken.Plain("! Schau "),
                ChatToken.Link("https://example.org/a"),
                ChatToken.Plain(". "),
                ChatToken.Emote("pog"),
                ChatToken.Plain(" :unbekannt:"),
            ),
            tokens,
        )
    }

    @Test
    fun `mail addresses are no mentions`() {
        assertEquals(listOf(ChatToken.Plain("mail@example.org")), ChatTextParser.parse("mail@example.org", emptySet()))
    }

    @Test
    fun `me action is detected`() {
        assertEquals("tanzt", ChatTextParser.action("/me tanzt"))
        assertNull(ChatTextParser.action("/metanzt"))
    }

    // ---------------------------------------------------------------- Befehle

    @Test
    fun `reconnect delay grows to thirty seconds with jitter`() {
        assertEquals(1_500L, ChatCommands.reconnectDelayMs(0, 0.0))
        assertEquals(2_500L, ChatCommands.reconnectDelayMs(0, 1.0))
        assertEquals(8_000L, ChatCommands.reconnectDelayMs(2, 0.5))
        assertEquals(30_000L, ChatCommands.reconnectDelayMs(10, 0.5))
        assertTrue(ChatCommands.reconnectDelayMs(50, 0.99) <= 37_500L)
    }

    @Test
    fun `commands are valid json lines`() {
        assertEquals("""{"type":"send","text":"hi \"du\""}""", ChatCommands.send("hi \"du\""))
        assertEquals("""{"type":"timeout","userId":"u1","duration":600}""", ChatCommands.timeout("u1", 600))
        assertEquals("""{"type":"guest","name":"Gast","token":null,"ticket":null}""", ChatCommands.guest("Gast", null, null))
    }
}
